-- FIN: checking a fee receipt online. Every payment gets a random check code; the receipt shows
-- it with a QR code, and anyone shown the receipt (a scholarship office, a parent's employer)
-- can check its number and code to see that it is genuine, for how much and on which invoice, or
-- that the college cancelled it.

alter table fin.payments add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));

create or replace function fin.receipt_json(p_payment uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'id', p.id, 'receiptNo', p.receipt_no, 'amount', p.amount, 'mode', p.mode, 'reference', p.reference, 'paidOn', p.paid_on,
    'status', p.status, 'cancelReason', p.cancel_reason, 'receivedBy', ru.display_name, 'recordedAt', p.created_at,
    'invoiceNumber', i.number, 'invoiceTitle', coalesce(s.name, i.title), 'academicYear', y.label,
    'balanceAfter', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
    'institutionName', inst.name, 'studentName', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
    'enrolmentNo', e.enrolment_no, 'batchCode', b.code, 'verifyCode', p.verify_code)
    from fin.payments p join fin.invoices i on i.id = p.invoice_id left join fin.fee_structures s on s.id = i.structure_id
    left join acad.academic_years y on y.id = coalesce(s.academic_year_id, i.academic_year_id) join org.institutions inst on inst.id = p.institution_id
    join stu.enrolments e on e.id = i.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
    left join iam.users ru on ru.id = p.received_by
   where p.id = p_payment
$$;

create or replace function ops.verify_document(p_number text, p_code text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v jsonb;
begin
  if length(v_code) <> 12 then
    return null;
  end if;
  -- A fee receipt's reference is its receipt number; numbers are per institution, so the code picks the one.
  select jsonb_build_object('kind', 'fee receipt', 'number', p.receipt_no, 'title', 'Fee receipt, ' || coalesce(s.name, i.title),
                            'issuedTo', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
                            'institution', inst.name, 'issuedOn', p.paid_on,
                            'cancelled', p.status = 'cancelled', 'cancelledOn', (p.cancelled_at at time zone inst.timezone)::date, 'superseded', false,
                            'details', jsonb_build_object('Amount', '₹' || to_char(p.amount, 'FM99,99,99,990.00'), 'Invoice', i.number))
    into v
    from fin.payments p join fin.invoices i on i.id = p.invoice_id left join fin.fee_structures s on s.id = i.structure_id
    join org.institutions inst on inst.id = p.institution_id
    join stu.enrolments e on e.id = i.enrolment_id join stu.students st on st.id = e.student_id
   where p.receipt_no = btrim(p_number) and p.verify_code = v_code
   limit 1;
  if v is not null then
    return v;
  end if;
  -- A grade card's reference is its result's id, printed on the card.
  select jsonb_build_object('kind', 'grade card', 'number', r.id, 'title',
                            'Grade card, ' || p.code || ' ' || p.name || ', ' || coalesce(pp.label, 'Period ' || rr.period_seq)
                              || case when rr.revision > 1 then ' (revision ' || rr.revision || ')' else '' end,
                            'issuedTo', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                            'institution', i.name, 'issuedOn', (rr.published_at at time zone i.timezone)::date,
                            'cancelled', false, 'cancelledOn', null, 'superseded', rr.status = 'superseded',
                            'details', case when r.status = 'withheld' then jsonb_build_object('Result', 'Withheld')
                                            else jsonb_build_object('Result', case r.status when 'pass' then 'Pass' when 'atkt' then 'Allowed to keep terms (ATKT)' else 'Fail' end,
                                                                    'SGPA', coalesce(r.sgpa::text, '-'), 'CGPA', coalesce(r.cgpa::text, '-')) end)
    into v
    from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status in ('published', 'superseded') and rr.published_at is not null
    join stu.enrolments e on e.id = r.enrolment_id join stu.students s on s.id = e.student_id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
    join org.institutions i on i.id = rr.institution_id
    left join acad.programme_periods pp on pp.programme_version_id = pv.id and pp.seq_no = rr.period_seq
   where r.id::text = lower(btrim(p_number)) and r.verify_code = v_code;
  if v is not null then
    return v;
  end if;
  select jsonb_build_object('kind', 'certificate', 'number', c.number, 'title', c.title,
                            'issuedTo', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                            'institution', c.institution_name, 'issuedOn', c.issued_on,
                            'cancelled', c.cancelled_at is not null,
                            'cancelledOn', (c.cancelled_at at time zone i.timezone)::date, 'superseded', false, 'details', null)
    into v
    from stu.certificates c join stu.enrolments e on e.id = c.enrolment_id join stu.students s on s.id = e.student_id
    join org.institutions i on i.id = c.institution_id
   where c.number = btrim(p_number) and c.verify_code = v_code;
  if v is not null then
    return v;
  end if;
  select jsonb_build_object('kind', 'letter', 'number', l.number, 'title', l.title,
                            'issuedTo', coalesce((select concat_ws(' ', s.first_name, s.middle_name, s.last_name) from stu.students s
                                                   where s.user_id = q.requester_id and s.group_id = l.group_id limit 1), u.display_name),
                            'institution', l.institution_name, 'issuedOn', l.issued_on, 'cancelled', false, 'cancelledOn', null, 'superseded', false, 'details', null)
    into v
    from wfl.letters l join wfl.requests q on q.id = l.request_id join iam.users u on u.id = q.requester_id
   where l.number = btrim(p_number) and l.verify_code = v_code;
  return v;
end $$;
