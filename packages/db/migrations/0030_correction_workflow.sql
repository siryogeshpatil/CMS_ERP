-- WFL-01 for attendance: correction requests can go through an approval workflow.
--
-- An institution may choose a workflow for attendance corrections in its attendance settings. A
-- correction request then also starts a workflow request (the subject 'correction'), copying the
-- workflow's steps, with the department of the lecture's programme, so a step decided by the head
-- of department reaches the right one. When the last step approves, the correction is approved
-- and the mark changes; when any step rejects, it is rejected with that reason. While a
-- correction is in a workflow it cannot be decided directly, and its workflow request cannot be
-- withdrawn (corrections have no withdraw; an approver rejects it). Corrections raised before a
-- workflow was chosen are decided directly as before.

alter table wfl.requests drop constraint requests_subject_check;
alter table wfl.requests add constraint requests_subject_check check (subject in ('leave', 'concession', 'correction'));

create or replace function wfl.type_name(p_type uuid, p_subject text) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce((select name from wfl.request_types where id = p_type),
                  case p_subject when 'leave' then 'Leave' when 'concession' then 'Fee relief' when 'correction' then 'Attendance correction' end,
                  'Request')
$$;

create or replace function wfl.guard_subject_withdraw() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.subject in ('concession', 'correction') and new.status = 'withdrawn' and old.status = 'in_progress' then
    raise exception '% cannot be withdrawn; an approver can reject it',
      case new.subject when 'concession' then 'fee relief' else 'an attendance correction' end using errcode = '55000';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Settings and corrections

alter table att.settings add column correction_workflow_id uuid references wfl.workflows (id);
alter table att.corrections add column workflow_request_id uuid references wfl.requests (id);

create or replace function att.check_settings_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.correction_workflow_id is not null
     and not exists (select 1 from wfl.workflows w where w.id = new.correction_workflow_id and w.institution_id = new.institution_id) then
    raise exception 'workflow not found' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_workflow before insert or update of correction_workflow_id on att.settings for each row execute function att.check_settings_workflow();

-- A new correction starts the institution's correction workflow, if it has one with steps. It
-- runs before the insert, after att.check_correction has set the requester (triggers fire in
-- name order). The title names the subject, lecture, enrolment number and the change, not the
-- student's name.
create or replace function att.start_correction_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_workflow uuid;
  v_dept uuid;
  v_title text;
begin
  select correction_workflow_id into v_workflow from att.settings where institution_id = new.institution_id;
  if v_workflow is null then
    return new;
  end if;
  select p.department_id,
         sub.code || ' lecture ' || l.lecture_no || ', ' || to_char(l.lecture_date, 'DD Mon YYYY') || ' · ' || e.enrolment_no
           || ' (' || coalesce(fc.code, 'unmarked') || ' to ' || tc.code || ')'
    into v_dept, v_title
    from tt.lectures l
    join acad.subjects sub on sub.id = l.subject_id
    join acad.batches b on b.id = l.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id
    join stu.enrolments e on e.id = new.enrolment_id
    left join att.status_codes fc on fc.id = new.from_status_code_id
    join att.status_codes tc on tc.id = new.to_status_code_id
   where l.id = new.lecture_id;
  new.workflow_request_id := wfl.start(v_workflow, new.requested_by, v_dept, 'correction', new.id, left(v_title, 200), new.reason);
  return new;
end $$;
create trigger start_workflow before insert on att.corrections for each row execute function att.start_correction_workflow();

-- A correction in a workflow is decided there: a direct decision is refused.
create or replace function att.guard_correction_decision() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.status = 'pending' and new.status <> 'pending' and old.workflow_request_id is not null
     and coalesce(current_setting('app.wfl_correction', true), '') <> 'on'
     and exists (select 1 from wfl.requests where id = old.workflow_request_id and status = 'in_progress') then
    raise exception 'this correction is in an approval workflow; it is decided in Approvals' using errcode = '55000';
  end if;
  return new;
end $$;
-- Named to run before check_correction (triggers fire in name order).
create trigger a_guard_decision before update of status on att.corrections for each row execute function att.guard_correction_decision();

-- The workflow's outcome decides its subject: leave, fee relief or an attendance correction
-- (approved, which changes the mark, or rejected with the reason).
create or replace function wfl.decide_subject() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  lr hrm.leave_requests;
  t hrm.leave_types;
  c fin.concessions;
  ac att.corrections;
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
  elsif new.subject = 'correction' then
    select * into ac from att.corrections where id = new.subject_id for update;
    if ac.id is null or ac.status <> 'pending' then
      return null;
    end if;
    perform set_config('app.wfl_correction', 'on', true);
    -- att.check_correction records the decider.
    update att.corrections
       set status = new.status::text::att.correction_status, decision_note = left(v_note, 500), updated_by = app.current_user_id()
     where id = ac.id;
    perform set_config('app.wfl_correction', 'off', true);
    if new.status = 'approved' then
      -- Past the marking window, as a direct approval does; att.check_mark still checks the class
      -- and the status code.
      perform set_config('app.att_correction', 'on', true);
      insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id, source, created_by, updated_by)
      values (ac.group_id, ac.institution_id, ac.lecture_id, ac.enrolment_id, ac.to_status_code_id, 'manual', app.current_user_id(), app.current_user_id())
      on conflict (lecture_id, enrolment_id) do update set status_code_id = excluded.status_code_id, updated_by = excluded.updated_by;
      perform set_config('app.att_correction', '', true);
    end if;
  end if;
  return null;
end $$;
