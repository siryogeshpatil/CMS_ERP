-- WFL-01: conditional steps. A step can apply only from an amount upwards, so that, for example,
-- the trustee signs off fee relief only from ₹25,000. A request copies just the steps that apply
-- to its amount, numbered 1, 2, 3… in order, and keeps each step's threshold for its history.
-- Requests with no amount (those raised from a request type, leave and attendance corrections)
-- leave such steps out; if no step applies, a module's record is decided directly as before.

alter table wfl.steps add column min_amount numeric(12, 2) check (min_amount is null or min_amount > 0);
alter table wfl.requests add column amount numeric(12, 2);

-- Requests show their amount.
create or replace view wfl.request_list with (security_barrier) as
  select q.id, q.version, q.group_id, q.institution_id, i.name as institution_name, q.request_type_id, wfl.type_name(q.request_type_id, q.subject) as type_name,
         q.title, q.details, q.status, q.current_seq, jsonb_array_length(q.steps) as step_count,
         q.steps -> (q.current_seq - 1) ->> 'name' as current_step_name, q.steps, q.due_at,
         q.overdue or (q.status = 'in_progress' and q.due_at < now()) as overdue, q.decided_at, q.created_at,
         q.requester_id, u.display_name as requester_name, d.name as department_name, q.subject, q.subject_id, q.amount
    from wfl.requests q left join wfl.request_types t on t.id = q.request_type_id join org.institutions i on i.id = q.institution_id
    join iam.users u on u.id = q.requester_id left join org.departments d on d.id = q.department_id
   where q.requester_id = app.current_user_id() or app.can_see(q.group_id, q.institution_id);

-- The steps of a workflow that apply to an amount, numbered from 1; null when none apply.
create or replace function wfl.steps_for(p_workflow uuid, p_amount numeric) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_agg(jsonb_build_object('seq', s.n, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours,
                                      'minAmount', s.min_amount) order by s.n)
    from (select x.*, row_number() over (order by x.seq)::int as n from wfl.steps x
           where x.workflow_id = p_workflow and (x.min_amount is null or (p_amount is not null and p_amount >= x.min_amount))) s
    join iam.roles r on r.id = s.role_id
$$;
revoke execute on function wfl.steps_for(uuid, numeric) from public;

create or replace function wfl.submit(p_type uuid, p_title text, p_details text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  me uuid := app.current_user_id();
  t wfl.request_types;
  v_student boolean;
  v_staff boolean;
  v_dept uuid;
  v_steps jsonb;
  v_id uuid;
begin
  select * into t from wfl.request_types where id = p_type and active;
  if not found or not exists (select 1 from wfl.workflows w where w.id = t.workflow_id and w.active) then
    raise exception 'request type not found' using errcode = 'P0002';
  end if;
  select p.department_id into v_dept
    from stu.students s join stu.enrolments e on e.student_id = s.id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
   where s.user_id = me and e.institution_id = t.institution_id and e.status in ('admitted', 'active')
   order by e.created_at desc limit 1;
  v_student := found;
  v_staff := exists (select 1 from iam.user_role_assignments a
                      where a.user_id = me and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
                        and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = t.institution_id)
                             or (a.scope_type = 'group' and a.group_id = t.group_id)));
  if not ((t.requesters in ('students', 'everyone') and v_student) or (t.requesters in ('staff', 'everyone') and v_staff)) then
    raise exception 'request type not found' using errcode = 'P0002';
  end if;
  if v_staff and (t.requesters = 'staff' or not v_student) then
    select coalesce((select department_id from hrm.staff where user_id = me and institution_id = t.institution_id),
                    (select a.scope_id from iam.user_role_assignments a where a.user_id = me and a.scope_type = 'department'
                        and a.institution_id = t.institution_id and a.revoked_at is null limit 1))
      into v_dept;
  end if;
  -- A request raised this way carries no amount, so steps for amounts from a threshold are left out.
  v_steps := wfl.steps_for(t.workflow_id, null);
  if v_steps is null then
    raise exception 'this request type''s workflow has no steps that apply to it' using errcode = '55000';
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, requester_id, department_id, title, details, steps, due_at, created_by, updated_by)
  values (t.group_id, t.institution_id, t.id, me, v_dept, p_title, coalesce(p_details, ''), v_steps,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), me, me)
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, me, 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || t.name);
  return v_id;
end $$;

drop function wfl.start(uuid, uuid, uuid, text, uuid, text, text);
-- Starts a workflow request for a record of another module, with the steps that apply to its
-- amount. Called only by that module's own functions, which have already checked who may raise it.
create or replace function wfl.start(p_workflow uuid, p_requester uuid, p_department uuid, p_subject text, p_subject_id uuid, p_title text, p_details text,
                                     p_amount numeric default null)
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
  v_steps := wfl.steps_for(w.id, p_amount);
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
revoke execute on function wfl.start(uuid, uuid, uuid, text, uuid, text, text, numeric) from public;

-- Fee relief passes its amount, so steps from a threshold apply to larger relief only.
create or replace function fin.start_concession_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_workflow uuid;
  v_inv text;
  v_enr text;
begin
  select concession_workflow_id into v_workflow from fin.settings where institution_id = new.institution_id;
  if v_workflow is null then
    return new;
  end if;
  select i.number, e.enrolment_no into v_inv, v_enr
    from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id where i.id = new.invoice_id;
  new.workflow_request_id := wfl.start(v_workflow, new.requested_by, null, 'concession', new.id,
    left(new.scheme_name || ' · ₹' || to_char(new.amount, 'FM99,99,99,990.00') || ' on ' || v_inv || ' (' || v_enr || ')', 200),
    new.reason || coalesce(E'\nReference: ' || new.reference, ''), new.amount);
  return new;
end $$;

-- The number of steps a request type's requests go through.
create or replace function wfl.available_types()
returns table (id uuid, institution_id uuid, institution_name text, name text, description text, steps int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select t.id, t.institution_id, i.name, t.name, t.description, (select count(*)::int from wfl.steps s where s.workflow_id = t.workflow_id and s.min_amount is null)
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
