-- 0004 Calendar and curriculum (Phase 2, module CAL). SRS sections 2 (CAL-01..03) and 7.3.
--
--   Syllabus: units and topics of a subject (CAL-02).
--   Outcomes: programme outcomes (PO, PSO) per programme version, course outcomes per
--     subject within a programme version, and CO-PO/PSO mapping with strength 1-3.
--     They are part of the programme version, so publishing the version freezes them (CAL-03).
--   Calendar: academic years, terms that tie calendar dates to a programme period,
--     and events such as holidays and exam windows (CAL-01).
-- Batches, divisions, subject offerings and teaching plans (CAL-04) arrive with
-- admissions and timetabling, which they depend on.

create type acad.outcome_kind as enum ('PO', 'PSO');
create type acad.bloom_level as enum ('remember', 'understand', 'apply', 'analyse', 'evaluate', 'create');
create type acad.term_status as enum ('planned', 'active', 'closed');
create type acad.event_type as enum (
  'teaching', 'holiday', 'vacation', 'exam_window', 'ia_window', 'registration', 'result_date', 'other'
);

-- ---------------------------------------------------------------------------
-- Syllabus

create table acad.syllabus_units (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  subject_id uuid not null,
  seq_no int not null check (seq_no between 1 and 50),
  title text not null check (length(title) between 2 and 300),
  planned_hours numeric(5, 1) check (planned_hours is null or planned_hours between 0 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (subject_id, seq_no),
  unique (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id)
);

create table acad.topics (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  unit_id uuid not null,
  seq_no int not null check (seq_no between 1 and 100),
  title text not null check (length(title) between 2 and 300),
  planned_hours numeric(5, 1) check (planned_hours is null or planned_hours between 0 and 100),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (unit_id, seq_no),
  foreign key (unit_id, institution_id) references acad.syllabus_units (id, institution_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Outcomes (part of a programme version)

create table acad.programme_outcomes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  kind acad.outcome_kind not null,
  code text not null check (code ~ '^[A-Za-z0-9_.-]{1,16}$'),
  statement text not null check (length(statement) between 5 and 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (programme_version_id, kind, code),
  unique (id, programme_version_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id)
);

create table acad.course_outcomes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  subject_id uuid not null,
  code text not null check (code ~ '^[A-Za-z0-9_.-]{1,16}$'),
  statement text not null check (length(statement) between 5 and 2000),
  bloom_level acad.bloom_level,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (subject_id, programme_version_id, code),
  unique (id, programme_version_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id)
);

create table acad.co_po_mappings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  co_id uuid not null,
  po_id uuid not null,
  strength smallint not null check (strength between 1 and 3),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (co_id, po_id),
  -- Both outcomes must belong to the same programme version.
  foreign key (co_id, programme_version_id) references acad.course_outcomes (id, programme_version_id) on delete cascade,
  foreign key (po_id, programme_version_id) references acad.programme_outcomes (id, programme_version_id) on delete cascade
);

-- A course outcome's subject must be in that version's curriculum.
create or replace function acad.check_co_subject() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from acad.curriculum_subjects c
      join acad.programme_periods p on p.id = c.programme_period_id
     where p.programme_version_id = new.programme_version_id and c.subject_id = new.subject_id
  ) then
    raise exception 'the subject is not in this programme version''s curriculum' using errcode = '55000';
  end if;
  return new;
end $$;

create trigger check_subject before insert or update of subject_id, programme_version_id on acad.course_outcomes
  for each row execute function acad.check_co_subject();

-- Outcomes follow the programme version's lock: editable only while it is a draft.
create or replace function acad.require_draft_version_direct() returns trigger
language plpgsql as $$
declare
  st acad.version_status;
begin
  if tg_op = 'UPDATE' and new.programme_version_id <> old.programme_version_id then
    raise exception 'an outcome cannot move to another programme version' using errcode = '55000';
  end if;
  select status into st from acad.programme_versions
   where id = coalesce(new.programme_version_id, old.programme_version_id) for share;
  if st is distinct from 'draft' then
    raise exception 'the programme version is % and its outcomes can no longer be changed', coalesce(st::text, 'missing')
      using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;

create trigger require_draft before insert or update or delete on acad.programme_outcomes
  for each row execute function acad.require_draft_version_direct();
create trigger require_draft before insert or update or delete on acad.course_outcomes
  for each row execute function acad.require_draft_version_direct();
create trigger require_draft before insert or update or delete on acad.co_po_mappings
  for each row execute function acad.require_draft_version_direct();

-- A curriculum entry cannot be removed while course outcomes of that subject exist in the version.
create or replace function acad.protect_curriculum_outcomes() returns trigger
language plpgsql as $$
begin
  if exists (
    select 1 from acad.course_outcomes co
      join acad.programme_periods p on p.programme_version_id = co.programme_version_id
     where p.id = old.programme_period_id and co.subject_id = old.subject_id
  ) and not exists (
    -- the same subject may still be in another period of the version
    select 1 from acad.curriculum_subjects c2
      join acad.programme_periods p2 on p2.id = c2.programme_period_id
      join acad.programme_periods p on p.id = old.programme_period_id
     where c2.id <> old.id and c2.subject_id = old.subject_id and p2.programme_version_id = p.programme_version_id
  ) then
    raise exception 'remove the course outcomes of this subject first' using errcode = '55000';
  end if;
  return old;
end $$;

create trigger protect_outcomes before delete on acad.curriculum_subjects
  for each row execute function acad.protect_curriculum_outcomes();

-- ---------------------------------------------------------------------------
-- Calendar

create table acad.academic_years (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  label text not null check (label ~ '^[0-9A-Za-z /-]{4,20}$'),
  start_date date not null,
  end_date date not null,
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, label),
  unique (id, institution_id),
  check (end_date > start_date and end_date <= start_date + 400),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  exclude using gist (institution_id with =, daterange(start_date, end_date, '[]') with &&) where (status = 'active')
);

create table acad.academic_terms (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  academic_year_id uuid not null,
  -- Null programme version = a term for the whole institution (for example an annual pattern).
  programme_version_id uuid,
  period_seq int check (period_seq between 1 and 40),
  label text not null check (length(label) between 1 and 60),
  start_date date not null,
  end_date date not null,
  status acad.term_status not null default 'planned',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_date > start_date),
  check ((programme_version_id is null) = (period_seq is null)),
  unique nulls not distinct (academic_year_id, programme_version_id, period_seq, label),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id)
);

create table acad.calendar_events (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  academic_year_id uuid not null,
  -- Optional narrower scope; null = the whole institution.
  programme_version_id uuid,
  event_type acad.event_type not null,
  title text not null check (length(title) between 2 and 200),
  start_date date not null,
  end_date date not null,
  notes text check (notes is null or length(notes) <= 1000),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_date >= start_date),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id)
);

-- Terms and events must fall inside their academic year; a term's period must exist in its version.
create or replace function acad.check_calendar_dates() returns trigger
language plpgsql as $$
declare
  y record;
begin
  select start_date, end_date into y from acad.academic_years where id = new.academic_year_id;
  if new.start_date < y.start_date or new.end_date > y.end_date then
    raise exception 'dates must fall within the academic year (% to %)', y.start_date, y.end_date using errcode = '55000';
  end if;
  return new;
end $$;

-- A term tied to a programme version must name a period that version has.
create or replace function acad.check_term_period() returns trigger
language plpgsql as $$
begin
  if new.programme_version_id is not null and not exists (
    select 1 from acad.programme_versions where id = new.programme_version_id and new.period_seq <= period_count
  ) then
    raise exception 'that programme version has no period %', new.period_seq using errcode = '55000';
  end if;
  return new;
end $$;

create trigger check_dates before insert or update on acad.academic_terms
  for each row execute function acad.check_calendar_dates();
create trigger check_period before insert or update on acad.academic_terms
  for each row execute function acad.check_term_period();
create trigger check_dates before insert or update on acad.calendar_events
  for each row execute function acad.check_calendar_dates();

-- An academic year cannot shrink past the terms and events already inside it.
create or replace function acad.check_year_contents() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from acad.academic_terms where academic_year_id = new.id
              and (start_date < new.start_date or end_date > new.end_date))
     or exists (select 1 from acad.calendar_events where academic_year_id = new.id and status = 'active'
              and (start_date < new.start_date or end_date > new.end_date)) then
    raise exception 'terms or events fall outside the new dates; move them first' using errcode = '55000';
  end if;
  return new;
end $$;

create trigger check_contents before update of start_date, end_date on acad.academic_years
  for each row execute function acad.check_year_contents();

create index syllabus_units_subject_idx on acad.syllabus_units (subject_id);
create index course_outcomes_version_idx on acad.course_outcomes (programme_version_id);
create index programme_outcomes_version_idx on acad.programme_outcomes (programme_version_id);
create index academic_terms_year_idx on acad.academic_terms (academic_year_id);
create index calendar_events_year_idx on acad.calendar_events (academic_year_id, start_date);

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare t text;
begin
  foreach t in array array['syllabus_units', 'topics', 'programme_outcomes', 'course_outcomes', 'co_po_mappings',
                           'academic_years', 'academic_terms', 'calendar_events'] loop
    execute format('create trigger touch before update on acad.%s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on acad.%s for each row execute function ops.audit_row()', t);
    execute format('alter table acad.%s enable row level security', t);
    execute format($p$create policy %1$s_rw on acad.%1$s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

grant select, insert, update on acad.syllabus_units, acad.topics, acad.programme_outcomes, acad.course_outcomes,
  acad.co_po_mappings, acad.academic_years, acad.academic_terms, acad.calendar_events to ucmaqs_app;
grant delete on acad.syllabus_units, acad.topics, acad.programme_outcomes, acad.course_outcomes,
  acad.co_po_mappings to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('acad.outcome.manage',   'acad', 'Edit programme and course outcomes and their mapping in draft versions', false),
  ('acad.calendar.view',    'acad', 'View academic years, terms and the calendar', false),
  ('acad.calendar.manage',  'acad', 'Create or edit academic years, terms and calendar events', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null
   and p.code in ('acad.outcome.manage', 'acad.calendar.view', 'acad.calendar.manage');

with grants (role_code, perms) as (values
  ('group_admin', array['acad.outcome.manage','acad.calendar.view','acad.calendar.manage']),
  ('group_management', array['acad.calendar.view']),
  ('institution_admin', array['acad.outcome.manage','acad.calendar.view','acad.calendar.manage']),
  ('principal', array['acad.calendar.view','acad.calendar.manage']),
  ('vice_principal', array['acad.calendar.view','acad.calendar.manage']),
  ('iqac_coordinator', array['acad.outcome.manage','acad.calendar.view']),
  ('accreditation_coordinator', array['acad.outcome.manage','acad.calendar.view']),
  ('hod', array['acad.outcome.manage','acad.calendar.view']),
  ('faculty', array['acad.calendar.view']),
  ('exam_controller', array['acad.calendar.view']),
  ('admission_officer', array['acad.calendar.view']),
  ('student', array['acad.calendar.view']),
  ('auditor', array['acad.calendar.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
