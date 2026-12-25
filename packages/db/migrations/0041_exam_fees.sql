-- EXM + FIN: fees for revaluation, re-exams and improvement attempts.
--
-- Each institution may charge a fee per paper for a revaluation, a re-exam and an improvement
-- attempt, under one of its fee heads, payable within a number of days. When a student asks for a
-- revaluation or registers for a paper (or the office registers them), an invoice is raised for
-- that paper, which the student pays like any other: online from the portal or at the counter.
-- The revalued or re-exam marks can be recorded only once it is settled (paid, or covered by a
-- concession). Withdrawing a request, or turning a revaluation down, cancels an invoice nothing
-- has been paid on; money already paid goes back through the usual refund. A fee of 0 charges
-- nothing.
--
-- Such an invoice has no fee structure: it carries its own title and academic year.

alter table fin.invoices alter column structure_id drop not null;
alter table fin.invoices
  add column title text check (title is null or length(title) between 2 and 200),
  add column academic_year_id uuid references acad.academic_years (id),
  add constraint invoices_title check ((structure_id is null) = (title is not null));

alter table exm.settings
  add column fee_head_id uuid references fin.fee_heads (id),
  add column revaluation_fee numeric(10, 2) not null default 0 check (revaluation_fee >= 0),
  add column reexam_fee numeric(10, 2) not null default 0 check (reexam_fee >= 0),
  add column improvement_fee numeric(10, 2) not null default 0 check (improvement_fee >= 0),
  add column fee_due_days int not null default 7 check (fee_due_days between 0 and 90),
  add constraint settings_fee_head check (fee_head_id is not null or (revaluation_fee = 0 and reexam_fee = 0 and improvement_fee = 0));

alter table exm.revaluations add column invoice_id uuid references fin.invoices (id);
alter table exm.reattempts add column invoice_id uuid references fin.invoices (id);

-- The fee head must be the institution's own and active.
create or replace function exm.check_fee_settings() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.fee_head_id is not null and not exists (
    select 1 from fin.fee_heads h where h.id = new.fee_head_id and h.institution_id = new.institution_id and h.active
  ) then
    raise exception 'choose an active fee head of this institution' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_fees before insert or update on exm.settings for each row execute function exm.check_fee_settings();

-- Raises the invoice for one paper, or returns null when the institution charges nothing for it.
create or replace function exm.raise_exam_fee(p_kind text, p_enrolment uuid, p_batch uuid, p_period int, p_subject uuid, p_component uuid)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  st exm.settings;
  h fin.fee_heads;
  v_amount numeric;
  v_title text;
  v_year int;
  v_n int;
  v_code text;
  v_inv uuid;
  v_due date;
begin
  select * into e from stu.enrolments where id = p_enrolment;
  select * into st from exm.settings where institution_id = e.institution_id;
  v_amount := case p_kind when 'revaluation' then st.revaluation_fee when 'reexam' then st.reexam_fee else st.improvement_fee end;
  if st.id is null or coalesce(v_amount, 0) = 0 then
    return null;
  end if;
  select * into h from fin.fee_heads where id = st.fee_head_id;
  v_title := case p_kind when 'revaluation' then 'Revaluation fee' when 'reexam' then 'Re-exam fee' else 'Improvement fee' end || ': '
             || (select sub.code || ' ' || c.name from acad.subjects sub, exm.scheme_components c where sub.id = p_subject and c.id = p_component);
  -- The institution's invoice number, as fin.next_number gives it (the student may be the one asking).
  select upper(code::text), extract(year from now() at time zone timezone)::int into v_code, v_year from org.institutions where id = e.institution_id;
  insert into fin.counters (institution_id, kind, year, last) values (e.institution_id, 'invoice', v_year, 1)
  on conflict (institution_id, kind, year) do update set last = fin.counters.last + 1
  returning last into v_n;
  v_due := lib.today(e.institution_id) + st.fee_due_days;
  insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, title, academic_year_id, due_date, created_by, updated_by)
  values (e.group_id, e.institution_id, v_code || '/INV/' || v_year || '/' || lpad(v_n::text, 5, '0'), e.id, null, v_title,
          (select rr.academic_year_id from exm.result_runs rr where rr.batch_id = p_batch and rr.period_seq = p_period order by rr.revision desc limit 1),
          v_due, app.current_user_id(), app.current_user_id())
  returning id into v_inv;
  insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount) values (v_inv, h.id, h.name, h.refundable, v_amount);
  perform ntf.send(array[ntf.enrolment_user(e.id)], e.group_id, e.institution_id, 'fee.invoice', 'Fees due: ' || v_title,
    'Pay ₹' || to_char(v_amount, 'FM99,99,99,990.00') || ' by ' || to_char(v_due, 'DD Mon YYYY'), '/portal/fees', v_inv);
  return v_inv;
end $$;
revoke execute on function exm.raise_exam_fee(text, uuid, uuid, int, uuid, uuid) from public;

-- Whether the fee is settled: no invoice, or nothing left to pay on it.
create or replace function exm.fee_settled(p_invoice uuid) returns boolean
language sql stable set search_path = pg_catalog, pg_temp as $$
  select p_invoice is null or exists (select 1 from fin.invoices i where i.id = p_invoice and i.status = 'issued'
                                        and i.total + i.late_fee - i.concession - i.paid + i.refunded <= 0)
$$;
revoke execute on function exm.fee_settled(uuid) from public;
grant execute on function exm.fee_settled(uuid) to ucmaqs_app;

-- Runs with the caller's rights, so the office sees only invoices row security lets it see.
create or replace function exm.fee_json(p_invoice uuid) returns jsonb
language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amount', i.total, 'status', i.status, 'dueDate', i.due_date,
                            'balance', case when i.status = 'cancelled' then 0 else i.total + i.late_fee - i.concession - i.paid + i.refunded end,
                            'settled', exm.fee_settled(i.id))
    from fin.invoices i where i.id = p_invoice
$$;
revoke execute on function exm.fee_json(uuid) from public;
grant execute on function exm.fee_json(uuid) to ucmaqs_app;

-- What the institution charges per paper, for the portal.
create or replace function exm.fees_json(p_institution uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('revaluation', coalesce(s.revaluation_fee, 0), 'reexam', coalesce(s.reexam_fee, 0),
                            'improvement', coalesce(s.improvement_fee, 0), 'dueDays', coalesce(s.fee_due_days, 7))
    from (select 1) one left join exm.settings s on s.institution_id = p_institution
$$;
revoke execute on function exm.fees_json(uuid) from public;

create or replace function exm.cancel_unpaid_fee(p_invoice uuid, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update fin.invoices set status = 'cancelled', cancel_reason = p_reason, updated_by = app.current_user_id()
   where id = p_invoice and status = 'issued' and paid = 0;
end $$;
revoke execute on function exm.cancel_unpaid_fee(uuid, text) from public;

create or replace function exm.revaluation_fee() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    new.invoice_id := exm.raise_exam_fee('revaluation', new.enrolment_id, new.batch_id, new.period_seq, new.subject_id, new.component_id);
    return new;
  end if;
  new.invoice_id := old.invoice_id;
  if new.status = old.status then
    return new;
  end if;
  if new.status = 'decided' and not exm.fee_settled(old.invoice_id) then
    raise exception 'the revaluation fee (invoice %) is not paid yet', (select number from fin.invoices where id = old.invoice_id) using errcode = '55000';
  end if;
  if new.status = 'withdrawn' then
    perform exm.cancel_unpaid_fee(old.invoice_id, 'Revaluation request withdrawn');
  elsif new.status = 'rejected' then
    perform exm.cancel_unpaid_fee(old.invoice_id, 'Revaluation request turned down');
  end if;
  return new;
end $$;
create trigger fee before insert or update on exm.revaluations for each row execute function exm.revaluation_fee();

create or replace function exm.reattempt_fee() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    new.invoice_id := exm.raise_exam_fee(new.kind::text, new.enrolment_id, new.batch_id, new.period_seq, new.subject_id, new.component_id);
    return new;
  end if;
  new.invoice_id := old.invoice_id;
  if new.status = old.status then
    return new;
  end if;
  if new.status = 'entered' and not exm.fee_settled(old.invoice_id) then
    raise exception 'the % fee (invoice %) is not paid yet', case when old.kind = 'reexam' then 're-exam' else 'improvement' end,
      (select number from fin.invoices where id = old.invoice_id) using errcode = '55000';
  end if;
  if new.status = 'withdrawn' then
    perform exm.cancel_unpaid_fee(old.invoice_id, 'Registration withdrawn');
  end if;
  return new;
end $$;
create trigger fee before insert or update on exm.reattempts for each row execute function exm.reattempt_fee();

-- ---------------------------------------------------------------------------
-- Invoices without a structure, wherever invoices are shown.

create or replace function fin.receipt_json(p_payment uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'id', p.id, 'receiptNo', p.receipt_no, 'amount', p.amount, 'mode', p.mode, 'reference', p.reference, 'paidOn', p.paid_on,
    'status', p.status, 'cancelReason', p.cancel_reason, 'receivedBy', ru.display_name, 'recordedAt', p.created_at,
    'invoiceNumber', i.number, 'invoiceTitle', coalesce(s.name, i.title), 'academicYear', y.label,
    'balanceAfter', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
    'institutionName', inst.name, 'studentName', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
    'enrolmentNo', e.enrolment_no, 'batchCode', b.code)
    from fin.payments p join fin.invoices i on i.id = p.invoice_id left join fin.fee_structures s on s.id = i.structure_id
    left join acad.academic_years y on y.id = coalesce(s.academic_year_id, i.academic_year_id) join org.institutions inst on inst.id = p.institution_id
    join stu.enrolments e on e.id = i.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
    left join iam.users ru on ru.id = p.received_by
   where p.id = p_payment
$$;
revoke execute on function fin.receipt_json(uuid) from public;

create or replace function portal.my_fees(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'number', i.number, 'title', coalesce(s.name, i.title), 'academicYear', y.label, 'exam', i.structure_id is null, 'issuedOn', i.issued_on, 'dueDate', i.due_date,
      'status', i.status, 'total', i.total, 'lateFee', i.late_fee, 'concession', i.concession, 'paid', i.paid, 'refunded', i.refunded,
      'balance', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
      'overdue', case when i.status = 'cancelled' then 0 else
                   greatest(0, coalesce((select max(x.due_upto) from fin.instalments_of(i.id) x where x.due_date < lib.today(i.institution_id)), 0)
                               - (i.paid - i.refunded + i.concession)) end,
      'lateFeeRule', case when s.id is null or s.late_fee_basis = 'none' then null else
                       jsonb_build_object('basis', s.late_fee_basis, 'amount', s.late_fee_amount, 'graceDays', s.late_fee_grace_days, 'cap', s.late_fee_cap) end,
      'lines', (select jsonb_agg(jsonb_build_object('head', l.head_name, 'amount', l.amount) order by l.head_name) from fin.invoice_lines l where l.invoice_id = i.id),
      'instalments', fin.instalments_json(i.id),
      'lateFees', coalesce((select jsonb_agg(jsonb_build_object('seq', f.seq, 'dueDate', f.due_date, 'daysLate', f.days_late, 'amount', f.amount,
                                                                'status', f.status) order by f.seq)
                              from fin.late_fees f where f.invoice_id = i.id), '[]'::jsonb),
      'concessions', coalesce((select jsonb_agg(jsonb_build_object('kind', c.kind, 'scheme', c.scheme_name, 'fundedBy', c.funded_by, 'amount', c.amount) order by c.decided_at)
                                 from fin.concessions c where c.invoice_id = i.id and c.status = 'approved'), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'receiptNo', p.receipt_no, 'amount', p.amount, 'mode', p.mode,
                                                                'paidOn', p.paid_on, 'status', p.status) order by p.paid_on, p.created_at)
                              from fin.payments p where p.invoice_id = i.id), '[]'::jsonb),
      'refunds', coalesce((select jsonb_agg(jsonb_build_object('refundNo', r.refund_no, 'amount', r.amount, 'decidedAt', r.decided_at) order by r.decided_at)
                             from fin.refunds r where r.invoice_id = i.id and r.status = 'approved'), '[]'::jsonb)
    ) order by i.due_date desc, i.number desc)
      from fin.invoices i left join fin.fee_structures s on s.id = i.structure_id
      left join acad.academic_years y on y.id = coalesce(s.academic_year_id, i.academic_year_id)
     where i.enrolment_id = p_enrolment), '[]'::jsonb);
end $$;

create or replace function portal.my_revaluations(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'markId', x.mark_id, 'periodSeq', x.period_seq, 'subjectCode', x.subject_code, 'subjectName', x.subject_name,
      'componentName', x.component_name, 'marks', x.marks, 'maxMarks', x.max_marks, 'openUntil', x.open_until,
      'open', x.open_until >= (now() at time zone coalesce((select timezone from org.institutions o join stu.enrolments en on en.institution_id = o.id where en.id = p_enrolment), 'Asia/Kolkata'))::date,
      'request', (select jsonb_build_object('id', r.id, 'status', r.status, 'reason', r.reason, 'requestedAt', r.requested_at,
                                            'finalMarks', r.final_marks, 'note', case when r.status = 'rejected' then r.note end, 'decidedAt', r.decided_at,
                                            'fee', exm.fee_json(r.invoice_id))
                    from exm.revaluations r where r.mark_id = x.mark_id and r.status <> 'withdrawn')
    ) order by x.period_seq desc, x.subject_code, x.component_name)
      from exm.revaluable(p_enrolment) x), '[]'::jsonb);
end $$;

create or replace function portal.my_reattempts(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  v_today date;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  v_today := (now() at time zone coalesce((select timezone from org.institutions where id = e.institution_id), 'Asia/Kolkata'))::date;
  return jsonb_build_object(
    'fees', exm.fees_json(e.institution_id),
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'closesOn', r.registration_closes_on) order by r.registration_closes_on, r.name)
                          from exm.reexam_rounds r where r.institution_id = e.institution_id and r.registration_closes_on >= v_today), '[]'::jsonb),
    'papers', coalesce((select jsonb_agg(jsonb_build_object(
                 'markId', x.mark_id, 'periodSeq', x.period_seq, 'subjectCode', x.subject_code, 'subjectName', x.subject_name,
                 'componentName', x.component_name, 'kind', x.kind, 'grade', x.grade, 'blocked', exm.reattempt_blocked(x.pending_id, x.kind, x.improvement_rule, x.improvements_used, x.improvements_allowed))
                 order by x.period_seq, x.subject_code, x.component_name)
                 from exm.reattemptable(p_enrolment) x
                where x.pending_id is null and (x.kind = 'reexam' or coalesce(x.improvement_rule, 'not_allowed') <> 'not_allowed')), '[]'::jsonb),
    'attempts', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', a.id, 'roundName', r.name, 'closesOn', r.registration_closes_on, 'open', r.registration_closes_on >= v_today,
                 'periodSeq', a.period_seq, 'subjectCode', sub.code, 'subjectName', sub.name, 'componentName', c.name,
                 'kind', a.kind, 'status', a.status, 'registeredAt', a.registered_at,
                 'attendance', case when a.status = 'approved' then a.attendance end,
                 'marks', case when a.status = 'approved' then a.marks end, 'maxMarks', a.max_marks,
                 'fee', exm.fee_json(a.invoice_id))
                 order by a.registered_at desc)
                 from exm.reattempts a join exm.reexam_rounds r on r.id = a.round_id
                 join acad.subjects sub on sub.id = a.subject_id join exm.scheme_components c on c.id = a.component_id
                where a.enrolment_id = p_enrolment and a.status <> 'withdrawn'), '[]'::jsonb));
end $$;
