-- WFL-01: steps that apply only to some leave. A step can apply only from a number of days of
-- leave (the principal signs off leave of 3 days or more) or only to chosen leave types (the
-- management signs off study leave). A leave request copies just the steps that apply to it.
-- Requests that are not leave (request types, fee relief, corrections) leave such steps out,
-- as they leave out steps by amount when they carry none.

alter table wfl.steps
  add column min_days numeric(5, 1) check (min_days is null or (min_days between 0.5 and 365 and min_days * 2 = trunc(min_days * 2))),
  add column leave_type_ids uuid[] check (leave_type_ids is null or cardinality(leave_type_ids) between 1 and 20);

create or replace function wfl.check_step() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w wfl.workflows;
begin
  select * into w from wfl.workflows where id = new.workflow_id;
  if w.institution_id <> new.institution_id or w.group_id <> new.group_id then
    raise exception 'the step belongs to another institution' using errcode = '22023';
  end if;
  if not exists (select 1 from iam.roles r where r.id = new.role_id and (r.group_id is null or r.group_id = w.group_id) and r.code not in ('student', 'alumni')) then
    raise exception 'role not found' using errcode = '22023';
  end if;
  if new.escalate_role_id is not null and (new.escalate_role_id = new.role_id or not exists (
       select 1 from iam.roles r where r.id = new.escalate_role_id and (r.group_id is null or r.group_id = w.group_id) and r.code not in ('student', 'alumni'))) then
    raise exception 'choose a different role to escalate to' using errcode = '22023';
  end if;
  if new.leave_type_ids is not null and exists (
       select 1 from unnest(new.leave_type_ids) x(id)
        where not exists (select 1 from hrm.leave_types t where t.id = x.id and t.institution_id = w.institution_id)) then
    raise exception 'leave type not found' using errcode = '22023';
  end if;
  if new.min_amount is not null and (new.min_days is not null or new.leave_type_ids is not null) then
    raise exception 'a step applies either from an amount or to some leave, not both' using errcode = '22023';
  end if;
  return new;
end $$;

-- The steps of a workflow that apply to a request, numbered from 1; null when none apply.
drop function wfl.steps_for(uuid, numeric);
create function wfl.steps_for(p_workflow uuid, p_amount numeric, p_days numeric default null, p_leave_type uuid default null) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_agg(jsonb_build_object('seq', s.n, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours,
                                      'minAmount', s.min_amount, 'escalateRoleId', s.escalate_role_id, 'escalateRoleName', er.name,
                                      'minDays', s.min_days,
                                      'leaveTypeNames', (select jsonb_agg(t.name order by t.name) from hrm.leave_types t where t.id = any (s.leave_type_ids)))
                   order by s.n)
    from (select x.*, row_number() over (order by x.seq)::int as n from wfl.steps x
           where x.workflow_id = p_workflow
             and (x.min_amount is null or (p_amount is not null and p_amount >= x.min_amount))
             and (x.min_days is null or (p_days is not null and p_days >= x.min_days))
             and (x.leave_type_ids is null or (p_leave_type is not null and p_leave_type = any (x.leave_type_ids)))) s
    join iam.roles r on r.id = s.role_id left join iam.roles er on er.id = s.escalate_role_id
$$;
revoke execute on function wfl.steps_for(uuid, numeric, numeric, uuid) from public;

drop function wfl.start(uuid, uuid, uuid, text, uuid, text, text, numeric);
-- Starts a workflow request for a record of another module, with the steps that apply to its
-- amount, or to its days and type of leave. Called only by that module's own functions, which
-- have already checked who may raise it.
create function wfl.start(p_workflow uuid, p_requester uuid, p_department uuid, p_subject text, p_subject_id uuid, p_title text, p_details text,
                          p_amount numeric default null, p_days numeric default null, p_leave_type uuid default null)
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
  v_steps := wfl.steps_for(w.id, p_amount, p_days, p_leave_type);
  if v_steps is null then
    return null;
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, subject, subject_id, requester_id, department_id, title, details, steps, amount, due_at,
                            created_by, updated_by)
  values (w.group_id, w.institution_id, null, p_subject, p_subject_id, p_requester, p_department, p_title, coalesce(p_details, ''), v_steps, p_amount,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, app.current_user_id(), 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || wfl.type_name(null, p_subject));
  return v_id;
end $$;
revoke execute on function wfl.start(uuid, uuid, uuid, text, uuid, text, text, numeric, numeric, uuid) from public;

-- Leave passes its days and type; if no step applies, the leave is decided directly as before.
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
    new.reason, null, new.days, new.leave_type_id);
  if v_req is not null then
    update hrm.leave_requests set workflow_request_id = v_req where id = new.id;
  end if;
  return null;
end $$;

-- Request types' requests are not leave, so they go through only the steps with no condition.
create or replace function wfl.available_types()
returns table (id uuid, institution_id uuid, institution_name text, name text, description text, steps int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select t.id, t.institution_id, i.name, t.name, t.description,
         (select count(*)::int from wfl.steps s where s.workflow_id = t.workflow_id and s.min_amount is null and s.min_days is null and s.leave_type_ids is null)
    from wfl.request_types t join wfl.workflows w on w.id = t.workflow_id and w.active join org.institutions i on i.id = t.institution_id
   where t.active
     and ((t.requesters in ('students', 'everyone') and exists (
            select 1 from stu.students s join stu.enrolments e on e.student_id = s.id
             where s.user_id = app.current_user_id() and e.institution_id = t.institution_id and e.status in ('admitted', 'active')))
       or (t.requesters in ('staff', 'everyone') and exists (
            select 1 from iam.user_role_assignments a
             where a.user_id = app.current_user_id() and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
               and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = t.institution_id)
                    or (a.scope_type = 'group' and a.group_id = t.group_id)))))
   order by i.name, t.name
$$;
