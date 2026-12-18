-- Phase 2 module 3: student records and enrolment (SIS-01, SIS-02, PRG-05, NFR-11).
--
-- One student master record per person per group; enrolments bind that person to one
-- institution, programme version and (fixed) regulation version. A student is visible to
-- the institution that created the record and to every institution where they are enrolled,
-- never to the rest of the group unless the viewer has group-wide scope.

create schema stu;
grant usage on schema stu to ucmaqs_app;

create type stu.gender as enum ('female', 'male', 'transgender', 'undisclosed');
create type stu.enrolment_status as enum ('admitted', 'active', 'detained', 'transferred', 'withdrawn', 'completed', 'alumni');
create type stu.education_level as enum ('secondary', 'higher_secondary', 'diploma', 'undergraduate', 'postgraduate', 'doctorate', 'other');
create type stu.consent_giver as enum ('self', 'guardian');

-- ---------------------------------------------------------------------------
-- Batches and divisions (acad): an admission cohort of one programme version, split into divisions.

create table acad.batches (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
  name text not null check (length(name) between 2 and 200),
  admission_year int not null check (admission_year between 1950 and 2200),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, programme_version_id),
  unique (id, institution_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id)
);

create table acad.divisions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  batch_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,16}$'),
  capacity int check (capacity is null or capacity between 1 and 2000),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (batch_id, code),
  unique (id, batch_id),
  foreign key (batch_id, institution_id) references acad.batches (id, institution_id)
);

-- ---------------------------------------------------------------------------
-- Group masters

-- Reservation / admission categories differ by state and university, so each group defines its own.
create table stu.reservation_categories (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,16}$'),
  name text not null check (length(name) between 2 and 200),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (group_id, code),
  unique (id, group_id)
);

-- Running numbers: student numbers per group, enrolment numbers per institution.
create table stu.number_series (
  group_id uuid not null references org.groups (id),
  institution_id uuid references org.institutions (id),
  kind text not null check (kind in ('student', 'enrolment')),
  prefix text not null check (prefix ~ '^[A-Za-z0-9/-]{0,20}$'),
  pad int not null default 5 check (pad between 1 and 10),
  next_value bigint not null default 1 check (next_value > 0),
  check ((kind = 'student') = (institution_id is null)),
  unique nulls not distinct (group_id, institution_id, kind)
);

-- Hands out the next number in a series, creating the series on first use.
-- Security definer because a college user cannot see the group-level student series.
create or replace function stu.next_number(p_group uuid, p_institution uuid, p_kind text) returns text
language plpgsql security definer set search_path = stu, org, app, public as $$
declare
  v_prefix text;
  v_pad int;
  v_n bigint;
begin
  if not (app.is_platform() or p_group = any (app.group_ids())) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into stu.number_series (group_id, institution_id, kind, prefix)
  values (p_group, p_institution, p_kind,
          case when p_kind = 'student' then (select upper(code::text) from org.groups where id = p_group)
               else (select upper(code::text) || '-' from org.institutions where id = p_institution) end)
  on conflict (group_id, institution_id, kind) do nothing;
  update stu.number_series set next_value = next_value + 1
   where group_id = p_group and institution_id is not distinct from p_institution and kind = p_kind
  returning prefix, pad, next_value - 1 into v_prefix, v_pad, v_n;
  return v_prefix || lpad(v_n::text, v_pad, '0');
end $$;

-- ---------------------------------------------------------------------------
-- Student master

create table stu.students (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  origin_institution_id uuid not null,
  student_no citext not null,
  first_name text not null check (length(first_name) between 1 and 100),
  middle_name text check (middle_name is null or length(middle_name) between 1 and 100),
  last_name text check (last_name is null or length(last_name) between 1 and 100),
  date_of_birth date not null check (date_of_birth > date '1900-01-01'),
  gender stu.gender not null,
  category_id uuid,
  email citext check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  mobile text check (mobile is null or mobile ~ '^\+?[0-9]{10,15}$'),
  -- Aadhaar: AES-256-GCM ciphertext, a keyed hash for de-duplication, and the last four digits for display.
  aadhaar_enc text,
  aadhaar_hash text,
  aadhaar_last4 text check (aadhaar_last4 is null or aadhaar_last4 ~ '^[0-9]{4}$'),
  abc_id text check (abc_id is null or abc_id ~ '^[0-9]{12}$'),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((aadhaar_enc is null) = (aadhaar_hash is null) and (aadhaar_hash is null) = (aadhaar_last4 is null)),
  unique (group_id, student_no),
  unique (group_id, aadhaar_hash),
  unique (group_id, abc_id),
  unique (id, group_id),
  foreign key (origin_institution_id, group_id) references org.institutions (id, group_id),
  foreign key (category_id, group_id) references stu.reservation_categories (id, group_id)
);

create table stu.guardians (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  student_id uuid not null,
  relation text not null check (length(relation) between 2 and 40),
  name text not null check (length(name) between 2 and 200),
  mobile text check (mobile is null or mobile ~ '^\+?[0-9]{10,15}$'),
  email citext check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  occupation text check (occupation is null or length(occupation) <= 100),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (student_id, group_id) references stu.students (id, group_id) on delete cascade
);
create unique index guardians_one_primary on stu.guardians (student_id) where is_primary;

create table stu.education_history (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  student_id uuid not null,
  level stu.education_level not null,
  qualification text not null check (length(qualification) between 2 and 100),
  board_or_university text not null check (length(board_or_university) between 2 and 200),
  institution_name text check (institution_name is null or length(institution_name) <= 200),
  year_of_passing int not null check (year_of_passing between 1950 and 2200),
  marks_obtained numeric(8, 2) check (marks_obtained is null or marks_obtained >= 0),
  marks_max numeric(8, 2) check (marks_max is null or marks_max > 0),
  grade text check (grade is null or length(grade) <= 20),
  percentage numeric(5, 2) generated always as (
    case when marks_obtained is not null and marks_max is not null then round(marks_obtained * 100 / marks_max, 2) end
  ) stored,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (marks_obtained is null or marks_max is null or marks_obtained <= marks_max),
  check ((marks_obtained is null) = (marks_max is null)),
  foreign key (student_id, group_id) references stu.students (id, group_id) on delete cascade
);

-- DPDP Act 2023: notice and consent at admission; a guardian consents for a minor.
create table stu.consents (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  student_id uuid not null,
  purpose text not null check (purpose ~ '^[a-z_]{3,60}$'),
  notice_version text not null check (length(notice_version) between 1 and 40),
  given_by stu.consent_giver not null,
  guardian_name text check (guardian_name is null or length(guardian_name) between 2 and 200),
  given_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((given_by = 'guardian') = (guardian_name is not null)),
  check (withdrawn_at is null or withdrawn_at >= given_at),
  foreign key (student_id, group_id) references stu.students (id, group_id)
);
create unique index consents_one_live on stu.consents (student_id, purpose) where withdrawn_at is null;

create or replace function stu.check_consent() returns trigger
language plpgsql as $$
declare
  v_dob date;
begin
  select date_of_birth into v_dob from stu.students where id = new.student_id;
  if new.given_by = 'self' and age(new.given_at::date, v_dob) < interval '18 years' then
    raise exception 'the student is under 18, so a parent or guardian must give consent' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.purpose, new.notice_version, new.given_by, new.guardian_name, new.given_at)
       is distinct from (old.purpose, old.notice_version, old.given_by, old.guardian_name, old.given_at) then
    raise exception 'a consent record cannot be changed; withdraw it and record a new one' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and old.withdrawn_at is not null then
    raise exception 'this consent was already withdrawn' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_consent before insert or update on stu.consents
  for each row execute function stu.check_consent();

-- ---------------------------------------------------------------------------
-- Enrolments

create table stu.enrolments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  student_id uuid not null,
  programme_version_id uuid not null,
  regulation_version_id uuid not null,
  batch_id uuid not null,
  division_id uuid,
  enrolment_no citext not null check (enrolment_no ~ '^[A-Za-z0-9/_-]{2,40}$'),
  prn text check (prn is null or prn ~ '^[A-Za-z0-9/_-]{2,40}$'),
  admitted_on date not null,
  current_period_seq int not null default 1 check (current_period_seq between 1 and 40),
  category_id uuid,
  status stu.enrolment_status not null default 'admitted',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, enrolment_no),
  unique (institution_id, prn),
  foreign key (student_id, group_id) references stu.students (id, group_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id),
  foreign key (regulation_version_id, group_id) references acad.regulation_versions (id, group_id),
  foreign key (batch_id, programme_version_id) references acad.batches (id, programme_version_id),
  foreign key (division_id, batch_id) references acad.divisions (id, batch_id),
  foreign key (category_id, group_id) references stu.reservation_categories (id, group_id)
);
create index enrolments_student_idx on stu.enrolments (student_id);
create index enrolments_batch_idx on stu.enrolments (batch_id, division_id);

create table stu.enrolment_status_history (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  from_status stu.enrolment_status,
  to_status stu.enrolment_status not null,
  reason text,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid
);
create index enrolment_status_history_idx on stu.enrolment_status_history (enrolment_id, changed_at);

create or replace function stu.live(s stu.enrolment_status) returns boolean
language sql immutable as $$ select s in ('admitted', 'active', 'detained') $$;

create or replace function stu.check_enrolment() returns trigger
language plpgsql as $$
declare
  pv record;
  v_cap int;
  v_count int;
  v_reason text := nullif(current_setting('app.reason', true), '');
begin
  if tg_op = 'INSERT' then
    select status, regulation_version_id, period_count, programme_id into pv
      from acad.programme_versions where id = new.programme_version_id;
    if pv.status <> 'published' then
      raise exception 'students can only be enrolled on a published programme version' using errcode = '55000';
    end if;
    -- PRG-05: the regulation comes from the programme version and is fixed from here on.
    new.regulation_version_id := pv.regulation_version_id;
    if new.status <> 'admitted' then
      raise exception 'a new enrolment starts as admitted' using errcode = '55000';
    end if;
    if exists (
      select 1 from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id
       where e.student_id = new.student_id and v.programme_id = pv.programme_id and stu.live(e.status)
    ) then
      raise exception 'this student is already enrolled on this programme' using errcode = '55000';
    end if;
  else
    if (new.student_id, new.institution_id, new.group_id, new.programme_version_id, new.regulation_version_id, new.batch_id)
       is distinct from (old.student_id, old.institution_id, old.group_id, old.programme_version_id, old.regulation_version_id, old.batch_id) then
      raise exception 'student, programme, regulation and batch of an enrolment cannot be edited; use a transfer or migration'
        using errcode = '55000';
    end if;
    if new.status <> old.status then
      if not (
        (old.status = 'admitted' and new.status in ('active', 'withdrawn')) or
        (old.status = 'active' and new.status in ('detained', 'transferred', 'withdrawn', 'completed')) or
        (old.status = 'detained' and new.status in ('active', 'withdrawn')) or
        (old.status = 'completed' and new.status = 'alumni')
      ) then
        raise exception 'an enrolment cannot move from % to %', old.status, new.status using errcode = '55000';
      end if;
      if new.status in ('detained', 'transferred', 'withdrawn') and v_reason is null then
        raise exception 'a reason is required to mark an enrolment %', new.status using errcode = '55000';
      end if;
    elsif not stu.live(old.status) and (new.division_id, new.current_period_seq, new.prn)
            is distinct from (old.division_id, old.current_period_seq, old.prn) then
      raise exception 'a % enrolment can no longer change', old.status using errcode = '55000';
    end if;
  end if;
  if new.current_period_seq > (select period_count from acad.programme_versions where id = new.programme_version_id) then
    raise exception 'this programme has no period %', new.current_period_seq using errcode = '55000';
  end if;
  if new.division_id is not null and (tg_op = 'INSERT' or new.division_id is distinct from old.division_id) then
    select capacity into v_cap from acad.divisions where id = new.division_id for update;
    if v_cap is not null then
      select count(*) into v_count from stu.enrolments where division_id = new.division_id and stu.live(status) and id <> new.id;
      if v_count >= v_cap then
        raise exception 'division is full (capacity %)', v_cap using errcode = '55000';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger check_enrolment before insert or update on stu.enrolments
  for each row execute function stu.check_enrolment();

-- Writes the status history; the app role cannot write it directly.
create or replace function stu.record_status() returns trigger
language plpgsql security definer set search_path = stu, app, public as $$
begin
  if tg_op = 'INSERT' or new.status <> old.status then
    insert into stu.enrolment_status_history (group_id, institution_id, enrolment_id, from_status, to_status, reason, changed_by)
    values (new.group_id, new.institution_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            nullif(current_setting('app.reason', true), ''), app.current_user_id());
  end if;
  return null;
end $$;
create trigger record_status after insert or update of status on stu.enrolments
  for each row execute function stu.record_status();

-- Is this the student with this Aadhaar hash? Lets a second institution of the group link an
-- existing person it cannot see yet, but only by presenting the person's Aadhaar number.
create or replace function stu.find_by_identity(p_group uuid, p_hash text) returns table (id uuid, student_no text)
language sql stable security definer set search_path = stu, app, public as $$
  select s.id, s.student_no::text from stu.students s
   where s.group_id = p_group and s.aadhaar_hash = p_hash
     and (app.is_platform() or p_group = any (app.group_ids()))
$$;

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare t text;
begin
  foreach t in array array['acad.batches', 'acad.divisions', 'stu.reservation_categories', 'stu.guardians',
                           'stu.education_history', 'stu.consents', 'stu.enrolments'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
  end loop;
end $$;
create trigger touch before update on stu.students for each row execute function app.touch_row();
-- Never copy the Aadhaar ciphertext or its hash into the audit log.
create trigger audit after insert or update or delete on stu.students for each row
  execute function ops.audit_row('aadhaar_enc', 'aadhaar_hash');
alter table stu.students enable row level security;
alter table stu.enrolment_status_history enable row level security;
alter table stu.number_series enable row level security;

create policy batches_rw on acad.batches for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy divisions_rw on acad.divisions for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy enrolments_rw on stu.enrolments for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy status_history_read on stu.enrolment_status_history for select
  using (app.can_see(group_id, institution_id));

create policy categories_read on stu.reservation_categories for select
  using (app.is_platform() or group_id = any (app.group_ids()));
create policy categories_insert on stu.reservation_categories for insert
  with check (app.can_see(group_id, null));
create policy categories_update on stu.reservation_categories for update
  using (app.can_see(group_id, null)) with check (app.can_see(group_id, null));

create policy students_read on stu.students for select using (
  app.can_see(group_id, origin_institution_id)
  or exists (select 1 from stu.enrolments e where e.student_id = students.id)
);
create policy students_insert on stu.students for insert
  with check (app.can_see(group_id, origin_institution_id));
create policy students_update on stu.students for update using (
  app.can_see(group_id, origin_institution_id)
  or exists (select 1 from stu.enrolments e where e.student_id = students.id)
);

-- Child records follow the student's visibility.
do $$
declare t text;
begin
  foreach t in array array['guardians', 'education_history', 'consents'] loop
    execute format($p$create policy %1$s_rw on stu.%1$s for all
      using (exists (select 1 from stu.students s where s.id = %1$s.student_id))
      with check (exists (select 1 from stu.students s where s.id = %1$s.student_id))$p$, t);
  end loop;
end $$;

grant select, insert, update on acad.batches, acad.divisions, stu.reservation_categories, stu.students,
  stu.guardians, stu.education_history, stu.consents, stu.enrolments to ucmaqs_app;
grant delete on stu.guardians, stu.education_history to ucmaqs_app;
grant select on stu.enrolment_status_history to ucmaqs_app;
grant execute on function stu.next_number(uuid, uuid, text), stu.find_by_identity(uuid, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('stu.student.view',      'stu', 'View student records and enrolments', false),
  ('stu.student.manage',    'stu', 'Create and edit student records, guardians, education and consent', false),
  ('stu.enrolment.manage',  'stu', 'Enrol students and edit division, period and PRN', false),
  ('stu.enrolment.status',  'stu', 'Activate, detain, withdraw, transfer or complete an enrolment', false),
  ('stu.category.manage',   'stu', 'Manage the group''s reservation categories', false),
  ('acad.batch.manage',     'acad', 'Create and edit batches and divisions', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.code in
   ('stu.student.view', 'stu.student.manage', 'stu.enrolment.manage', 'stu.enrolment.status', 'stu.category.manage', 'acad.batch.manage');

with grants (role_code, perms) as (values
  ('group_admin', array['stu.student.view','stu.student.manage','stu.enrolment.manage','stu.enrolment.status','stu.category.manage','acad.batch.manage']),
  ('group_management', array['stu.student.view']),
  ('institution_admin', array['stu.student.view','stu.student.manage','stu.enrolment.manage','stu.enrolment.status','acad.batch.manage']),
  ('principal', array['stu.student.view','stu.enrolment.status','acad.batch.manage']),
  ('vice_principal', array['stu.student.view']),
  ('hod', array['stu.student.view']),
  ('exam_controller', array['stu.student.view']),
  ('admission_officer', array['stu.student.view','stu.student.manage','stu.enrolment.manage']),
  ('student_support', array['stu.student.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
