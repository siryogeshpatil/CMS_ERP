-- Checking hall tickets and alumni donation receipts online, like certificates, grade cards and
-- fee receipts. Each hall ticket and contribution gets a random check code, printed with a QR
-- code. An invigilator scanning a hall ticket sees whom it was issued to, for which session, and
-- whether it is issued or withheld; anyone shown a donation receipt sees the donor, the purpose,
-- the amount and the date.

alter table exm.hall_tickets add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));
alter table alu.contributions add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));

drop function portal.my_hall_ticket(uuid, uuid);
create function portal.my_hall_ticket(p_enrolment uuid, p_ticket uuid)
returns table (number text, session_name text, instructions text, institution_name text, name text, enrolment_no text, programme text, batch text, papers jsonb, verify_code text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select t.number, s.name, s.instructions, i.name, concat_ws(' ', st.first_name, st.middle_name, st.last_name), e.enrolment_no::text, p.name, b.code::text,
         (select m.papers from portal.my_exam_sessions(p_enrolment) m where m.ticket_id = t.id),
         t.verify_code
    from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id join org.institutions i on i.id = s.institution_id
    join stu.enrolments e on e.id = t.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
   where t.id = p_ticket and t.enrolment_id = p_enrolment and s.status = 'published' and t.status = 'issued';
end $$;
revoke execute on function portal.my_hall_ticket(uuid, uuid) from public;
grant execute on function portal.my_hall_ticket(uuid, uuid) to ucmaqs_app;

create or replace function alu.receipt_data(p_contribution uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'receiptNo', c.receipt_no, 'verifyCode', c.verify_code, 'receivedOn', c.received_on, 'kind', c.kind, 'purpose', c.purpose, 'amount', c.amount::float8,
    'description', c.description, 'paymentMode', c.payment_mode, 'paymentRef', c.payment_ref,
    'donor', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'graduationYear', a.graduation_year, 'enrolmentNo', e.enrolment_no,
    'institutionName', i.name, 'legalName', coalesce(r.legal_name, i.name), 'address', r.address, 'pan', r.pan,
    'registrationNo', r.registration_no, 'registrationFrom', r.registration_from, 'registrationUntil', r.registration_until,
    'signatory', coalesce(r.signatory, 'Authorised signatory'), 'note', coalesce(r.note, ''),
    'qualifies', c.kind = 'monetary' and r.registration_no is not null
                 and (r.registration_from is null or c.received_on >= r.registration_from)
                 and (r.registration_until is null or c.received_on <= r.registration_until))
    from alu.contributions c join alu.alumni a on a.id = c.alumni_id join stu.students s on s.id = a.student_id
    join stu.enrolments e on e.id = a.enrolment_id join org.institutions i on i.id = c.institution_id
    left join alu.receipt_settings r on r.institution_id = c.institution_id
   where c.id = p_contribution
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
  -- A hall ticket's reference is its number; numbers are per session, so the code picks the one.
  select jsonb_build_object('kind', 'hall ticket', 'number', t.number, 'title', 'Hall ticket, ' || s.name,
                            'issuedTo', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
                            'institution', i.name, 'issuedOn', (s.published_at at time zone i.timezone)::date,
                            'cancelled', t.status <> 'issued', 'cancelledOn', null, 'superseded', false,
                            'details', jsonb_build_object('Enrolment no.', e.enrolment_no::text, 'Status', case when t.status = 'issued' then 'Issued' else 'Withheld' end))
    into v
    from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id and s.status = 'published'
    join org.institutions i on i.id = s.institution_id
    join stu.enrolments e on e.id = t.enrolment_id join stu.students st on st.id = e.student_id
   where t.number = btrim(p_number) and t.verify_code = v_code
   limit 1;
  if v is not null then
    return v;
  end if;
  -- An alumni donation receipt; only received contributions have one.
  select jsonb_build_object('kind', 'donation receipt', 'number', c.receipt_no,
                            'title', case when c.kind = 'monetary' then 'Donation receipt, ' else 'Acknowledgement of a contribution, ' end || c.purpose,
                            'issuedTo', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
                            'institution', coalesce(rs.legal_name, i.name), 'issuedOn', c.received_on,
                            'cancelled', c.status = 'cancelled', 'cancelledOn', null, 'superseded', false,
                            'details', case when c.kind = 'monetary' and c.amount is not null
                                            then jsonb_build_object('Amount', '₹' || to_char(c.amount, 'FM99,99,99,990.00')) end)
    into v
    from alu.contributions c join alu.alumni a on a.id = c.alumni_id join stu.students st on st.id = a.student_id
    join org.institutions i on i.id = c.institution_id left join alu.receipt_settings rs on rs.institution_id = c.institution_id
   where c.receipt_no is not null and c.receipt_no = btrim(p_number) and c.verify_code = v_code
   limit 1;
  if v is not null then
    return v;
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
