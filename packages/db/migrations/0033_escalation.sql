-- WFL-01: escalation. A step can name a backup role. When the step misses its deadline (the
-- 15-minute check marks it overdue), holders of the backup role across the institution can also
-- decide it, are told, and the request's history says so. Moving to the next step ends the
-- escalation, since that step starts with its own deadline.

alter table wfl.steps add column escalate_role_id uuid references iam.roles (id);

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
  return new;
end $$;

-- Requests copy each step's backup role with the step.
create or replace function wfl.steps_for(p_workflow uuid, p_amount numeric) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_agg(jsonb_build_object('seq', s.n, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours,
                                      'minAmount', s.min_amount, 'escalateRoleId', s.escalate_role_id, 'escalateRoleName', er.name) order by s.n)
    from (select x.*, row_number() over (order by x.seq)::int as n from wfl.steps x
           where x.workflow_id = p_workflow and (x.min_amount is null or (p_amount is not null and p_amount >= x.min_amount))) s
    join iam.roles r on r.id = s.role_id left join iam.roles er on er.id = s.escalate_role_id
$$;

-- Who holds the current step's role, and once it is overdue its backup role too.
create or replace function wfl.role_assignees(p_request uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct a.user_id), '{}')
    from wfl.requests r
    cross join lateral (select s from jsonb_array_elements(r.steps) s where (s ->> 'seq')::int = r.current_seq) st
    join iam.user_role_assignments a on a.role_id = (st.s ->> 'roleId')::uuid
                                     or (r.overdue and a.role_id = (st.s ->> 'escalateRoleId')::uuid)
    join iam.users u on u.id = a.user_id and u.status = 'active'
   where r.id = p_request and r.status = 'in_progress' and a.user_id <> r.requester_id
     and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
     and case
           -- Escalation goes to the backup role across the institution.
           when a.role_id is distinct from (st.s ->> 'roleId')::uuid
             then (a.scope_type in ('institution', 'campus', 'department') and a.institution_id = r.institution_id)
                  or (a.scope_type = 'group' and a.group_id = r.group_id)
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

create or replace function wfl.sweep() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r wfl.requests;
  n int := 0;
begin
  for r in select * from wfl.requests where status = 'in_progress' and not overdue and due_at < now() for update skip locked loop
    update wfl.requests set overdue = true where id = r.id;
    -- The history says who else can now decide the step.
    insert into wfl.events (request_id, actor_id, action, step_seq, comment)
    values (r.id, null, 'overdue', r.current_seq, 'Now also with ' || (r.steps -> (r.current_seq - 1) ->> 'escalateRoleName'));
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
