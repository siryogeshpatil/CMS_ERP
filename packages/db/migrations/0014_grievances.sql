-- Module 12: student grievances (SRS GRV-01; portal section 12.2 "Communication").
--
-- Each institution configures its grievance categories: who handles them first, who they
-- escalate to, the service-level hours and how long a student may reopen a decision.
-- A student raises a grievance from the portal, optionally as confidential: then no staff
-- screen or API answer shows who raised it, unless someone holding grv.identity.view asks
-- to reveal it, and that reveal is written to the audit log.
--
-- Every change goes through the functions below, which write the action trail in the same
-- transaction. The application role cannot update grievances or actions directly, and it
-- cannot read the columns that identify the student.

create schema grv;
grant usage on schema grv to ucmaqs_app;

create type grv.status as enum ('open', 'in_progress', 'resolved', 'rejected', 'closed');

-- Staff who may handle grievances in an institution: an active role holding grv.grievance.handle
-- at that institution (or inside it), or across its group.
create or replace function grv.handlers(p_inst uuid) returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select distinct u.id, u.display_name::text
    from iam.user_role_assignments a
    join iam.role_permissions rp on rp.role_id = a.role_id and rp.permission_code = 'grv.grievance.handle'
    join iam.roles r on r.id = a.role_id and r.deleted_at is null
    join iam.users u on u.id = a.user_id and u.status = 'active'
    join org.institutions i on i.id = p_inst
   where a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
     and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = i.group_id))
$$;
revoke execute on function grv.handlers(uuid) from public;

-- The same list for staff screens (who to assign to), only for an institution the caller can see.
create or replace function grv.handler_list(p_inst uuid) returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select h.user_id, h.display_name from grv.handlers(p_inst) h
   where exists (select 1 from org.institutions i where i.id = p_inst and app.can_see(i.group_id, i.id))
$$;
revoke execute on function grv.handler_list(uuid) from public;
grant execute on function grv.handler_list(uuid) to ucmaqs_app;

create or replace function grv.is_handler(p_inst uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from iam.user_role_assignments a
      join iam.role_permissions rp on rp.role_id = a.role_id and rp.permission_code = 'grv.grievance.handle'
      join iam.roles r on r.id = a.role_id and r.deleted_at is null
      join iam.users u on u.id = a.user_id and u.status = 'active'
      join org.institutions i on i.id = p_inst
     where a.user_id = p_user and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
       and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = i.group_id)))
$$;
revoke execute on function grv.is_handler(uuid, uuid) from public;

-- ---------------------------------------------------------------------------
-- Categories

create table grv.categories (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9_-]{1,20}$'),
  name text not null check (length(name) between 2 and 120),
  description text not null default '' check (length(description) <= 2000),
  -- Hours a grievance may stay undecided before it escalates (and again after each escalation).
  sla_hours int not null check (sla_hours between 1 and 2160),
  -- Days after a decision during which the student may reopen it; it then closes by itself.
  reopen_days int not null check (reopen_days between 0 and 90),
  allow_confidential boolean not null default true,
  handler_user_id uuid references iam.users (id),
  escalate_to_user_id uuid references iam.users (id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function grv.check_category() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.handler_user_id is not null and not grv.is_handler(new.institution_id, new.handler_user_id) then
    raise exception 'the first handler must be staff who can handle grievances at this institution' using errcode = '55000';
  end if;
  if new.escalate_to_user_id is not null and not grv.is_handler(new.institution_id, new.escalate_to_user_id) then
    raise exception 'the escalation contact must be staff who can handle grievances at this institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a category cannot move to another institution' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_category before insert or update on grv.categories for each row execute function grv.check_category();
create trigger touch before update on grv.categories for each row execute function app.touch_row();
create trigger audit after insert or update or delete on grv.categories for each row execute function ops.audit_row();
alter table grv.categories enable row level security;
create policy rw on grv.categories for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on grv.categories to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Grievances and their action trail

create table grv.counters (
  institution_id uuid not null references org.institutions (id),
  year int not null,
  last int not null default 0,
  primary key (institution_id, year)
);

create table grv.grievances (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  ref text not null,
  category_id uuid not null references grv.categories (id),
  -- Who raised it. Not readable by the application role; see grv.raiser().
  enrolment_id uuid not null references stu.enrolments (id),
  raised_by uuid not null references iam.users (id),
  subject text not null check (length(subject) between 3 and 200),
  description text not null check (length(description) between 10 and 5000),
  confidential boolean not null,
  status grv.status not null default 'open',
  assigned_to uuid references iam.users (id),
  due_at timestamptz not null,
  escalation_level int not null default 0,
  -- The last decision (resolved or rejected); it stays when the student closes, and clears on reopen.
  outcome grv.status check (outcome in ('resolved', 'rejected')),
  resolution text check (resolution is null or length(resolution) between 3 and 5000),
  resolved_at timestamptz,
  closed_at timestamptz,
  reopen_count int not null default 0,
  satisfaction smallint check (satisfaction between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, ref),
  check ((status in ('resolved', 'rejected', 'closed')) = (resolved_at is not null) or status = 'closed'),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index grievances_inst_idx on grv.grievances (institution_id, created_at desc);
create index grievances_open_idx on grv.grievances (due_at) where status in ('open', 'in_progress');
create index grievances_enrolment_idx on grv.grievances (enrolment_id);
create trigger touch before update on grv.grievances for each row execute function app.touch_row();
-- The audit log leaves out who raised it, so confidential grievances stay confidential there too.
create trigger audit after insert or update or delete on grv.grievances for each row execute function ops.audit_row('enrolment_id', 'raised_by');
alter table grv.grievances enable row level security;
create policy read on grv.grievances for select using (app.can_see(group_id, institution_id));
grant select (id, group_id, institution_id, ref, category_id, subject, description, confidential, status, assigned_to, due_at,
  escalation_level, outcome, resolution, resolved_at, closed_at, reopen_count, satisfaction, created_at, updated_at, version)
  on grv.grievances to ucmaqs_app;

create table grv.actions (
  id uuid primary key default app.uuid_v7(),
  grievance_id uuid not null references grv.grievances (id),
  group_id uuid not null,
  institution_id uuid not null,
  at timestamptz not null default clock_timestamp(),
  kind text not null check (kind in ('submitted', 'comment', 'assigned', 'status', 'escalated', 'reopened', 'closed', 'withdrawn')),
  actor_kind text not null check (actor_kind in ('student', 'staff', 'system')),
  -- Not readable by the application role (it identifies the student on their own actions).
  actor_id uuid references iam.users (id),
  -- Staff and system actions only; a student's actions show as "Student".
  actor_name text,
  from_status grv.status,
  to_status grv.status,
  assigned_to uuid references iam.users (id),
  body text check (body is null or length(body) between 1 and 5000),
  -- Internal notes are for staff only and never reach the student.
  internal boolean not null default false,
  check (actor_kind = 'staff' or not internal)
);
create index actions_grievance_idx on grv.actions (grievance_id, at);

create or replace function grv.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'the grievance action trail is append-only' using errcode = '42501';
end $$;
create trigger append_only before update or delete on grv.actions for each row execute function grv.forbid_change();
alter table grv.actions enable row level security;
create policy read on grv.actions for select using (app.can_see(group_id, institution_id));
grant select (id, grievance_id, group_id, institution_id, at, kind, actor_kind, actor_name, from_status, to_status, assigned_to, body, internal)
  on grv.actions to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Helpers used by the functions below (definer, not callable by the app)

create or replace function grv.log(g grv.grievances, p_kind text, p_actor_kind text, p_from grv.status, p_to grv.status,
                                   p_assigned uuid, p_body text, p_internal boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_id uuid;
  v_actor uuid := case when p_actor_kind = 'system' then null else app.current_user_id() end;
begin
  insert into grv.actions (grievance_id, group_id, institution_id, kind, actor_kind, actor_id, actor_name, from_status, to_status, assigned_to, body, internal)
  values (g.id, g.group_id, g.institution_id, p_kind, p_actor_kind, v_actor,
          case p_actor_kind when 'staff' then (select display_name::text from iam.users where id = v_actor) when 'system' then 'System' end,
          p_from, p_to, p_assigned, nullif(btrim(coalesce(p_body, '')), ''), p_internal)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function grv.log(grv.grievances, text, text, grv.status, grv.status, uuid, text, boolean) from public;

-- Staff to tell about a grievance: the person it is assigned to, otherwise every handler.
create or replace function grv.staff_to_tell(g grv.grievances) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when g.assigned_to is not null then array[g.assigned_to]
              else (select coalesce(array_agg(h.user_id), '{}') from grv.handlers(g.institution_id) h) end
$$;
revoke execute on function grv.staff_to_tell(grv.grievances) from public;

create or replace function grv.tell_staff(g grv.grievances, p_users uuid[], p_kind text, p_title text, p_body text, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array(select u from unnest(p_users) u where u is distinct from app.current_user_id()), g.group_id, g.institution_id,
                  p_kind, g.ref || ': ' || p_title, coalesce(p_body, ''), '/grievances/' || g.id, p_source)
$$;
revoke execute on function grv.tell_staff(grv.grievances, uuid[], text, text, text, uuid) from public;

create or replace function grv.tell_student(g grv.grievances, p_title text, p_body text, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[g.raised_by], g.group_id, g.institution_id, 'grievance.update', g.ref || ': ' || p_title,
                  coalesce(p_body, ''), '/portal/grievances/' || g.id, p_source)
$$;
revoke execute on function grv.tell_student(grv.grievances, text, text, uuid) from public;

-- ---------------------------------------------------------------------------
-- Staff actions. The API checks the permission first; these check the row is in scope.

create or replace function grv.load(p_id uuid) returns grv.grievances
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances;
begin
  select * into g from grv.grievances where id = p_id for update;
  if g.id is null or not app.can_see(g.group_id, g.institution_id) then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return g;
end $$;
revoke execute on function grv.load(uuid) from public;

-- Who raised it, as staff may see it: nothing for a confidential grievance unless p_reveal.
create or replace function grv.raiser(p_id uuid, p_reveal boolean default false) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('studentName', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'enrolmentNo', e.enrolment_no,
                            'batchCode', b.code)
    from grv.grievances g join stu.enrolments e on e.id = g.enrolment_id join stu.students s on s.id = e.student_id
    left join acad.batches b on b.id = e.batch_id
   where g.id = p_id and app.can_see(g.group_id, g.institution_id) and (not g.confidential or p_reveal)
$$;
revoke execute on function grv.raiser(uuid, boolean) from public;
grant execute on function grv.raiser(uuid, boolean) to ucmaqs_app;

create or replace function grv.comment(p_id uuid, p_body text, p_internal boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.load(p_id);
  v_action uuid;
begin
  if g.status = 'closed' then
    raise exception 'this grievance is closed' using errcode = '55000';
  end if;
  v_action := grv.log(g, 'comment', 'staff', null, null, null, p_body, p_internal);
  if p_internal then
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.note', 'internal note', left(p_body, 200), v_action);
  else
    perform grv.tell_student(g, 'new reply', left(p_body, 200), v_action);
  end if;
  update grv.grievances set updated_at = now() where id = g.id;
  return v_action;
end $$;
revoke execute on function grv.comment(uuid, text, boolean) from public;
grant execute on function grv.comment(uuid, text, boolean) to ucmaqs_app;

create or replace function grv.assign(p_id uuid, p_version int, p_user uuid, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.load(p_id);
  v_action uuid;
begin
  if g.version <> p_version then
    return false;
  end if;
  if g.status not in ('open', 'in_progress') then
    raise exception 'only an undecided grievance can be assigned' using errcode = '55000';
  end if;
  if not grv.is_handler(g.institution_id, p_user) then
    raise exception 'assign it to staff who can handle grievances at this institution' using errcode = '55000';
  end if;
  update grv.grievances set assigned_to = p_user, updated_by = app.current_user_id() where id = g.id returning * into g;
  v_action := grv.log(g, 'assigned', 'staff', null, null, p_user, p_note, true);
  perform grv.tell_staff(g, array[p_user], 'grievance.assigned', 'assigned to you', g.subject, v_action);
  return true;
end $$;
revoke execute on function grv.assign(uuid, int, uuid, text) from public;
grant execute on function grv.assign(uuid, int, uuid, text) to ucmaqs_app;

-- in_progress (acknowledged), resolved or rejected. A decision needs the action taken, which the student sees.
create or replace function grv.decide(p_id uuid, p_version int, p_to grv.status, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.load(p_id);
  v_from grv.status := g.status;
  v_action uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if g.version <> p_version then
    return false;
  end if;
  if p_to = 'in_progress' and g.status <> 'open' then
    raise exception 'only an open grievance can be taken up' using errcode = '55000';
  end if;
  if p_to in ('resolved', 'rejected') then
    if g.status not in ('open', 'in_progress') then
      raise exception 'this grievance is already decided' using errcode = '55000';
    end if;
    if v_note is null or length(v_note) < 3 then
      raise exception 'say what action was taken' using errcode = '22023';
    end if;
  end if;
  if p_to not in ('in_progress', 'resolved', 'rejected') then
    raise exception 'staff can only take up, resolve or reject a grievance' using errcode = '22023';
  end if;
  update grv.grievances
     set status = p_to, updated_by = app.current_user_id(),
         assigned_to = coalesce(assigned_to, case when p_to = 'in_progress' then app.current_user_id() end),
         resolution = case when p_to = 'in_progress' then resolution else v_note end,
         outcome = case when p_to = 'in_progress' then null else p_to end,
         resolved_at = case when p_to = 'in_progress' then null else now() end
   where id = g.id returning * into g;
  v_action := grv.log(g, 'status', 'staff', v_from, p_to, null, v_note, false);
  perform grv.tell_student(g,
    case p_to when 'in_progress' then 'being looked into' when 'resolved' then 'resolved' else 'not upheld' end,
    case when p_to = 'in_progress' then coalesce(v_note, g.subject) else left(v_note, 200) end, v_action);
  return true;
end $$;
revoke execute on function grv.decide(uuid, int, grv.status, text) from public;
grant execute on function grv.decide(uuid, int, grv.status, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The SLA sweep: escalate undecided grievances past their due time; close decisions the
-- student did not reopen in time. Run by the API every few minutes; returns rows changed.

create or replace function grv.sweep() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances;
  c grv.categories;
  v_action uuid;
  v_to uuid[];
  n int := 0;
begin
  for g in select * from grv.grievances where status in ('open', 'in_progress') and due_at <= now() order by due_at for update skip locked loop
    select * into c from grv.categories where id = g.category_id;
    update grv.grievances
       set escalation_level = escalation_level + 1,
           due_at = now() + make_interval(hours => c.sla_hours),
           assigned_to = case when escalation_level = 0 and c.escalate_to_user_id is not null
                                   and grv.is_handler(institution_id, c.escalate_to_user_id) then c.escalate_to_user_id else assigned_to end
     where id = g.id returning * into g;
    v_action := grv.log(g, 'escalated', 'system', null, null, g.assigned_to,
                        'Not decided within ' || c.sla_hours || ' hours; escalated to level ' || g.escalation_level, false);
    -- Level 1 goes to the assignee (the escalation contact); from level 2 every handler hears of it.
    v_to := case when g.escalation_level >= 2 then (select coalesce(array_agg(h.user_id), '{}') from grv.handlers(g.institution_id) h)
                 else grv.staff_to_tell(g) end;
    perform grv.tell_staff(g, v_to, 'grievance.escalated', 'overdue, escalated to level ' || g.escalation_level,
                           g.subject, v_action);
    perform grv.tell_student(g, 'escalated', 'Your grievance has been escalated for a faster decision', v_action);
    n := n + 1;
  end loop;
  for g in
    select gr.* from grv.grievances gr join grv.categories cat on cat.id = gr.category_id
     where gr.status in ('resolved', 'rejected') and gr.resolved_at + make_interval(days => cat.reopen_days) <= now()
     for update of gr skip locked
  loop
    update grv.grievances set status = 'closed', closed_at = now() where id = g.id;
    perform grv.log(g, 'closed', 'system', g.status, 'closed', null, 'Closed automatically: the time to reopen has passed', false);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function grv.sweep() from public;
grant execute on function grv.sweep() to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

create or replace function portal.grievance_categories(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'slaHours', c.sla_hours,
                                        'allowConfidential', c.allow_confidential) order by c.name)
      from grv.categories c join stu.enrolments e on e.institution_id = c.institution_id
     where e.id = p_enrolment and c.active), '[]'::jsonb);
end $$;

create or replace function portal.raise_grievance(p_enrolment uuid, p_category uuid, p_subject text, p_description text, p_confidential boolean)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  c grv.categories;
  g grv.grievances;
  v_year int;
  v_n int;
  v_action uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  if e.status not in ('admitted', 'active') then
    raise exception 'only a current enrolment can raise a grievance' using errcode = '55000';
  end if;
  select * into c from grv.categories where id = p_category and institution_id = e.institution_id and active;
  if c.id is null then
    raise exception 'category not found' using errcode = '22023';
  end if;
  if p_confidential and not c.allow_confidential then
    raise exception 'this category does not take confidential grievances' using errcode = '22023';
  end if;
  if exists (select 1 from grv.grievances where enrolment_id = p_enrolment and created_at > now() - interval '1 day' having count(*) >= 10) then
    raise exception 'you have raised many grievances today; please wait before raising another' using errcode = '55000';
  end if;
  v_year := extract(year from now() at time zone coalesce((select timezone from org.institutions where id = e.institution_id), 'Asia/Kolkata'));
  insert into grv.counters (institution_id, year, last) values (e.institution_id, v_year, 1)
  on conflict (institution_id, year) do update set last = grv.counters.last + 1
  returning last into v_n;
  insert into grv.grievances (group_id, institution_id, ref, category_id, enrolment_id, raised_by, subject, description, confidential,
                              assigned_to, due_at, updated_by)
  values (e.group_id, e.institution_id, 'GRV-' || v_year || '-' || lpad(v_n::text, 5, '0'), c.id, p_enrolment, app.current_user_id(),
          btrim(p_subject), btrim(p_description), coalesce(p_confidential, false),
          case when c.handler_user_id is not null and grv.is_handler(c.institution_id, c.handler_user_id) then c.handler_user_id end,
          now() + make_interval(hours => c.sla_hours), app.current_user_id())
  returning * into g;
  v_action := grv.log(g, 'submitted', 'student', null, 'open', g.assigned_to, null, false);
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.new', 'new grievance (' || c.name || ')', g.subject, v_action);
  return g.id;
end $$;

create or replace function portal.grievance_for(p_enrolment uuid, p_id uuid) returns grv.grievances
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances;
begin
  perform portal.assert_mine(p_enrolment);
  select * into g from grv.grievances where id = p_id and enrolment_id = p_enrolment for update;
  if g.id is null then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return g;
end $$;
revoke execute on function portal.grievance_for(uuid, uuid) from public;

create or replace function portal.my_grievances(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', g.id, 'ref', g.ref, 'subject', g.subject, 'categoryName', c.name, 'status', g.status,
                                        'confidential', g.confidential, 'createdAt', g.created_at, 'updatedAt', g.updated_at) order by g.created_at desc)
      from grv.grievances g join grv.categories c on c.id = g.category_id
     where g.enrolment_id = p_enrolment), '[]'::jsonb);
end $$;

create or replace function portal.my_grievance(p_enrolment uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances;
begin
  perform portal.assert_mine(p_enrolment);
  select * into g from grv.grievances where id = p_id and enrolment_id = p_enrolment;
  if g.id is null then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return (
    select jsonb_build_object(
      'id', g.id, 'ref', g.ref, 'subject', g.subject, 'description', g.description, 'categoryName', c.name, 'status', g.status,
      'confidential', g.confidential, 'resolution', g.resolution, 'resolvedAt', g.resolved_at, 'closedAt', g.closed_at,
      'satisfaction', g.satisfaction, 'createdAt', g.created_at, 'escalationLevel', g.escalation_level,
      'canReopenUntil', case when g.status in ('resolved', 'rejected') then g.resolved_at + make_interval(days => c.reopen_days) end,
      'actions', coalesce((
        select jsonb_agg(jsonb_build_object('id', a.id, 'at', a.at, 'kind', a.kind,
                                            'by', case a.actor_kind when 'student' then 'You' else a.actor_name end,
                                            'fromStatus', a.from_status, 'toStatus', a.to_status, 'body', a.body) order by a.at)
          from grv.actions a where a.grievance_id = g.id and not a.internal and a.kind <> 'assigned'), '[]'::jsonb))
      from grv.categories c where c.id = g.category_id);
end $$;

create or replace function portal.grievance_reply(p_enrolment uuid, p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := portal.grievance_for(p_enrolment, p_id);
  v_action uuid;
begin
  if g.status not in ('open', 'in_progress') then
    raise exception 'replies are for grievances still being handled; reopen a decision instead' using errcode = '55000';
  end if;
  if length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'write a reply' using errcode = '22023';
  end if;
  v_action := grv.log(g, 'comment', 'student', null, null, null, p_body, false);
  update grv.grievances set updated_at = now() where id = g.id;
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.reply', 'student replied', left(p_body, 200), v_action);
end $$;

-- p_action: 'close' (accept a decision, optional satisfaction 1-5), 'reopen' (needs a reason),
-- or 'withdraw' (an undecided grievance).
create or replace function portal.grievance_respond(p_enrolment uuid, p_id uuid, p_action text, p_body text, p_satisfaction int)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := portal.grievance_for(p_enrolment, p_id);
  c grv.categories;
  v_from grv.status := g.status;
  v_action uuid;
begin
  select * into c from grv.categories where id = g.category_id;
  if p_action = 'close' then
    if g.status not in ('resolved', 'rejected') then
      raise exception 'only a decided grievance can be closed' using errcode = '55000';
    end if;
    update grv.grievances set status = 'closed', closed_at = now(), satisfaction = p_satisfaction, updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'closed', 'student', v_from, 'closed', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.closed', 'closed by the student',
                           case when p_satisfaction is not null then 'Satisfaction ' || p_satisfaction || ' of 5' else '' end, v_action);
  elsif p_action = 'reopen' then
    if g.status not in ('resolved', 'rejected') then
      raise exception 'only a decided grievance can be reopened' using errcode = '55000';
    end if;
    if now() > g.resolved_at + make_interval(days => c.reopen_days) then
      raise exception 'the time to reopen this grievance has passed' using errcode = '55000';
    end if;
    if length(btrim(coalesce(p_body, ''))) < 3 then
      raise exception 'say why you are reopening it' using errcode = '22023';
    end if;
    update grv.grievances
       set status = 'in_progress', resolved_at = null, resolution = null, outcome = null, reopen_count = reopen_count + 1,
           due_at = now() + make_interval(hours => c.sla_hours), updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'reopened', 'student', v_from, 'in_progress', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.reopened', 'reopened by the student', left(p_body, 200), v_action);
  elsif p_action = 'withdraw' then
    if g.status not in ('open', 'in_progress') then
      raise exception 'only a grievance still being handled can be withdrawn' using errcode = '55000';
    end if;
    update grv.grievances set status = 'closed', closed_at = now(), updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'withdrawn', 'student', v_from, 'closed', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.withdrawn', 'withdrawn by the student', g.subject, v_action);
  else
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if p_satisfaction is not null and p_action <> 'close' then
    raise exception 'a rating is given only when closing' using errcode = '22023';
  end if;
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('grv.category.manage', 'grv', 'Configure grievance categories, handlers, escalation and SLA hours', false),
  ('grv.grievance.view', 'grv', 'See grievances and the action-taken report (never who raised a confidential one)', false),
  ('grv.grievance.handle', 'grv', 'Take up, reply to, assign, resolve or reject grievances', false),
  ('grv.identity.view', 'grv', 'Reveal who raised a confidential grievance; each reveal is audit-logged', false);

with grants (role_code, perms) as (values
  ('super_admin', array['grv.category.manage', 'grv.grievance.view', 'grv.grievance.handle', 'grv.identity.view']),
  ('group_admin', array['grv.category.manage', 'grv.grievance.view', 'grv.grievance.handle', 'grv.identity.view']),
  ('institution_admin', array['grv.category.manage', 'grv.grievance.view', 'grv.grievance.handle', 'grv.identity.view']),
  ('principal', array['grv.category.manage', 'grv.grievance.view', 'grv.grievance.handle', 'grv.identity.view']),
  ('vice_principal', array['grv.grievance.view', 'grv.grievance.handle']),
  ('student_support', array['grv.grievance.view', 'grv.grievance.handle']),
  ('iqac_coordinator', array['grv.grievance.view']),
  ('auditor', array['grv.grievance.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
