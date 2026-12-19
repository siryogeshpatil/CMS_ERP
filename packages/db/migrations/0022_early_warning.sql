-- Phase 8 module 1: early warning (SRS DSH-02).
--
-- Each institution sets its own rules for flagging students who may be struggling: attendance
-- below a percentage over recent days, marks below a percentage in recently approved assessments,
-- fees overdue beyond a grace period, or backlogs in the latest published result. Every number
-- is the institution's; none is built in. Rules are checked on demand and once a day.
--
-- A rule that matches an active student raises one open flag (kept up to date while it holds) and
-- tells the student's mentor. Staff record interventions (a meeting, a call to the parent,
-- remedial classes) and close the flag with an outcome; a flag whose condition no longer holds is
-- cleared on the next check. Flags never change a student's record, marks, attendance or fees:
-- there are no automatic penalties.

create schema ews;
grant usage on schema ews to ucmaqs_app;

create type ews.rule_kind as enum ('attendance_below', 'marks_below', 'fees_overdue', 'backlogs');
create type ews.severity as enum ('low', 'medium', 'high');
create type ews.flag_status as enum ('open', 'in_progress', 'closed', 'cleared');
create type ews.intervention_kind as enum ('meeting', 'phone_call', 'parent_contact', 'counselling', 'remedial_class', 'other');

-- ---------------------------------------------------------------------------
-- Rules

create table ews.rules (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(name) between 3 and 120),
  kind ews.rule_kind not null,
  -- attendance_below: {"percent", "days", "minLectures"}; marks_below: {"percent", "days",
  -- "minAssessments"}; fees_overdue: {"graceDays", "minAmount"}; backlogs: {"count"}.
  params jsonb not null,
  severity ews.severity not null,
  active boolean not null default true,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, name),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function ews.num(p jsonb, k text, lo numeric, hi numeric) returns numeric
language plpgsql immutable as $$
begin
  if jsonb_typeof(p -> k) <> 'number' or (p ->> k)::numeric not between lo and hi then
    raise exception '% must be a number from % to %', k, lo, hi using errcode = '22023';
  end if;
  return (p ->> k)::numeric;
end $$;

create or replace function ews.check_rule() returns trigger
language plpgsql as $$
declare
  allowed text[];
begin
  if jsonb_typeof(new.params) <> 'object' then
    raise exception 'the rule needs its settings' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.kind <> old.kind then
    raise exception 'a rule cannot change its kind; add a new rule instead' using errcode = '55000';
  end if;
  case new.kind
    when 'attendance_below' then
      allowed := array['percent', 'days', 'minLectures'];
      perform ews.num(new.params, 'percent', 1, 100), ews.num(new.params, 'days', 1, 366), ews.num(new.params, 'minLectures', 1, 1000);
    when 'marks_below' then
      allowed := array['percent', 'days', 'minAssessments'];
      perform ews.num(new.params, 'percent', 1, 100), ews.num(new.params, 'days', 1, 366), ews.num(new.params, 'minAssessments', 1, 100);
    when 'fees_overdue' then
      allowed := array['graceDays', 'minAmount'];
      perform ews.num(new.params, 'graceDays', 0, 366), ews.num(new.params, 'minAmount', 0, 100000000);
    when 'backlogs' then
      allowed := array['count'];
      perform ews.num(new.params, 'count', 1, 100);
  end case;
  if exists (select 1 from jsonb_object_keys(new.params) k where not k = any (allowed)) then
    raise exception 'this kind of rule takes only: %', array_to_string(allowed, ', ') using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_rule before insert or update on ews.rules for each row execute function ews.check_rule();

-- ---------------------------------------------------------------------------
-- Mentors

create table ews.mentors (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null unique references stu.enrolments (id),
  mentor_user_id uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index mentors_user_idx on ews.mentors (mentor_user_id);

-- The mentor must be staff of the student's institution (a role there other than a student's own).
create or replace function ews.check_mentor() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  select group_id, institution_id into new.group_id, new.institution_id from stu.enrolments where id = new.enrolment_id;
  if new.institution_id is null then
    raise exception 'enrolment not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from iam.user_role_assignments a join iam.users u on u.id = a.user_id
                  where a.user_id = new.mentor_user_id and u.status = 'active' and a.scope_type <> 'self'
                    and (a.revoked_at is null) and (a.valid_to is null or a.valid_to > now())
                    and (a.institution_id = new.institution_id or (a.scope_type = 'group' and a.group_id = new.group_id))) then
    raise exception 'the mentor must be a staff member of this institution' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_mentor before insert or update on ews.mentors for each row execute function ews.check_mentor();

-- ---------------------------------------------------------------------------
-- Flags and interventions

create table ews.flags (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  rule_id uuid not null references ews.rules (id),
  severity ews.severity not null,
  -- What was measured when the flag was raised and at the latest check.
  first_value numeric(14, 2) not null,
  last_value numeric(14, 2) not null,
  detail text not null,
  status ews.flag_status not null default 'open',
  raised_at timestamptz not null default now(),
  checked_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references iam.users (id),
  outcome text check (outcome is null or length(outcome) between 3 and 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check ((status in ('closed', 'cleared')) = (closed_at is not null)),
  check (status <> 'closed' or outcome is not null)
);
-- One live flag per student and rule.
create unique index flags_live on ews.flags (enrolment_id, rule_id) where status in ('open', 'in_progress');
create index flags_scope_idx on ews.flags (institution_id, status);

create table ews.interventions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  flag_id uuid not null references ews.flags (id),
  kind ews.intervention_kind not null,
  happened_on date not null,
  notes text not null check (length(notes) between 3 and 4000),
  follow_up_on date,
  created_at timestamptz not null default now(),
  created_by uuid not null default app.current_user_id() references iam.users (id),
  check (follow_up_on is null or follow_up_on >= happened_on)
);
create index interventions_flag_idx on ews.interventions (flag_id);

create or replace function ews.check_intervention() returns trigger
language plpgsql as $$
declare
  f ews.flags;
begin
  select * into f from ews.flags where id = new.flag_id;
  if f.id is null then
    raise exception 'flag not found' using errcode = 'P0002';
  end if;
  if f.status in ('closed', 'cleared') then
    raise exception 'this flag is %; interventions go on live flags', f.status using errcode = '55000';
  end if;
  if new.happened_on > current_date then
    raise exception 'an intervention cannot be in the future' using errcode = '22023';
  end if;
  new.group_id := f.group_id;
  new.institution_id := f.institution_id;
  -- Recording the first intervention moves the flag on.
  update ews.flags set status = 'in_progress' where id = f.id and status = 'open';
  return new;
end $$;
create trigger check_intervention before insert on ews.interventions for each row execute function ews.check_intervention();

-- Flags close only with an outcome, and never reopen.
create or replace function ews.check_flag() returns trigger
language plpgsql as $$
begin
  if old.status in ('closed', 'cleared') then
    raise exception 'this flag is already %', old.status using errcode = '55000';
  end if;
  if new.enrolment_id <> old.enrolment_id or new.rule_id <> old.rule_id then
    raise exception 'a flag cannot move to another student or rule' using errcode = '55000';
  end if;
  if new.status in ('closed', 'cleared') and old.status not in ('closed', 'cleared') then
    new.closed_at := now();
    new.closed_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_flag before update on ews.flags for each row execute function ews.check_flag();

-- ---------------------------------------------------------------------------
-- Checking the rules

-- What each active rule measures for each active student of the institution, for students who
-- match it. Runs as the owner (the daily check has no user), so callers are checked first.
create or replace function ews.matches(p_inst uuid)
returns table (rule_id uuid, enrolment_id uuid, value numeric, detail text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with live as (
    select e.id, e.batch_id, coalesce((rv.rules -> 'attendance' ->> 'excusedCountsAsPresent')::boolean, false) as excused_counts
      from stu.enrolments e join acad.regulation_versions rv on rv.id = e.regulation_version_id
     where e.institution_id = p_inst and e.status in ('admitted', 'active')
  ),
  r as (select * from ews.rules where institution_id = p_inst and active)
  -- Attendance over lectures held in the last N days.
  select r.id, a.id, a.pct, format('Attendance %s%% over the last %s days (%s lectures)', trim_scale(a.pct), (r.params ->> 'days'), a.held)
    from r cross join lateral (
      select l.id, round(100.0 * (count(*) filter (where sc.kind = 'present') + case when l.excused_counts then count(*) filter (where sc.kind = 'excused') else 0 end)
                         / count(*), 2) as pct, count(*) as held
        from live l join att.marks m on m.enrolment_id = l.id
        join tt.lectures t on t.id = m.lecture_id and t.status <> 'cancelled'
         and t.lecture_date between current_date - (r.params ->> 'days')::int and current_date
        join att.status_codes sc on sc.id = m.status_code_id
       group by l.id, l.excused_counts
    ) a
   where r.kind = 'attendance_below' and a.held >= (r.params ->> 'minLectures')::int and a.pct < (r.params ->> 'percent')::numeric
  union all
  -- Marks in assessments approved in the last N days (absence counts as zero; exempt is left out).
  select r.id, a.id, a.pct, format('Marks %s%% in %s assessments approved in the last %s days', trim_scale(a.pct), a.n, (r.params ->> 'days'))
    from r cross join lateral (
      select l.id, round(100.0 * sum(coalesce(m.marks, 0)) / sum(c.max_marks), 2) as pct, count(*) as n
        from live l join exm.marks m on m.enrolment_id = l.id and m.attendance <> 'exempt'
        join exm.mark_sheets sh on sh.id = m.sheet_id and sh.status = 'approved' and sh.approved_at >= now() - make_interval(days => (r.params ->> 'days')::int)
        join exm.scheme_components c on c.id = sh.component_id
       group by l.id
    ) a
   where r.kind = 'marks_below' and a.n >= (r.params ->> 'minAssessments')::int and a.pct < (r.params ->> 'percent')::numeric
  union all
  -- Fees still owed more than the grace period after the due date.
  select r.id, a.id, a.owed, format('₹%s overdue on %s invoice(s), oldest due %s', trim_scale(a.owed), a.n, to_char(a.oldest, 'DD Mon YYYY'))
    from r cross join lateral (
      select l.id, sum(i.total - i.concession - i.paid + i.refunded) as owed, count(*) as n, min(i.due_date) as oldest
        from live l join fin.invoices i on i.enrolment_id = l.id and i.status <> 'cancelled'
       where i.due_date < current_date - (r.params ->> 'graceDays')::int and i.total - i.concession - i.paid + i.refunded > 0
       group by l.id
    ) a
   where r.kind = 'fees_overdue' and a.owed > 0 and a.owed >= (r.params ->> 'minAmount')::numeric
  union all
  -- Backlogs in the student's latest published result.
  select r.id, a.id, a.backlogs, format('%s backlog(s) in the latest published result', a.backlogs)
    from r cross join lateral (
      select distinct on (l.id) l.id, x.backlogs
        from live l join exm.results x on x.enrolment_id = l.id
        join exm.result_runs run on run.id = x.run_id and run.status = 'published'
       order by l.id, run.published_at desc
    ) a
   where r.kind = 'backlogs' and a.backlogs >= (r.params ->> 'count')::int
$$;
revoke execute on function ews.matches(uuid) from public;

-- Raises, refreshes and clears flags for one institution; tells mentors of new flags. Returns the
-- number of new flags. Callable by staff who can see the institution, and by the daily check.
create or replace function ews.evaluate(p_inst uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_group uuid;
  v_new int;
  n record;
begin
  select group_id into v_group from org.institutions where id = p_inst;
  if v_group is null or (app.current_user_id() is not null and not app.can_see(v_group, p_inst)) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  create temp table if not exists ews_found (rule_id uuid, enrolment_id uuid, value numeric, detail text) on commit drop;
  truncate ews_found;
  insert into ews_found select * from ews.matches(p_inst);

  -- Still matching: refresh what was measured.
  update ews.flags f set last_value = x.value, detail = x.detail, checked_at = now()
    from ews_found x
   where f.institution_id = p_inst and f.status in ('open', 'in_progress') and f.rule_id = x.rule_id and f.enrolment_id = x.enrolment_id;
  -- No longer matching (or the rule was switched off): cleared, with the reason.
  update ews.flags f set status = 'cleared', checked_at = now(),
         outcome = case when r.active then 'Cleared: the condition no longer holds at the latest check' else 'Cleared: the rule was switched off' end
    from ews.rules r
   where r.id = f.rule_id and f.institution_id = p_inst and f.status in ('open', 'in_progress')
     and not exists (select 1 from ews_found x where x.rule_id = f.rule_id and x.enrolment_id = f.enrolment_id);
  -- New matches: raise and tell the mentor.
  with made as (
    insert into ews.flags (group_id, institution_id, enrolment_id, rule_id, severity, first_value, last_value, detail, created_by)
    select v_group, p_inst, x.enrolment_id, x.rule_id, r.severity, x.value, x.value, x.detail, app.current_user_id()
      from ews_found x join ews.rules r on r.id = x.rule_id
     where not exists (select 1 from ews.flags f where f.rule_id = x.rule_id and f.enrolment_id = x.enrolment_id and f.status in ('open', 'in_progress'))
    returning id
  )
  select count(*)::int into v_new from made;
  for n in
    select f.id, f.detail, r.name as rule_name, m.mentor_user_id, concat_ws(' ', s.first_name, s.last_name) as student, e.enrolment_no
      from ews.flags f join ews.rules r on r.id = f.rule_id
      join ews.mentors m on m.enrolment_id = f.enrolment_id
      join stu.enrolments e on e.id = f.enrolment_id join stu.students s on s.id = e.student_id
     where f.institution_id = p_inst and f.status = 'open' and f.raised_at = now()
  loop
    perform ntf.send(array[n.mentor_user_id], v_group, p_inst, 'ews.flag', format('Early warning: %s (%s)', n.student, n.enrolment_no),
                     format('%s. %s.', n.rule_name, n.detail), '/early-warning/' || n.id, n.id);
  end loop;
  update ews.rules set last_run_at = now() where institution_id = p_inst and active;
  return v_new;
end $$;
revoke execute on function ews.evaluate(uuid) from public;
grant execute on function ews.evaluate(uuid) to ucmaqs_app;

-- The daily check: every institution with active rules not checked in the last 20 hours.
create or replace function ews.sweep() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i uuid;
  total int := 0;
begin
  for i in select distinct institution_id from ews.rules where active and (last_run_at is null or last_run_at < now() - interval '20 hours') loop
    total := total + ews.evaluate(i);
  end loop;
  return total;
end $$;
revoke execute on function ews.sweep() from public;
grant execute on function ews.sweep() to ucmaqs_app;

-- Staff who can be mentors in an institution, for the mentor picker.
create or replace function ews.staff(p_inst uuid) returns table (user_id uuid, display_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select distinct u.id, u.display_name
    from iam.user_role_assignments a join iam.users u on u.id = a.user_id
    join org.institutions i on i.id = p_inst
   where app.can_see(i.group_id, i.id) and u.status = 'active' and a.scope_type <> 'self' and a.revoked_at is null
     and (a.valid_to is null or a.valid_to > now())
     and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = i.group_id))
   order by u.display_name
$$;
revoke execute on function ews.staff(uuid) from public;
grant execute on function ews.staff(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Touch, audit, row-level security, grants

do $$
declare t text;
begin
  foreach t in array array['rules', 'mentors', 'flags'] loop
    execute format('create trigger touch before update on ews.%I for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['rules', 'mentors', 'flags', 'interventions'] loop
    execute format('create trigger audit after insert or update or delete on ews.%I for each row execute function ops.audit_row()', t);
    execute format('alter table ews.%I enable row level security', t);
    execute format($p$create policy rw on ews.%I for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

grant select, insert, update on ews.rules, ews.mentors to ucmaqs_app;
grant delete on ews.mentors to ucmaqs_app;
grant select, update on ews.flags to ucmaqs_app;
grant select, insert on ews.interventions to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('ews.rule.manage', 'ews', 'Set early-warning rules and run the check', false),
  ('ews.mentor.manage', 'ews', 'Assign mentors to students', false),
  ('ews.flag.view', 'ews', 'See early-warning flags and interventions in scope', false),
  ('ews.flag.manage', 'ews', 'Record interventions on and close early-warning flags in scope', false),
  ('ews.flag.own', 'ews', 'See and act on early-warning flags of the students you mentor', false);

with grants (role_code, perms) as (values
  ('super_admin', array['ews.rule.manage', 'ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('group_admin', array['ews.rule.manage', 'ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('institution_admin', array['ews.rule.manage', 'ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('principal', array['ews.rule.manage', 'ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('vice_principal', array['ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('student_support', array['ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('hod', array['ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage', 'ews.flag.own']),
  ('faculty', array['ews.flag.own']),
  ('iqac_coordinator', array['ews.flag.view']),
  ('group_management', array['ews.flag.view']),
  ('auditor', array['ews.flag.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
