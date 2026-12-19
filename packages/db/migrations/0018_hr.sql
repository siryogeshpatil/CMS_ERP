-- Module 16: human resources for staff (SRS HRM-01): staff profiles, qualifications, research,
-- faculty development programmes (FDPs), leave, workload and appraisal.
--
-- A staff profile links a user account to an institution with an employee code, department,
-- designation and terms of employment. Staff keep their own qualifications, research and FDPs;
-- HR verifies them, and any later change to a verified entry clears the verification.
--
-- Leave types and their yearly quotas are configuration. Leave days are working days: the
-- institution's weekly off days and holidays in the academic calendar are not counted.
-- Requests, decisions and cancellations go through the functions below, which keep the
-- balance and tell the staff member. Appraisal cycles carry their own criteria and maximum
-- scores; staff appraise themselves, a reviewer scores them, and the staff member
-- acknowledges the review. Workload is read from the timetable and lectures taken.

create schema hrm;
grant usage on schema hrm to ucmaqs_app;

create type hrm.staff_category as enum ('teaching', 'non_teaching');
create type hrm.employment_type as enum ('permanent', 'probation', 'contract', 'visiting', 'adhoc');
create type hrm.staff_status as enum ('active', 'relieved');
create type hrm.qual_level as enum ('doctorate', 'mphil', 'postgraduate', 'graduate', 'diploma', 'eligibility_test', 'other');
create type hrm.research_kind as enum ('journal_article', 'conference_paper', 'book', 'book_chapter', 'patent', 'funded_project', 'phd_guided');
create type hrm.development_kind as enum ('fdp', 'refresher', 'orientation', 'workshop', 'seminar', 'conference', 'short_term_course', 'mooc', 'other');
create type hrm.leave_status as enum ('pending', 'approved', 'rejected', 'withdrawn', 'cancelled');
create type hrm.cycle_status as enum ('draft', 'open', 'closed');
create type hrm.appraisal_status as enum ('draft', 'submitted', 'reviewed', 'acknowledged');

-- ---------------------------------------------------------------------------
-- Settings

create table hrm.settings (
  institution_id uuid primary key,
  group_id uuid not null,
  -- The month a leave year starts (1 = January).
  leave_year_start_month int not null default 1 check (leave_year_start_month between 1 and 12),
  -- ISO weekdays not counted as leave days (7 = Sunday).
  weekly_off int[] not null default '{7}' check (weekly_off <@ array[1, 2, 3, 4, 5, 6, 7] and cardinality(weekly_off) <= 3),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on hrm.settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.settings for each row execute function ops.audit_row();
alter table hrm.settings enable row level security;
create policy rw on hrm.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on hrm.settings to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Staff profiles

create table hrm.staff (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  user_id uuid not null references iam.users (id),
  employee_code citext not null check (employee_code ~ '^[A-Za-z0-9/_-]{1,32}$'),
  department_id uuid references org.departments (id),
  category hrm.staff_category not null,
  employment hrm.employment_type not null,
  designation text not null check (length(designation) between 2 and 100),
  joined_on date not null,
  -- University or regulator approval of the appointment, where one applies.
  approval_ref text check (approval_ref is null or length(approval_ref) between 2 and 100),
  expected_weekly_hours numeric(4, 1) check (expected_weekly_hours between 0 and 60),
  prior_experience_months int not null default 0 check (prior_experience_months between 0 and 600),
  -- Kept by the staff member.
  specialisation text check (specialisation is null or length(specialisation) <= 200),
  bio text not null default '' check (length(bio) <= 2000),
  orcid text check (orcid is null or orcid ~ '^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$'),
  scholar_url text check (scholar_url is null or (scholar_url ~ '^https://\S+$' and length(scholar_url) <= 500)),
  status hrm.staff_status not null default 'active',
  relieved_on date,
  relieve_reason text check (relieve_reason is null or length(relieve_reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, user_id),
  unique (institution_id, employee_code),
  check ((status = 'relieved') = (relieved_on is not null and relieve_reason is not null)),
  check (relieved_on is null or relieved_on >= joined_on),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index staff_department_idx on hrm.staff (department_id);
create index staff_user_idx on hrm.staff (user_id);

create or replace function hrm.check_staff() returns trigger
language plpgsql as $$
begin
  if new.department_id is not null and not exists (select 1 from org.departments where id = new.department_id and institution_id = new.institution_id) then
    raise exception 'the department belongs to another institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and new.user_id <> old.user_id then
    raise exception 'a staff profile stays with its user account' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_staff before insert or update on hrm.staff for each row execute function hrm.check_staff();
create trigger touch before update on hrm.staff for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.staff for each row execute function ops.audit_row();
alter table hrm.staff enable row level security;
create policy rw on hrm.staff for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on hrm.staff to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Qualifications, research and development programmes (kept by staff, verified by HR)

-- Records take their institution from the staff profile, and a change to a verified record
-- clears its verification.
create or replace function hrm.check_record() returns trigger
language plpgsql as $$
declare
  meta text[] := array['verified_at', 'verified_by', 'updated_at', 'updated_by', 'version'];
begin
  select group_id, institution_id into new.group_id, new.institution_id from hrm.staff where id = new.staff_id;
  if tg_op = 'UPDATE' then
    if new.staff_id <> old.staff_id then
      raise exception 'a record stays with its staff member' using errcode = '55000';
    end if;
    if old.verified_at is not null and new.verified_at is not distinct from old.verified_at
       and (to_jsonb(new) - meta) <> (to_jsonb(old) - meta) then
      new.verified_at := null;
      new.verified_by := null;
    end if;
  end if;
  if new.verified_at is null then
    new.verified_by := null;
  end if;
  return new;
end $$;

create table hrm.qualifications (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id) on delete cascade,
  level hrm.qual_level not null,
  degree text not null check (length(degree) between 2 and 120),
  subject text check (subject is null or length(subject) <= 120),
  awarded_by text not null check (length(awarded_by) between 2 and 200),
  year int not null check (year between 1950 and 2100),
  grade text check (grade is null or length(grade) <= 40),
  verified_at timestamptz,
  verified_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1
);
create index qualifications_staff_idx on hrm.qualifications (staff_id);

create table hrm.research (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id) on delete cascade,
  kind hrm.research_kind not null,
  title text not null check (length(title) between 2 and 500),
  -- Journal, conference, publisher, patent office, funding agency or university.
  venue text check (venue is null or length(venue) <= 300),
  year int not null check (year between 1950 and 2100),
  -- DOI, ISBN, ISSN or patent number.
  identifier text check (identifier is null or length(identifier) <= 120),
  indexing text[] not null default '{}' check (indexing <@ array['scopus', 'web_of_science', 'ugc_care', 'peer_reviewed']),
  -- Sanctioned amount, for funded projects.
  amount numeric(14, 2) check (amount >= 0),
  -- Author position, principal or co-investigator, or guide.
  role text check (role is null or length(role) <= 80),
  url text check (url is null or (url ~ '^https://\S+$' and length(url) <= 500)),
  verified_at timestamptz,
  verified_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (amount is null or kind = 'funded_project')
);
create index research_staff_idx on hrm.research (staff_id);

create table hrm.development (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id) on delete cascade,
  kind hrm.development_kind not null,
  title text not null check (length(title) between 2 and 300),
  organiser text not null check (length(organiser) between 2 and 200),
  mode text not null check (mode in ('online', 'offline', 'hybrid')),
  role text not null default 'participant' check (role in ('participant', 'resource_person', 'organiser')),
  start_date date not null,
  end_date date not null,
  days int generated always as (end_date - start_date + 1) stored,
  verified_at timestamptz,
  verified_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_date >= start_date and end_date <= start_date + 400)
);
create index development_staff_idx on hrm.development (staff_id);

do $$
declare
  t text;
begin
  foreach t in array array['hrm.qualifications', 'hrm.research', 'hrm.development'] loop
    execute format('create trigger check_record before insert or update on %s for each row execute function hrm.check_record()', t);
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format('create policy rw on %s for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))', t);
    execute format('grant select, insert, update, delete on %s to ucmaqs_app', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Leave

create table hrm.leave_types (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,16}$'),
  name text not null check (length(name) between 2 and 80),
  -- Days a leave year; null = no balance is kept (for example duty leave or leave without pay).
  annual_quota numeric(5, 1) check (annual_quota between 0 and 365),
  half_day_allowed boolean not null default true,
  max_days_at_once numeric(5, 1) check (max_days_at_once between 0.5 and 365),
  min_notice_days int not null default 0 check (min_notice_days between 0 and 90),
  -- Null = every staff member.
  for_category hrm.staff_category,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on hrm.leave_types for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.leave_types for each row execute function ops.audit_row();
alter table hrm.leave_types enable row level security;
create policy rw on hrm.leave_types for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on hrm.leave_types to ucmaqs_app;

-- Credits and debits to a balance: opening balances, leave carried forward, corrections.
-- Append-only; a mistake is corrected by another adjustment.
create table hrm.leave_adjustments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  leave_type_id uuid not null references hrm.leave_types (id),
  leave_year int not null check (leave_year between 2000 and 2100),
  days numeric(5, 1) not null check (days between -365 and 365 and days <> 0),
  reason text not null check (length(reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid references iam.users (id)
);
create index leave_adjustments_idx on hrm.leave_adjustments (staff_id, leave_type_id, leave_year);
create or replace function hrm.check_adjustment() returns trigger
language plpgsql as $$
declare
  s hrm.staff;
begin
  select * into s from hrm.staff where id = new.staff_id;
  if not exists (select 1 from hrm.leave_types where id = new.leave_type_id and institution_id = s.institution_id) then
    raise exception 'the leave type belongs to another institution' using errcode = '55000';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  new.created_by := app.current_user_id();
  return new;
end $$;
create trigger check_adjustment before insert on hrm.leave_adjustments for each row execute function hrm.check_adjustment();
create or replace function hrm.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% cannot be changed or deleted', tg_table_name using errcode = '42501';
end $$;
create trigger append_only before update or delete on hrm.leave_adjustments for each row execute function hrm.forbid_change();
create trigger audit after insert on hrm.leave_adjustments for each row execute function ops.audit_row();
alter table hrm.leave_adjustments enable row level security;
create policy rw on hrm.leave_adjustments for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert on hrm.leave_adjustments to ucmaqs_app;

create table hrm.leave_requests (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  leave_type_id uuid not null references hrm.leave_types (id),
  leave_year int not null,
  from_date date not null,
  to_date date not null,
  half text check (half in ('first_half', 'second_half')),
  days numeric(5, 1) not null check (days > 0),
  reason text not null check (length(reason) between 2 and 500),
  status hrm.leave_status not null default 'pending',
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  cancelled_by uuid references iam.users (id),
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (to_date >= from_date and to_date <= from_date + 366),
  check (half is null or from_date = to_date),
  exclude using gist (staff_id with =, daterange(from_date, to_date, '[]') with &&) where (status in ('pending', 'approved'))
);
create index leave_requests_status_idx on hrm.leave_requests (institution_id, status);
create trigger touch before update on hrm.leave_requests for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.leave_requests for each row execute function ops.audit_row();
alter table hrm.leave_requests enable row level security;
create policy read on hrm.leave_requests for select using (app.can_see(group_id, institution_id));
grant select on hrm.leave_requests to ucmaqs_app;

create or replace function hrm.today(p_inst uuid) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (now() at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'))::date
$$;

-- The leave year a date falls in, named by the calendar year it starts in.
create or replace function hrm.leave_year(p_inst uuid, p_date date) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when extract(month from p_date)::int >= m then extract(year from p_date)::int else extract(year from p_date)::int - 1 end
    from (select coalesce((select leave_year_start_month from hrm.settings where institution_id = p_inst), 1) as m) s
$$;

-- Leave days between two dates: weekly off days and institution-wide holidays do not count.
create or replace function hrm.leave_days(p_inst uuid, p_from date, p_to date, p_half text) returns numeric
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (count(*) * case when p_half is null then 1 else 0.5 end)::numeric
    from generate_series(p_from, p_to, interval '1 day') g(d)
   where extract(isodow from g.d)::int <> all (coalesce((select weekly_off from hrm.settings where institution_id = p_inst), '{7}'))
     and not exists (select 1 from acad.calendar_events ev
                      where ev.institution_id = p_inst and ev.programme_version_id is null and ev.status = 'active'
                        and ev.event_type = 'holiday' and g.d::date between ev.start_date and ev.end_date)
$$;

-- A staff member's balance of one leave type in one leave year. Pending requests are held.
create or replace function hrm.balance(p_staff uuid, p_type uuid, p_year int)
returns table (quota numeric, adjusted numeric, taken numeric, pending numeric, available numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select t.annual_quota, a.adjusted, r.taken, r.pending,
         case when t.annual_quota is null then null else t.annual_quota + a.adjusted - r.taken - r.pending end
    from hrm.leave_types t,
         lateral (select coalesce(sum(days), 0) as adjusted from hrm.leave_adjustments where staff_id = p_staff and leave_type_id = t.id and leave_year = p_year) a,
         lateral (select coalesce(sum(days) filter (where status = 'approved'), 0) as taken, coalesce(sum(days) filter (where status = 'pending'), 0) as pending
                    from hrm.leave_requests where staff_id = p_staff and leave_type_id = t.id and leave_year = p_year) r
   where t.id = p_type
$$;
revoke execute on function hrm.balance(uuid, uuid, int) from public;
grant execute on function hrm.balance(uuid, uuid, int) to ucmaqs_app;

create or replace function hrm.tell(p_user uuid, p_group uuid, p_inst uuid, p_kind text, p_title text, p_body text, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[p_user], p_group, p_inst, p_kind, p_title, p_body, '/my-hr', p_source)
$$;
revoke execute on function hrm.tell(uuid, uuid, uuid, text, text, text, uuid) from public;

-- Apply for leave: by the staff member (p_self), or entered by HR for them.
create or replace function hrm.request_leave(p_staff uuid, p_type uuid, p_from date, p_to date, p_half text, p_reason text, p_self boolean)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff;
  t hrm.leave_types;
  v_days numeric;
  v_year int;
  v_avail numeric;
  v_today date;
  v_id uuid;
begin
  select * into s from hrm.staff where id = p_staff;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) or (p_self and s.user_id is distinct from app.current_user_id()) then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtext('hrm.leave:' || p_staff::text));
  if s.status <> 'active' then
    raise exception 'this staff member has been relieved' using errcode = '55000';
  end if;
  select * into t from hrm.leave_types where id = p_type and institution_id = s.institution_id;
  if t.id is null or not t.active then
    raise exception 'leave type not found' using errcode = 'P0002';
  end if;
  if t.for_category is not null and t.for_category <> s.category then
    raise exception '% is not available to % staff', t.name, replace(s.category::text, '_', '-') using errcode = '55000';
  end if;
  if p_to < p_from then
    raise exception 'the leave ends before it starts' using errcode = '22023';
  end if;
  if p_half is not null and (not t.half_day_allowed or p_from <> p_to) then
    raise exception 'a half day is one date, and only for leave types that allow it' using errcode = '22023';
  end if;
  v_year := hrm.leave_year(s.institution_id, p_from);
  if hrm.leave_year(s.institution_id, p_to) <> v_year then
    raise exception 'apply separately for each leave year' using errcode = '22023';
  end if;
  v_today := hrm.today(s.institution_id);
  if p_from < s.joined_on then
    raise exception 'the leave starts before the joining date' using errcode = '22023';
  end if;
  if p_self and p_from < v_today - 30 then
    raise exception 'leave more than 30 days back has to be entered by HR' using errcode = '55000';
  end if;
  if p_self and t.min_notice_days > 0 and p_from < v_today + t.min_notice_days then
    raise exception '% needs % days'' notice', t.name, t.min_notice_days using errcode = '55000';
  end if;
  v_days := hrm.leave_days(s.institution_id, p_from, p_to, p_half);
  if v_days = 0 then
    raise exception 'there are no working days in these dates' using errcode = '22023';
  end if;
  if t.max_days_at_once is not null and v_days > t.max_days_at_once then
    raise exception 'at most % days of % at a time', trim_scale(t.max_days_at_once), t.name using errcode = '55000';
  end if;
  if t.annual_quota is not null then
    select available into v_avail from hrm.balance(p_staff, p_type, v_year);
    if v_days > v_avail then
      raise exception 'only % days of % are left this leave year (asked for %)', trim_scale(greatest(v_avail, 0)), t.name, trim_scale(v_days) using errcode = '55000';
    end if;
  end if;
  insert into hrm.leave_requests (group_id, institution_id, staff_id, leave_type_id, leave_year, from_date, to_date, half, days, reason, created_by, updated_by)
  values (s.group_id, s.institution_id, s.id, t.id, v_year, p_from, p_to, p_half, v_days, p_reason, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
exception when exclusion_violation then
  raise exception 'this overlaps leave already applied for' using errcode = '55000';
end $$;
revoke execute on function hrm.request_leave(uuid, uuid, date, date, text, text, boolean) from public;
grant execute on function hrm.request_leave(uuid, uuid, date, date, text, text, boolean) to ucmaqs_app;

-- Approve or reject a pending request. Nobody decides their own leave.
create or replace function hrm.decide_leave(p_id uuid, p_version int, p_approve boolean, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r hrm.leave_requests;
  s hrm.staff;
  t hrm.leave_types;
  v_avail numeric;
begin
  select * into r from hrm.leave_requests where id = p_id for update;
  if r.id is null or not app.can_see(r.group_id, r.institution_id) then
    raise exception 'leave request not found' using errcode = 'P0002';
  end if;
  if r.version <> p_version then
    return false;
  end if;
  select * into s from hrm.staff where id = r.staff_id;
  select * into t from hrm.leave_types where id = r.leave_type_id;
  if s.user_id = app.current_user_id() then
    raise exception 'you cannot decide your own leave' using errcode = '42501';
  end if;
  if r.status <> 'pending' then
    raise exception 'this request has already been %', r.status using errcode = '55000';
  end if;
  if not p_approve and length(coalesce(trim(p_note), '')) < 5 then
    raise exception 'give a reason of at least 5 characters for rejecting' using errcode = '22023';
  end if;
  if p_approve and t.annual_quota is not null then
    -- The balance already holds this request as pending.
    select available into v_avail from hrm.balance(r.staff_id, r.leave_type_id, r.leave_year);
    if v_avail < 0 then
      raise exception 'approving this would overdraw % by % days', t.name, trim_scale(-v_avail) using errcode = '55000';
    end if;
  end if;
  update hrm.leave_requests
     set status = case when p_approve then 'approved'::hrm.leave_status else 'rejected'::hrm.leave_status end,
         decided_by = app.current_user_id(), decided_at = now(), decision_note = nullif(trim(p_note), ''), updated_by = app.current_user_id()
   where id = p_id;
  perform hrm.tell(s.user_id, r.group_id, r.institution_id, 'hr.leave',
                   t.name || case when p_approve then ' approved' else ' not approved' end,
                   to_char(r.from_date, 'DD Mon YYYY') || case when r.to_date <> r.from_date then ' to ' || to_char(r.to_date, 'DD Mon YYYY') else '' end
                     || ' (' || trim_scale(r.days) || case when r.days = 1 then ' day)' else ' days)' end
                     || coalesce('. ' || nullif(trim(p_note), ''), ''),
                   r.id);
  return true;
end $$;
revoke execute on function hrm.decide_leave(uuid, int, boolean, text) from public;
grant execute on function hrm.decide_leave(uuid, int, boolean, text) to ucmaqs_app;

-- The staff member withdraws a pending request, or cancels approved leave that has not started.
create or replace function hrm.withdraw_leave(p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r hrm.leave_requests;
begin
  select lr.* into r from hrm.leave_requests lr join hrm.staff s on s.id = lr.staff_id
   where lr.id = p_id and s.user_id = app.current_user_id() for update of lr;
  if r.id is null then
    raise exception 'leave request not found' using errcode = 'P0002';
  end if;
  if r.status = 'pending' then
    update hrm.leave_requests set status = 'withdrawn', cancelled_by = app.current_user_id(), cancelled_at = now(), updated_by = app.current_user_id() where id = p_id;
  elsif r.status = 'approved' and r.from_date > hrm.today(r.institution_id) then
    update hrm.leave_requests set status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now(),
           cancel_reason = 'Cancelled by the staff member', updated_by = app.current_user_id() where id = p_id;
  else
    raise exception 'only pending requests, or approved leave that has not started, can be withdrawn' using errcode = '55000';
  end if;
end $$;
revoke execute on function hrm.withdraw_leave(uuid) from public;
grant execute on function hrm.withdraw_leave(uuid) to ucmaqs_app;

-- HR or the approver cancels approved leave (for example when the staff member came to work).
create or replace function hrm.cancel_leave(p_id uuid, p_version int, p_reason text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r hrm.leave_requests;
  s hrm.staff;
begin
  select * into r from hrm.leave_requests where id = p_id for update;
  if r.id is null or not app.can_see(r.group_id, r.institution_id) then
    raise exception 'leave request not found' using errcode = 'P0002';
  end if;
  if r.version <> p_version then
    return false;
  end if;
  if r.status <> 'approved' then
    raise exception 'only approved leave can be cancelled' using errcode = '55000';
  end if;
  if length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'give a reason of at least 5 characters' using errcode = '22023';
  end if;
  select * into s from hrm.staff where id = r.staff_id;
  update hrm.leave_requests set status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now(), cancel_reason = trim(p_reason),
         updated_by = app.current_user_id() where id = p_id;
  perform hrm.tell(s.user_id, r.group_id, r.institution_id, 'hr.leave_cancelled', 'Leave cancelled',
                   to_char(r.from_date, 'DD Mon YYYY') || ': ' || trim(p_reason), r.id);
  return true;
end $$;
revoke execute on function hrm.cancel_leave(uuid, int, text) from public;
grant execute on function hrm.cancel_leave(uuid, int, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Appraisal

create table hrm.appraisal_cycles (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title text not null check (length(title) between 2 and 120),
  period_from date not null,
  period_to date not null,
  -- [{"key": "teaching", "label": "Teaching and learning", "max": 40}, ...]
  criteria jsonb not null,
  for_category hrm.staff_category,
  self_due date,
  status hrm.cycle_status not null default 'draft',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (period_to > period_from),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function hrm.check_cycle() returns trigger
language plpgsql as $$
declare
  c jsonb;
  keys text[] := '{}';
begin
  if jsonb_typeof(new.criteria) <> 'array' or jsonb_array_length(new.criteria) not between 1 and 20 then
    raise exception 'an appraisal needs 1 to 20 criteria' using errcode = '22023';
  end if;
  for c in select * from jsonb_array_elements(new.criteria) loop
    if jsonb_typeof(c) <> 'object' or (c - array['key', 'label', 'max']) <> '{}'::jsonb
       or coalesce(c ->> 'key', '') !~ '^[a-z0-9_]{1,40}$'
       or length(coalesce(c ->> 'label', '')) not between 2 and 200
       or jsonb_typeof(c -> 'max') <> 'number' or (c ->> 'max')::numeric not between 1 and 1000 or (c ->> 'max')::numeric <> trunc((c ->> 'max')::numeric) then
      raise exception 'each criterion needs a key, a label and a whole-number maximum from 1 to 1000' using errcode = '22023';
    end if;
    if (c ->> 'key') = any (keys) then
      raise exception 'criterion % appears twice', c ->> 'key' using errcode = '22023';
    end if;
    keys := array_append(keys, c ->> 'key');
  end loop;
  if tg_op = 'INSERT' and new.status <> 'draft' then
    raise exception 'a new cycle starts as a draft' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' and (new.criteria, new.period_from, new.period_to, new.for_category)
         is distinct from (old.criteria, old.period_from, old.period_to, old.for_category) then
      raise exception 'the criteria, period and staff of an opened cycle are fixed' using errcode = '55000';
    end if;
    if new.status <> old.status and not ((old.status = 'draft' and new.status = 'open') or (old.status = 'open' and new.status = 'closed')
                                         or (old.status = 'closed' and new.status = 'open')) then
      raise exception 'a cycle cannot go from % to %', old.status, new.status using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_cycle before insert or update on hrm.appraisal_cycles for each row execute function hrm.check_cycle();
create or replace function hrm.forbid_delete_cycle() returns trigger
language plpgsql as $$
begin
  if old.status <> 'draft' then
    raise exception 'only a draft cycle can be deleted' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger forbid_delete before delete on hrm.appraisal_cycles for each row execute function hrm.forbid_delete_cycle();
create trigger touch before update on hrm.appraisal_cycles for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.appraisal_cycles for each row execute function ops.audit_row();
alter table hrm.appraisal_cycles enable row level security;
create policy rw on hrm.appraisal_cycles for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on hrm.appraisal_cycles to ucmaqs_app;

create table hrm.appraisals (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  cycle_id uuid not null references hrm.appraisal_cycles (id),
  staff_id uuid not null references hrm.staff (id),
  status hrm.appraisal_status not null default 'draft',
  self_scores jsonb not null default '{}',
  self_note text not null default '' check (length(self_note) <= 5000),
  submitted_at timestamptz,
  review_scores jsonb,
  review_note text check (review_note is null or length(review_note) <= 5000),
  reviewed_by uuid references iam.users (id),
  reviewed_at timestamptz,
  staff_comment text check (staff_comment is null or length(staff_comment) <= 2000),
  acknowledged_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (cycle_id, staff_id)
);
create trigger touch before update on hrm.appraisals for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.appraisals for each row execute function ops.audit_row();
alter table hrm.appraisals enable row level security;
create policy read on hrm.appraisals for select using (app.can_see(group_id, institution_id));
grant select on hrm.appraisals to ucmaqs_app;

-- Scores must name the cycle's criteria and stay within each maximum; all of them when complete.
create or replace function hrm.check_scores(p_criteria jsonb, p_scores jsonb, p_complete boolean) returns void
language plpgsql immutable set search_path = pg_catalog, pg_temp as $$
declare
  k text;
  v jsonb;
  m numeric;
begin
  if jsonb_typeof(p_scores) <> 'object' then
    raise exception 'scores must be an object' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(p_scores) loop
    select (c ->> 'max')::numeric into m from jsonb_array_elements(p_criteria) c where c ->> 'key' = k;
    if m is null then
      raise exception 'no criterion %', k using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'number' or v::text::numeric < 0 or v::text::numeric > m or v::text::numeric * 2 <> trunc(v::text::numeric * 2) then
      raise exception 'the score for % must be from 0 to %, in steps of 0.5', k, m using errcode = '22023';
    end if;
  end loop;
  if p_complete and exists (select 1 from jsonb_array_elements(p_criteria) c where not p_scores ? (c ->> 'key')) then
    raise exception 'score every criterion before submitting' using errcode = '22023';
  end if;
end $$;

-- The staff member saves or submits their self-appraisal while the cycle is open.
create or replace function hrm.save_appraisal(p_cycle uuid, p_staff uuid, p_scores jsonb, p_note text, p_submit boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c hrm.appraisal_cycles;
  s hrm.staff;
  a hrm.appraisals;
begin
  select * into s from hrm.staff where id = p_staff and user_id = app.current_user_id();
  select * into c from hrm.appraisal_cycles where id = p_cycle and institution_id = s.institution_id;
  if s.id is null or c.id is null or c.status = 'draft' then
    raise exception 'appraisal not found' using errcode = 'P0002';
  end if;
  if c.status <> 'open' then
    raise exception 'this appraisal cycle is closed' using errcode = '55000';
  end if;
  if c.for_category is not null and c.for_category <> s.category then
    raise exception 'this appraisal cycle is for % staff', replace(c.for_category::text, '_', '-') using errcode = '55000';
  end if;
  perform hrm.check_scores(c.criteria, p_scores, p_submit);
  select * into a from hrm.appraisals where cycle_id = c.id and staff_id = s.id for update;
  if a.id is not null and a.status <> 'draft' then
    raise exception 'your self-appraisal has already been submitted' using errcode = '55000';
  end if;
  insert into hrm.appraisals (group_id, institution_id, cycle_id, staff_id, status, self_scores, self_note, submitted_at, updated_by)
  values (s.group_id, s.institution_id, c.id, s.id, case when p_submit then 'submitted'::hrm.appraisal_status else 'draft' end, p_scores,
          coalesce(p_note, ''), case when p_submit then now() end, app.current_user_id())
  on conflict (cycle_id, staff_id) do update
     set status = excluded.status, self_scores = excluded.self_scores, self_note = excluded.self_note, submitted_at = excluded.submitted_at,
         updated_by = excluded.updated_by
  returning id into a.id;
  return a.id;
end $$;
revoke execute on function hrm.save_appraisal(uuid, uuid, jsonb, text, boolean) from public;
grant execute on function hrm.save_appraisal(uuid, uuid, jsonb, text, boolean) to ucmaqs_app;

-- A reviewer scores a submitted appraisal (and may revise it until it is acknowledged).
create or replace function hrm.review_appraisal(p_id uuid, p_version int, p_scores jsonb, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a hrm.appraisals;
  c hrm.appraisal_cycles;
  s hrm.staff;
begin
  select * into a from hrm.appraisals where id = p_id for update;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) or a.status = 'draft' then
    raise exception 'appraisal not found' using errcode = 'P0002';
  end if;
  if a.version <> p_version then
    return false;
  end if;
  select * into s from hrm.staff where id = a.staff_id;
  select * into c from hrm.appraisal_cycles where id = a.cycle_id;
  if s.user_id = app.current_user_id() then
    raise exception 'you cannot review your own appraisal' using errcode = '42501';
  end if;
  if a.status = 'acknowledged' then
    raise exception 'the staff member has already acknowledged this review' using errcode = '55000';
  end if;
  perform hrm.check_scores(c.criteria, p_scores, true);
  if length(coalesce(trim(p_note), '')) < 5 then
    raise exception 'write a review of at least 5 characters' using errcode = '22023';
  end if;
  update hrm.appraisals set status = 'reviewed', review_scores = p_scores, review_note = trim(p_note), reviewed_by = app.current_user_id(),
         reviewed_at = now(), updated_by = app.current_user_id() where id = p_id;
  perform hrm.tell(s.user_id, a.group_id, a.institution_id, 'hr.appraisal', 'Your appraisal has been reviewed', c.title, a.id);
  return true;
end $$;
revoke execute on function hrm.review_appraisal(uuid, int, jsonb, text) from public;
grant execute on function hrm.review_appraisal(uuid, int, jsonb, text) to ucmaqs_app;

create or replace function hrm.acknowledge_appraisal(p_id uuid, p_comment text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a hrm.appraisals;
begin
  select ap.* into a from hrm.appraisals ap join hrm.staff s on s.id = ap.staff_id where ap.id = p_id and s.user_id = app.current_user_id() for update of ap;
  if a.id is null then
    raise exception 'appraisal not found' using errcode = 'P0002';
  end if;
  if a.status <> 'reviewed' then
    raise exception 'only a reviewed appraisal can be acknowledged' using errcode = '55000';
  end if;
  update hrm.appraisals set status = 'acknowledged', acknowledged_at = now(), staff_comment = nullif(trim(coalesce(p_comment, '')), ''),
         updated_by = app.current_user_id() where id = p_id;
end $$;
revoke execute on function hrm.acknowledge_appraisal(uuid, text) from public;
grant execute on function hrm.acknowledge_appraisal(uuid, text) to ucmaqs_app;

revoke execute on all functions in schema hrm from public;
grant execute on function hrm.today(uuid), hrm.leave_year(uuid, date), hrm.leave_days(uuid, date, date, text), hrm.balance(uuid, uuid, int),
  hrm.request_leave(uuid, uuid, date, date, text, text, boolean), hrm.decide_leave(uuid, int, boolean, text), hrm.withdraw_leave(uuid),
  hrm.cancel_leave(uuid, int, text), hrm.check_scores(jsonb, jsonb, boolean), hrm.save_appraisal(uuid, uuid, jsonb, text, boolean),
  hrm.review_appraisal(uuid, int, jsonb, text), hrm.acknowledge_appraisal(uuid, text) to ucmaqs_app;
-- Trigger functions run as the table owner's caller and need no grant beyond the trigger.
grant execute on function hrm.check_staff(), hrm.check_record(), hrm.check_adjustment(), hrm.forbid_change(), hrm.check_cycle(),
  hrm.forbid_delete_cycle() to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('hrm.staff.view', 'hrm', 'See staff profiles, qualifications, research, development programmes and leave', false),
  ('hrm.staff.manage', 'hrm', 'Add and edit staff profiles, verify their records, set leave types, balances and appraisal cycles', false),
  ('hrm.leave.approve', 'hrm', 'Approve, reject or cancel staff leave', false),
  ('hrm.appraisal.review', 'hrm', 'Review staff appraisals', false),
  ('hrm.report.view', 'hrm', 'Staff workload and HR statistics', false);

with grants (role_code, perms) as (values
  ('super_admin', array['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('group_admin', array['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('institution_admin', array['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('hr_admin', array['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve', 'hrm.report.view', 'iam.user.view']),
  ('principal', array['hrm.staff.view', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('vice_principal', array['hrm.staff.view', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('hod', array['hrm.staff.view', 'hrm.leave.approve', 'hrm.appraisal.review', 'hrm.report.view']),
  ('iqac_coordinator', array['hrm.staff.view', 'hrm.report.view']),
  ('accreditation_coordinator', array['hrm.staff.view', 'hrm.report.view']),
  ('group_management', array['hrm.report.view']),
  ('auditor', array['hrm.staff.view', 'hrm.report.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
