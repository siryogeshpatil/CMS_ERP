-- WFL-01 for fees: scholarships, freeships, discounts and concessions can go through an approval
-- workflow.
--
-- An institution may choose a workflow for fee relief in its fee settings. Applying a scheme to
-- an invoice then also starts a workflow request (the subject 'concession'), copying the
-- workflow's steps, and the people at each step decide it in their approvals inbox. When the last
-- step approves, the relief is approved and the invoice's balance drops; when any step rejects,
-- the relief is rejected with that reason. While relief is in a workflow it cannot be decided
-- directly, and its workflow request cannot be withdrawn (relief has no withdraw; an approver
-- rejects it). Relief proposed before a workflow was chosen is decided directly as before.
--
-- Refunds stay a direct two-person decision: approving a refund records how it was paid out
-- (mode, reference and refund number), which is the cashier's act, not a sign-off.

alter table wfl.requests drop constraint requests_subject_check;
alter table wfl.requests add constraint requests_subject_check check (subject in ('leave', 'concession'));

create or replace function wfl.type_name(p_type uuid, p_subject text) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce((select name from wfl.request_types where id = p_type),
                  case p_subject when 'leave' then 'Leave' when 'concession' then 'Fee relief' end, 'Request')
$$;

-- Refuses withdrawing a fee-relief workflow request: the relief would be left pending with no one
-- deciding it.
create or replace function wfl.guard_subject_withdraw() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.subject = 'concession' and new.status = 'withdrawn' and old.status = 'in_progress' then
    raise exception 'fee relief cannot be withdrawn; an approver can reject it' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger guard_subject_withdraw before update of status on wfl.requests for each row execute function wfl.guard_subject_withdraw();

-- ---------------------------------------------------------------------------
-- Fee settings

create table fin.settings (
  institution_id uuid primary key,
  group_id uuid not null,
  -- The workflow that scholarships, freeships, discounts and concessions go through, if any.
  concession_workflow_id uuid references wfl.workflows (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on fin.settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.settings for each row execute function ops.audit_row();
alter table fin.settings enable row level security;
create policy rw on fin.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on fin.settings to ucmaqs_app;

create or replace function fin.check_settings_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.concession_workflow_id is not null
     and not exists (select 1 from wfl.workflows w where w.id = new.concession_workflow_id and w.institution_id = new.institution_id) then
    raise exception 'workflow not found' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_workflow before insert or update of concession_workflow_id on fin.settings for each row execute function fin.check_settings_workflow();

-- ---------------------------------------------------------------------------
-- Concessions

alter table fin.concessions add column workflow_request_id uuid references wfl.requests (id);

-- New relief starts the institution's fee-relief workflow, if it has one with steps. The title
-- names the scheme, invoice and enrolment number, not the student's name. It runs before the
-- insert, after fin.check_money_row has filled in the scheme (triggers fire in name order), so
-- the row is written once with its workflow request.
create or replace function fin.start_concession_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_workflow uuid;
  v_req uuid;
  v_inv text;
  v_enr text;
begin
  select concession_workflow_id into v_workflow from fin.settings where institution_id = new.institution_id;
  if v_workflow is null then
    return new;
  end if;
  select i.number, e.enrolment_no into v_inv, v_enr
    from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id where i.id = new.invoice_id;
  v_req := wfl.start(v_workflow, new.requested_by, null, 'concession', new.id,
    left(new.scheme_name || ' · ₹' || to_char(new.amount, 'FM99,99,99,990.00') || ' on ' || v_inv || ' (' || v_enr || ')', 200),
    new.reason || coalesce(E'\nReference: ' || new.reference, ''));
  new.workflow_request_id := v_req;
  return new;
end $$;
create trigger start_workflow before insert on fin.concessions for each row execute function fin.start_concession_workflow();

-- Relief in a workflow is decided there: a direct decision is refused.
create or replace function fin.guard_concession_decision() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.status = 'pending' and new.status <> 'pending' and old.workflow_request_id is not null
     and coalesce(current_setting('app.wfl_concession', true), '') <> 'on'
     and exists (select 1 from wfl.requests where id = old.workflow_request_id and status = 'in_progress') then
    raise exception 'this relief is in an approval workflow; it is decided in Approvals' using errcode = '55000';
  end if;
  return new;
end $$;
-- Named to run before check_money (triggers fire in name order).
create trigger a_guard_decision before update of status on fin.concessions for each row execute function fin.guard_concession_decision();

-- The workflow's outcome decides its subject: leave (approved after the last step if the balance
-- still allows it, or rejected with the step's reason) or fee relief (approved, which lowers the
-- invoice's balance, or rejected with the reason).
create or replace function wfl.decide_subject() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  lr hrm.leave_requests;
  t hrm.leave_types;
  c fin.concessions;
  v_avail numeric;
  v_note text;
begin
  if new.subject is null or old.status <> 'in_progress' or new.status not in ('approved', 'rejected') then
    return null;
  end if;
  select comment into v_note from wfl.events where request_id = new.id and action in ('approved', 'rejected') order by id desc limit 1;

  if new.subject = 'leave' then
    select * into lr from hrm.leave_requests where id = new.subject_id for update;
    if lr.id is null or lr.status <> 'pending' then
      return null;
    end if;
    select * into t from hrm.leave_types where id = lr.leave_type_id;
    if new.status = 'approved' and t.annual_quota is not null then
      select available into v_avail from hrm.balance(lr.staff_id, lr.leave_type_id, lr.leave_year);
      if v_avail < 0 then
        raise exception 'approving this would overdraw % by % days; reject it instead', t.name, trim_scale(-v_avail) using errcode = '55000';
      end if;
    end if;
    perform set_config('app.wfl_leave', 'on', true);
    update hrm.leave_requests
       set status = new.status::text::hrm.leave_status, decided_by = app.current_user_id(), decided_at = now(),
           decision_note = left(v_note, 500), updated_by = app.current_user_id()
     where id = lr.id;
    perform set_config('app.wfl_leave', 'off', true);
  elsif new.subject = 'concession' then
    select * into c from fin.concessions where id = new.subject_id for update;
    if c.id is null or c.status <> 'pending' then
      return null;
    end if;
    perform set_config('app.wfl_concession', 'on', true);
    -- fin.check_money_row records the decider and refuses approval on a cancelled invoice; the
    -- invoice's own check refuses relief beyond the bill.
    update fin.concessions
       set status = new.status::text::fin.decision, decision_note = left(v_note, 1000), updated_by = app.current_user_id()
     where id = c.id;
    perform set_config('app.wfl_concession', 'off', true);
  end if;
  return null;
end $$;
