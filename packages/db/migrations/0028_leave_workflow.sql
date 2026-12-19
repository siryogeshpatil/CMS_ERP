-- WFL-01 for leave: leave requests can go through an approval workflow.
--
-- An institution may choose a workflow for leave in its HR settings. A staff member's leave
-- request then also starts a workflow request (the subject 'leave'), copying the workflow's
-- steps, and the people at each step decide it in their approvals inbox. When the last step
-- approves, the leave is approved (if the balance still allows it); when any step rejects, the
-- leave is rejected with that reason. While a leave request is in a workflow it cannot be
-- decided directly, and withdrawing the leave withdraws its workflow request. Leave requested
-- before a workflow was chosen, or by a staff member with no account, is decided directly as
-- before.

-- Requests that come from another module name their subject instead of a request type.
alter table wfl.requests alter column request_type_id drop not null;
alter table wfl.requests add column subject text check (subject in ('leave')), add column subject_id uuid;
alter table wfl.requests add constraint requests_type_or_subject check ((request_type_id is null) = (subject is not null) and (subject is null) = (subject_id is null));
create unique index requests_subject on wfl.requests (subject, subject_id) where subject is not null;

create or replace function wfl.type_name(p_type uuid, p_subject text) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce((select name from wfl.request_types where id = p_type), case p_subject when 'leave' then 'Leave' end, 'Request')
$$;
revoke execute on function wfl.type_name(uuid, text) from public;
grant execute on function wfl.type_name(uuid, text) to ucmaqs_app;

create or replace view wfl.request_list with (security_barrier) as
  select q.id, q.version, q.group_id, q.institution_id, i.name as institution_name, q.request_type_id, wfl.type_name(q.request_type_id, q.subject) as type_name,
         q.title, q.details, q.status, q.current_seq, jsonb_array_length(q.steps) as step_count,
         q.steps -> (q.current_seq - 1) ->> 'name' as current_step_name, q.steps, q.due_at,
         q.overdue or (q.status = 'in_progress' and q.due_at < now()) as overdue, q.decided_at, q.created_at,
         q.requester_id, u.display_name as requester_name, d.name as department_name, q.subject, q.subject_id
    from wfl.requests q left join wfl.request_types t on t.id = q.request_type_id join org.institutions i on i.id = q.institution_id
    join iam.users u on u.id = q.requester_id left join org.departments d on d.id = q.department_id
   where q.requester_id = app.current_user_id() or app.can_see(q.group_id, q.institution_id);

-- Starts a workflow request for a record of another module. Called only by that module's own
-- functions, which have already checked who may raise it.
create or replace function wfl.start(p_workflow uuid, p_requester uuid, p_department uuid, p_subject text, p_subject_id uuid, p_title text, p_details text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w wfl.workflows;
  v_steps jsonb;
  v_id uuid;
begin
  select * into w from wfl.workflows where id = p_workflow and active;
  if not found then
    return null;
  end if;
  select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours) order by s.seq)
    into v_steps
    from wfl.steps s join iam.roles r on r.id = s.role_id where s.workflow_id = w.id;
  if v_steps is null then
    return null;
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, subject, subject_id, requester_id, department_id, title, details, steps, due_at,
                            created_by, updated_by)
  values (w.group_id, w.institution_id, null, p_subject, p_subject_id, p_requester, p_department, p_title, coalesce(p_details, ''), v_steps,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, app.current_user_id(), 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || wfl.type_name(null, p_subject));
  return v_id;
end $$;
revoke execute on function wfl.start(uuid, uuid, uuid, text, uuid, text, text) from public;

create or replace function wfl.act(p_request uuid, p_action text, p_comment text, p_version int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  me uuid := app.current_user_id();
  r wfl.requests;
  v_last int;
  v_next jsonb;
  v_type text;
begin
  select * into r from wfl.requests where id = p_request for update;
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if p_version is not null and r.version <> p_version then
    raise exception 'this request was changed by someone else' using errcode = 'UC412';
  end if;
  v_type := wfl.type_name(r.request_type_id, r.subject);
  v_last := jsonb_array_length(r.steps);

  if p_action = 'comment' then
    if p_comment is null or btrim(p_comment) = '' then
      raise exception 'write a comment' using errcode = '22023';
    end if;
    if not (r.requester_id = me or wfl.can_act(p_request, me)
            or exists (select 1 from wfl.events e where e.request_id = p_request and e.actor_id = me)) then
      raise exception 'request not found' using errcode = 'P0002';
    end if;
    insert into wfl.events (request_id, actor_id, action, step_seq, comment) values (p_request, me, 'commented', r.current_seq, p_comment);
    if me = r.requester_id then
      perform wfl.notify_assignees(p_request, 'workflow.comment', 'New comment: ' || r.title);
    else
      perform ntf.send(array[r.requester_id], r.group_id, r.institution_id, 'workflow.comment', 'New comment: ' || r.title,
        left(p_comment, 300), wfl.link(p_request, r.requester_id), null);
    end if;
    return;
  end if;

  if r.status <> 'in_progress' then
    raise exception 'this request has already been decided' using errcode = '55000';
  end if;

  if p_action = 'withdraw' then
    if r.requester_id <> me then
      raise exception 'only the requester can withdraw a request' using errcode = '42501';
    end if;
    if r.subject = 'leave' then
      raise exception 'withdraw the leave itself from My HR' using errcode = '55000';
    end if;
    update wfl.requests set status = 'withdrawn', decided_at = now(), due_at = null, updated_by = me where id = p_request;
    insert into wfl.events (request_id, actor_id, action, step_seq, comment) values (p_request, me, 'withdrawn', r.current_seq, nullif(btrim(coalesce(p_comment, '')), ''));
    return;
  end if;

  if not wfl.can_act(p_request, me) then
    raise exception 'you cannot decide this step' using errcode = '42501';
  end if;

  if p_action = 'reject' then
    if p_comment is null or btrim(p_comment) = '' then
      raise exception 'give a reason for rejecting' using errcode = '22023';
    end if;
    -- The event first, so a module deciding its own record from the outcome can read the reason.
    insert into wfl.events (request_id, actor_id, action, step_seq, comment) values (p_request, me, 'rejected', r.current_seq, p_comment);
    update wfl.requests set status = 'rejected', decided_at = now(), due_at = null, updated_by = me where id = p_request;
    perform ntf.send(array[r.requester_id], r.group_id, r.institution_id, 'workflow.decision', 'Not approved: ' || r.title,
      left(p_comment, 300), wfl.link(p_request, r.requester_id), null);
  elsif p_action = 'approve' then
    insert into wfl.events (request_id, actor_id, action, step_seq, comment) values (p_request, me, 'approved', r.current_seq, nullif(btrim(coalesce(p_comment, '')), ''));
    if r.current_seq >= v_last then
      update wfl.requests set status = 'approved', decided_at = now(), due_at = null, updated_by = me where id = p_request;
      perform ntf.send(array[r.requester_id], r.group_id, r.institution_id, 'workflow.decision', 'Approved: ' || r.title,
        v_type || ' · all steps approved', wfl.link(p_request, r.requester_id), null);
    else
      v_next := r.steps -> r.current_seq;
      update wfl.requests set current_seq = r.current_seq + 1, overdue = false, updated_by = me,
             due_at = now() + make_interval(hours => (v_next ->> 'slaHours')::int)
       where id = p_request;
      perform wfl.notify_assignees(p_request, 'workflow.task', 'To approve: ' || v_type);
    end if;
  else
    raise exception 'unknown action' using errcode = '22023';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Leave

alter table hrm.settings add column leave_workflow_id uuid references wfl.workflows (id);
alter table hrm.leave_requests add column workflow_request_id uuid references wfl.requests (id);

create or replace function hrm.check_settings_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.leave_workflow_id is not null
     and not exists (select 1 from wfl.workflows w where w.id = new.leave_workflow_id and w.institution_id = new.institution_id) then
    raise exception 'workflow not found' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_workflow before insert or update of leave_workflow_id on hrm.settings for each row execute function hrm.check_settings_workflow();

-- A new leave request starts the institution's leave workflow, if it has one with steps.
create or replace function hrm.start_leave_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff;
  t hrm.leave_types;
  v_workflow uuid;
  v_req uuid;
begin
  select leave_workflow_id into v_workflow from hrm.settings where institution_id = new.institution_id;
  select * into s from hrm.staff where id = new.staff_id;
  if v_workflow is null or s.user_id is null then
    return null;
  end if;
  select * into t from hrm.leave_types where id = new.leave_type_id;
  v_req := wfl.start(v_workflow, s.user_id, s.department_id, 'leave', new.id,
    left(t.name || ' · ' || to_char(new.from_date, 'DD Mon YYYY')
      || case when new.to_date <> new.from_date then ' to ' || to_char(new.to_date, 'DD Mon YYYY') else '' end
      || ' (' || trim_scale(new.days) || case when new.days = 1 then ' day)' else ' days)' end, 200),
    new.reason);
  if v_req is not null then
    update hrm.leave_requests set workflow_request_id = v_req where id = new.id;
  end if;
  return null;
end $$;
create trigger start_workflow after insert on hrm.leave_requests for each row execute function hrm.start_leave_workflow();

-- Leave in a workflow is decided there: a direct decision is refused.
create or replace function hrm.guard_leave_decision() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.status = 'pending' and new.status in ('approved', 'rejected') and old.workflow_request_id is not null
     and coalesce(current_setting('app.wfl_leave', true), '') <> 'on'
     and exists (select 1 from wfl.requests where id = old.workflow_request_id and status = 'in_progress') then
    raise exception 'this leave is in an approval workflow; it is decided in Approvals' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger guard_decision before update of status on hrm.leave_requests for each row execute function hrm.guard_leave_decision();

-- Withdrawing pending leave withdraws its workflow request too.
create or replace function hrm.withdraw_leave_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.status = 'pending' and new.status = 'withdrawn' and new.workflow_request_id is not null then
    update wfl.requests set status = 'withdrawn', decided_at = now(), due_at = null, updated_by = app.current_user_id()
     where id = new.workflow_request_id and status = 'in_progress';
    if found then
      insert into wfl.events (request_id, actor_id, action, step_seq, comment)
      select id, app.current_user_id(), 'withdrawn', current_seq, 'Leave withdrawn' from wfl.requests where id = new.workflow_request_id;
    end if;
  end if;
  return null;
end $$;
create trigger withdraw_workflow after update of status on hrm.leave_requests for each row execute function hrm.withdraw_leave_workflow();

-- The workflow's outcome decides the leave: approved after the last step (if the balance still
-- allows it), or rejected with the step's reason.
create or replace function wfl.decide_subject() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  lr hrm.leave_requests;
  t hrm.leave_types;
  v_avail numeric;
  v_note text;
begin
  if new.subject is distinct from 'leave' or old.status <> 'in_progress' or new.status not in ('approved', 'rejected') then
    return null;
  end if;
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
  select comment into v_note from wfl.events where request_id = new.id and action in ('approved', 'rejected') order by id desc limit 1;
  perform set_config('app.wfl_leave', 'on', true);
  update hrm.leave_requests
     set status = new.status::text::hrm.leave_status, decided_by = app.current_user_id(), decided_at = now(),
         decision_note = left(v_note, 500), updated_by = app.current_user_id()
   where id = lr.id;
  perform set_config('app.wfl_leave', 'off', true);
  return null;
end $$;
create trigger decide_subject after update of status on wfl.requests for each row execute function wfl.decide_subject();
