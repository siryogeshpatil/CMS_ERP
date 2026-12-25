-- WFL-01: delegation. Someone who decides approval steps can name a colleague to decide them in
-- their place between two dates (both included, in the institution's own calendar), say while on
-- leave. The colleague then sees those steps under Approvals and can decide them; the person who
-- delegated can still decide them too. A decision taken this way is recorded as on behalf of the
-- person who delegated. Delegation does not pass on: a stand-in's own stand-in does not inherit it,
-- and nobody ever decides their own request.

create table wfl.delegations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  delegator_id uuid not null references iam.users (id),
  delegate_id uuid not null references iam.users (id),
  starts_on date not null,
  ends_on date not null,
  note text not null default '' check (length(note) <= 500),
  revoked_at timestamptz,
  revoked_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (delegator_id <> delegate_id),
  check (ends_on >= starts_on and ends_on - starts_on <= 366),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index delegations_delegator on wfl.delegations (delegator_id, institution_id) where revoked_at is null;
create index delegations_delegate on wfl.delegations (delegate_id) where revoked_at is null;
create trigger touch before update on wfl.delegations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on wfl.delegations for each row execute function ops.audit_row();
alter table wfl.delegations enable row level security;
create policy rw on wfl.delegations for all
  using (delegator_id = app.current_user_id() or delegate_id = app.current_user_id() or app.can_see(group_id, institution_id))
  with check (app.can_see(group_id, institution_id));
grant select, insert on wfl.delegations to ucmaqs_app;
grant update (revoked_at, revoked_by, updated_by) on wfl.delegations to ucmaqs_app;

-- Only revoking changes a delegation, once.
create or replace function wfl.check_delegation() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if old.revoked_at is not null or new.revoked_at is null
       or (new.delegator_id, new.delegate_id, new.starts_on, new.ends_on, new.note) is distinct from (old.delegator_id, old.delegate_id, old.starts_on, old.ends_on, old.note) then
      raise exception 'a delegation can only be ended, once' using errcode = '55000';
    end if;
    new.revoked_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_row before insert or update on wfl.delegations for each row execute function wfl.check_delegation();

-- Who holds the current step's role: the people a step goes to before any delegation.
create or replace function wfl.role_assignees(p_request uuid) returns uuid[]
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
revoke execute on function wfl.role_assignees(uuid) from public;

-- Who can decide a request's current step: those who hold its role, and anyone standing in for
-- one of them today. Never the requester.
create or replace function wfl.assignees(p_request uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with base as (select wfl.role_assignees(p_request) as ids)
  select coalesce(array_agg(distinct x), '{}')
    from (select unnest(base.ids) as x from base
          union
          select d.delegate_id
            from base, wfl.requests r
            join org.institutions i on i.id = r.institution_id
            join wfl.delegations d on d.institution_id = r.institution_id
            join iam.users u on u.id = d.delegate_id and u.status = 'active'
           where r.id = p_request and r.status = 'in_progress' and d.delegator_id = any (base.ids) and d.revoked_at is null
             and (now() at time zone i.timezone)::date between d.starts_on and d.ends_on and d.delegate_id <> r.requester_id) s
$$;

-- A decision by a stand-in is recorded as on behalf of the person they stand in for.
alter table wfl.events add column on_behalf_of uuid references iam.users (id);

create or replace function wfl.mark_on_behalf() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_base uuid[];
begin
  if new.action not in ('approved', 'rejected') or new.actor_id is null then
    return new;
  end if;
  v_base := wfl.role_assignees(new.request_id);
  if new.actor_id = any (v_base) then
    return new;
  end if;
  select d.delegator_id into new.on_behalf_of
    from wfl.delegations d join wfl.requests r on r.id = new.request_id join org.institutions i on i.id = r.institution_id
   where d.delegate_id = new.actor_id and d.institution_id = r.institution_id and d.delegator_id = any (v_base) and d.revoked_at is null
     and (now() at time zone i.timezone)::date between d.starts_on and d.ends_on
   order by d.created_at limit 1;
  return new;
end $$;
create trigger mark_on_behalf before insert on wfl.events for each row execute function wfl.mark_on_behalf();

create or replace view wfl.request_history with (security_barrier) as
  select e.id, e.request_id, e.action, e.step_seq, e.comment, e.created_at, e.actor_id, u.display_name as actor_name, e.on_behalf_of, b.display_name as on_behalf_of_name
    from wfl.events e join wfl.requests q on q.id = e.request_id left join iam.users u on u.id = e.actor_id left join iam.users b on b.id = e.on_behalf_of
   where q.requester_id = app.current_user_id() or app.can_see(q.group_id, q.institution_id);

-- The staff of an institution, by name, for choosing a stand-in: people with a staff role there
-- (not students or alumni). Only names, and only to its own staff or platform administrators.
create or replace function wfl.staff_of(p_institution uuid)
returns table (id uuid, name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with inst as (select id, group_id from org.institutions where id = p_institution),
  staff as (
    select distinct a.user_id
      from iam.user_role_assignments a join iam.roles r on r.id = a.role_id, inst
     where a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
       and r.code not in ('student', 'alumni')
       and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = inst.id) or (a.scope_type = 'group' and a.group_id = inst.group_id)))
  select u.id, u.display_name from staff join iam.users u on u.id = staff.user_id
   where u.status = 'active' and (app.is_platform() or app.current_user_id() in (select user_id from staff))
   order by u.display_name
$$;
revoke execute on function wfl.staff_of(uuid) from public;
grant execute on function wfl.staff_of(uuid) to ucmaqs_app;
