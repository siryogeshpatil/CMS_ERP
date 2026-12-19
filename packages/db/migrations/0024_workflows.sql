-- WFL-01: a generic workflow engine that drives approvals with states, assignees, SLAs, comments
-- and history.
--
-- An institution defines workflows: ordered steps, each decided by whoever holds a role, either
-- in the requester's department or across the institution, within a number of hours (the SLA).
-- Request types (a bonafide certificate, an experience letter, a no-objection certificate…)
-- say which workflow they follow and who may raise them. A request copies its workflow's steps
-- when it is raised, so later edits to the workflow do not change requests already moving.
--
-- Only the people who can act at the current step can approve or reject it, and never the
-- requester. Every action, comment and missed deadline is kept in the request's history.

create schema wfl;
grant usage on schema wfl to ucmaqs_app;

create type wfl.step_scope as enum ('department', 'institution');
create type wfl.requesters as enum ('students', 'staff', 'everyone');
create type wfl.status as enum ('in_progress', 'approved', 'rejected', 'withdrawn');
create type wfl.action as enum ('submitted', 'approved', 'rejected', 'commented', 'withdrawn', 'overdue');

create table wfl.workflows (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(name) between 3 and 120),
  description text not null default '' check (length(description) <= 1000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, name),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table wfl.steps (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  workflow_id uuid not null references wfl.workflows (id) on delete cascade,
  seq int not null check (seq between 1 and 10),
  name text not null check (length(name) between 2 and 80),
  role_id uuid not null references iam.roles (id),
  scope wfl.step_scope not null,
  sla_hours int not null check (sla_hours between 1 and 2160),
  unique (workflow_id, seq)
);

-- A step's role must be one the institution can use: a standard role or its group's own.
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
  return new;
end $$;
create trigger check_row before insert or update on wfl.steps for each row execute function wfl.check_step();

create table wfl.request_types (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(name) between 3 and 120),
  description text not null default '' check (length(description) <= 1000),
  workflow_id uuid not null references wfl.workflows (id),
  requesters wfl.requesters not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, name),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function wfl.check_type() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from wfl.workflows w where w.id = new.workflow_id and w.institution_id = new.institution_id) then
    raise exception 'workflow not found' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_row before insert or update on wfl.request_types for each row execute function wfl.check_type();

create table wfl.requests (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  request_type_id uuid not null references wfl.request_types (id),
  requester_id uuid not null references iam.users (id),
  -- The requester's department, for steps decided within a department.
  department_id uuid references org.departments (id),
  title text not null check (length(title) between 3 and 200),
  details text not null default '' check (length(details) <= 5000),
  -- The workflow's steps when the request was raised: [{seq, name, roleId, roleName, scope, slaHours}].
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 10),
  current_seq int not null default 1,
  status wfl.status not null default 'in_progress',
  due_at timestamptz,
  overdue boolean not null default false,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((status = 'in_progress') = (decided_at is null)),
  check (status <> 'in_progress' or due_at is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index requests_requester on wfl.requests (requester_id, created_at desc);
create index requests_open on wfl.requests (institution_id, status) where status = 'in_progress';

create table wfl.events (
  id uuid primary key default app.uuid_v7(),
  request_id uuid not null references wfl.requests (id),
  actor_id uuid references iam.users (id),
  action wfl.action not null,
  step_seq int,
  comment text check (comment is null or length(comment) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index events_request on wfl.events (request_id, id);

-- ---------------------------------------------------------------------------
-- Who can act

-- Who can decide a request's current step: holders of the step's role in the requester's
-- department (department steps), or across the institution or its group. The requester never
-- decides their own request.
create or replace function wfl.assignees(p_request uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct a.user_id), '{}')
    from wfl.requests r
    cross join lateral (select s from jsonb_array_elements(r.steps) s where (s ->> 'seq')::int = r.current_seq) st
    join iam.user_role_assignments a on a.role_id = (st.s ->> 'roleId')::uuid
    join iam.users u on u.id = a.user_id and u.status = 'active'
   where r.id = p_request and r.status = 'in_progress' and a.user_id <> r.requester_id
     and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
     and case
           when st.s ->> 'scope' = 'department' and r.department_id is not null
             then a.scope_type = 'department' and a.scope_id = r.department_id
           -- The requester's department is not known: anyone with the role in the institution.
           when st.s ->> 'scope' = 'department'
             then (a.scope_type in ('institution', 'campus', 'department') and a.institution_id = r.institution_id)
                  or (a.scope_type = 'group' and a.group_id = r.group_id)
           else (a.scope_type = 'institution' and a.institution_id = r.institution_id)
                or (a.scope_type = 'group' and a.group_id = r.group_id)
         end
$$;
revoke execute on function wfl.assignees(uuid) from public;
grant execute on function wfl.assignees(uuid) to ucmaqs_app;

create or replace function wfl.can_act(p_request uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select p_user = any (wfl.assignees(p_request))
$$;
revoke execute on function wfl.can_act(uuid, uuid) from public;
grant execute on function wfl.can_act(uuid, uuid) to ucmaqs_app;

create or replace function wfl.assignee_names(p_request uuid) returns text[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(display_name order by display_name), '{}') from iam.users where id = any (wfl.assignees(p_request))
$$;
revoke execute on function wfl.assignee_names(uuid) from public;
grant execute on function wfl.assignee_names(uuid) to ucmaqs_app;

-- Where a person reads about a request: students in the portal, staff in the main app.
create or replace function wfl.link(p_request uuid, p_user uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when exists (select 1 from stu.students s where s.user_id = p_user)
                   and not exists (select 1 from iam.user_role_assignments a where a.user_id = p_user and a.revoked_at is null and a.scope_type not in ('self'))
              then '/portal/requests/' || p_request
              else '/requests/' || p_request end
$$;

create or replace function wfl.notify_assignees(p_request uuid, p_kind text, p_title text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r wfl.requests;
  u uuid;
begin
  select * into r from wfl.requests where id = p_request;
  foreach u in array wfl.assignees(p_request) loop
    perform ntf.send(array[u], r.group_id, r.institution_id, p_kind, p_title,
      r.title || ' · due ' || ntf.local_time(r.institution_id, r.due_at), '/approvals/' || r.id, null);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Raising and deciding requests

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
  select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours) order by s.seq)
    into v_steps
    from wfl.steps s join iam.roles r on r.id = s.role_id where s.workflow_id = t.workflow_id;
  if v_steps is null then
    raise exception 'this request type''s workflow has no steps yet' using errcode = '55000';
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, requester_id, department_id, title, details, steps, due_at, created_by, updated_by)
  values (t.group_id, t.institution_id, t.id, me, v_dept, p_title, coalesce(p_details, ''), v_steps,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), me, me)
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, me, 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || t.name);
  return v_id;
end $$;
revoke execute on function wfl.submit(uuid, text, text) from public;
grant execute on function wfl.submit(uuid, text, text) to ucmaqs_app;

-- The request types the signed-in user may raise.
create or replace function wfl.available_types()
returns table (id uuid, institution_id uuid, institution_name text, name text, description text, steps int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select t.id, t.institution_id, i.name, t.name, t.description, (select count(*)::int from wfl.steps s where s.workflow_id = t.workflow_id)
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
revoke execute on function wfl.available_types() from public;
grant execute on function wfl.available_types() to ucmaqs_app;

-- approve, reject (a reason is required), comment, or withdraw (the requester, while it is open).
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
  select name into v_type from wfl.request_types where id = r.request_type_id;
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
    update wfl.requests set status = 'rejected', decided_at = now(), due_at = null, updated_by = me where id = p_request;
    insert into wfl.events (request_id, actor_id, action, step_seq, comment) values (p_request, me, 'rejected', r.current_seq, p_comment);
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
revoke execute on function wfl.act(uuid, text, text, int) from public;
grant execute on function wfl.act(uuid, text, text, int) to ucmaqs_app;

-- Requests past their step's deadline: noted once in the history, and the people who can act
-- and the institution's administrators are told.
create or replace function wfl.sweep() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r wfl.requests;
  n int := 0;
begin
  for r in select * from wfl.requests where status = 'in_progress' and not overdue and due_at < now() for update skip locked loop
    update wfl.requests set overdue = true where id = r.id;
    insert into wfl.events (request_id, actor_id, action, step_seq) values (r.id, null, 'overdue', r.current_seq);
    perform wfl.notify_assignees(r.id, 'workflow.overdue', 'Overdue: ' || r.title);
    perform ntf.send(array(select a.user_id from iam.user_role_assignments a join iam.roles ro on ro.id = a.role_id
                            where ro.code in ('institution_admin', 'principal') and a.revoked_at is null
                              and a.scope_type = 'institution' and a.institution_id = r.institution_id),
      r.group_id, r.institution_id, 'workflow.overdue', 'Overdue: ' || r.title,
      'Step ' || r.current_seq || ' (' || (r.steps -> (r.current_seq - 1) ->> 'name') || ') is past its deadline', '/requests/' || r.id, null);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function wfl.sweep() from public;
grant execute on function wfl.sweep() to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('workflow.task', 'Request waiting for your approval', 'Whoever can decide the step', true),
  ('workflow.overdue', 'Request past its deadline', 'Whoever can decide the step, and the institution''s administrators', true),
  ('workflow.decision', 'Your request decided', 'The requester', true),
  ('workflow.comment', 'Comment on a request', 'The requester, or whoever can decide the step', true);

-- ---------------------------------------------------------------------------
-- Touch, audit, row-level security, grants

do $$
declare t text;
begin
  foreach t in array array['workflows', 'request_types', 'requests'] loop
    execute format('create trigger touch before update on wfl.%I for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['workflows', 'steps', 'request_types', 'requests'] loop
    execute format('create trigger audit after insert or update or delete on wfl.%I for each row execute function ops.audit_row()', t);
    execute format('alter table wfl.%I enable row level security', t);
  end loop;
  foreach t in array array['workflows', 'steps', 'request_types'] loop
    execute format($p$create policy rw on wfl.%I for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

-- Requests are read by their requester, or within the institution (the API checks who may see).
create policy see on wfl.requests for select using (requester_id = app.current_user_id() or app.can_see(group_id, institution_id));
alter table wfl.events enable row level security;
create policy see on wfl.events for select using (exists (select 1 from wfl.requests r where r.id = request_id));

grant select, insert, update on wfl.workflows, wfl.request_types to ucmaqs_app;
grant select, insert, update, delete on wfl.steps to ucmaqs_app;
grant select on wfl.requests, wfl.events to ucmaqs_app;

-- Requests with the names a reader needs. A requester (a student, say) may not be able to read
-- the institution's tables directly, so these views apply the same rule as the policy above.
create view wfl.request_list with (security_barrier) as
  select q.id, q.version, q.group_id, q.institution_id, i.name as institution_name, q.request_type_id, t.name as type_name,
         q.title, q.details, q.status, q.current_seq, jsonb_array_length(q.steps) as step_count,
         q.steps -> (q.current_seq - 1) ->> 'name' as current_step_name, q.steps, q.due_at,
         q.overdue or (q.status = 'in_progress' and q.due_at < now()) as overdue, q.decided_at, q.created_at,
         q.requester_id, u.display_name as requester_name, d.name as department_name
    from wfl.requests q join wfl.request_types t on t.id = q.request_type_id join org.institutions i on i.id = q.institution_id
    join iam.users u on u.id = q.requester_id left join org.departments d on d.id = q.department_id
   where q.requester_id = app.current_user_id() or app.can_see(q.group_id, q.institution_id);

create view wfl.request_history with (security_barrier) as
  select e.id, e.request_id, e.action, e.step_seq, e.comment, e.created_at, e.actor_id, u.display_name as actor_name
    from wfl.events e join wfl.requests q on q.id = e.request_id left join iam.users u on u.id = e.actor_id
   where q.requester_id = app.current_user_id() or app.can_see(q.group_id, q.institution_id);

grant select on wfl.request_list, wfl.request_history to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('wfl.workflow.manage', 'wfl', 'Define approval workflows and the request types that use them', false),
  ('wfl.request.view', 'wfl', 'See every request and its history in scope', false);

with grants (role_code, perms) as (values
  ('super_admin', array['wfl.workflow.manage', 'wfl.request.view']),
  ('group_admin', array['wfl.workflow.manage', 'wfl.request.view']),
  ('institution_admin', array['wfl.workflow.manage', 'wfl.request.view']),
  ('principal', array['wfl.workflow.manage', 'wfl.request.view']),
  ('vice_principal', array['wfl.request.view']),
  ('auditor', array['wfl.request.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
