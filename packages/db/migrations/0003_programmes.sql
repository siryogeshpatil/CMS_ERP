-- 0003 Programmes and regulations (Phase 2, module PRG). SRS sections 7.3 and 9.
--
-- Ownership:
--   regulations, regulation versions and programme categories belong to a group
--   (every institution of the group may read them; group-wide scopes edit them);
--   programmes, programme versions, periods, subjects and curriculum belong to one institution.
-- Versioning (SRS 9.5): drafts are editable; publishing freezes a version in the
-- database itself, and the only later change allowed is retiring it.

create schema acad;

create type acad.version_status as enum ('draft', 'published', 'retired');
create type acad.structure_type as enum ('annual', 'semester', 'trimester', 'term', 'module', 'credit', 'custom');
create type acad.duration_unit as enum ('weeks', 'months', 'years', 'hours');
create type acad.subject_type as enum (
  'theory', 'practical', 'theory_practical', 'project', 'internship', 'seminar', 'fieldwork', 'other'
);

-- Lets composite foreign keys below tie a department to its institution.
alter table org.departments add constraint departments_id_institution_key unique (id, institution_id);

-- ---------------------------------------------------------------------------
-- Regulations (group-owned, per awarding authority)

create table acad.regulations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  authority_id uuid not null references org.awarding_authorities (id),
  code citext not null check (code ~ '^[A-Za-z0-9_.-]{2,40}$'),
  name text not null check (length(name) between 2 and 300),
  description text check (description is null or length(description) <= 2000),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique (group_id, authority_id, code),
  unique (id, group_id)
);

create table acad.regulation_versions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  regulation_id uuid not null,
  version_no int not null check (version_no between 1 and 999),
  effective_from date not null,
  status acad.version_status not null default 'draft',
  -- Validated by the API against the rules schema (SRS 9.2) before it is saved.
  rules jsonb not null check (jsonb_typeof(rules) = 'object'),
  ordinance_ref text check (ordinance_ref is null or length(ordinance_ref) <= 300),
  notes text check (notes is null or length(notes) <= 2000),
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (regulation_id, version_no),
  unique (id, group_id),
  foreign key (regulation_id, group_id) references acad.regulations (id, group_id),
  check ((status = 'draft') = (published_at is null))
);

create table acad.programme_categories (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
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

-- ---------------------------------------------------------------------------
-- Programmes (institution-owned)

create table acad.programmes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  department_id uuid,
  category_id uuid not null,
  authority_id uuid references org.awarding_authorities (id),
  code citext not null check (code ~ '^[A-Za-z0-9_.-]{2,40}$'),
  name text not null check (length(name) between 2 and 300),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (department_id, institution_id) references org.departments (id, institution_id),
  foreign key (category_id, group_id) references acad.programme_categories (id, group_id)
);

create table acad.programme_versions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_id uuid not null,
  regulation_version_id uuid not null,
  version_label text not null check (version_label ~ '^[A-Za-z0-9 _./()-]{1,40}$'),
  structure_type acad.structure_type not null,
  period_count int not null check (period_count between 1 and 40),
  duration_value numeric(6, 2) not null check (duration_value > 0),
  duration_unit acad.duration_unit not null,
  min_credits numeric(6, 2) not null default 0 check (min_credits >= 0),
  applies_from_batch int not null check (applies_from_batch between 1950 and 2200),
  applies_to_batch int check (applies_to_batch between 1950 and 2200),
  status acad.version_status not null default 'draft',
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (programme_id, version_label),
  unique (id, institution_id),
  check (applies_to_batch is null or applies_to_batch >= applies_from_batch),
  check ((status = 'draft') = (published_at is null)),
  foreign key (programme_id, institution_id) references acad.programmes (id, institution_id),
  foreign key (regulation_version_id, group_id) references acad.regulation_versions (id, group_id)
);

create table acad.programme_periods (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  seq_no int not null check (seq_no between 1 and 40),
  label text not null check (length(label) between 1 and 60),
  credits_required numeric(6, 2) check (credits_required is null or credits_required >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (programme_version_id, seq_no),
  unique (id, institution_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id)
);

create table acad.subjects (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  department_id uuid,
  code citext not null check (code ~ '^[A-Za-z0-9_.-]{2,40}$'),
  name text not null check (length(name) between 2 and 300),
  subject_type acad.subject_type not null,
  credits numeric(5, 2) not null default 0 check (credits >= 0 and credits <= 60),
  -- Weekly hours: {"lecture": 3, "tutorial": 1, "practical": 2}
  ltp_hours jsonb not null default '{}' check (jsonb_typeof(ltp_hours) = 'object'),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (department_id, institution_id) references org.departments (id, institution_id)
);

create table acad.curriculum_subjects (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_period_id uuid not null,
  subject_id uuid not null,
  is_elective boolean not null default false,
  elective_group text check (elective_group is null or elective_group ~ '^[A-Za-z0-9 _-]{1,40}$'),
  credits_override numeric(5, 2) check (credits_override is null or credits_override between 0 and 60),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (programme_period_id, subject_id),
  check (is_elective or elective_group is null),
  -- Both sides must belong to the same institution.
  foreign key (programme_period_id, institution_id) references acad.programme_periods (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id)
);

create index regulations_group_idx on acad.regulations (group_id);
create index regulation_versions_regulation_idx on acad.regulation_versions (regulation_id);
create index programmes_institution_idx on acad.programmes (institution_id);
create index programme_versions_programme_idx on acad.programme_versions (programme_id);
create index programme_versions_regulation_idx on acad.programme_versions (regulation_version_id);
create index subjects_institution_idx on acad.subjects (institution_id);
create index curriculum_subject_idx on acad.curriculum_subjects (subject_id);

-- ---------------------------------------------------------------------------
-- Version locking (SRS 9.5 rule 1: enforced by the database, not just the UI)

create or replace function acad.lock_regulation_version() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'regulation versions are never deleted' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'published' then
    new.published_at := now();
    new.published_by := app.current_user_id();
    return new;
  end if;
  if old.status = 'draft' and new.status = 'draft' then
    return new;
  end if;
  if old.status = 'published' and new.status = 'retired'
     and (new.rules, new.effective_from, new.version_no, new.regulation_id, new.group_id)
         is not distinct from (old.rules, old.effective_from, old.version_no, old.regulation_id, old.group_id) then
    return new;
  end if;
  raise exception 'this regulation version is % and can no longer be changed; create a new version', old.status
    using errcode = '55000';
end $$;

create trigger lock before update or delete on acad.regulation_versions
  for each row execute function acad.lock_regulation_version();

create or replace function acad.lock_programme_version() returns trigger
language plpgsql as $$
declare
  n int;
  reg_status acad.version_status;
begin
  if tg_op = 'DELETE' then
    raise exception 'programme versions are never deleted' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'draft' then
    return new;
  end if;
  if old.status = 'draft' and new.status = 'published' then
    select status into reg_status from acad.regulation_versions where id = new.regulation_version_id;
    if reg_status is distinct from 'published' then
      raise exception 'publish the regulation version first' using errcode = '55000';
    end if;
    select count(*) into n from acad.programme_periods
     where programme_version_id = new.id and seq_no between 1 and new.period_count;
    if n <> new.period_count
       or exists (select 1 from acad.programme_periods where programme_version_id = new.id and seq_no > new.period_count) then
      raise exception 'define exactly % periods, numbered 1 to %, before publishing', new.period_count, new.period_count
        using errcode = '55000';
    end if;
    new.published_at := now();
    new.published_by := app.current_user_id();
    return new;
  end if;
  if old.status = 'published' and new.status = 'retired'
     and (new.regulation_version_id, new.structure_type, new.period_count, new.duration_value, new.duration_unit,
          new.min_credits, new.applies_from_batch, new.applies_to_batch, new.version_label)
         is not distinct from
         (old.regulation_version_id, old.structure_type, old.period_count, old.duration_value, old.duration_unit,
          old.min_credits, old.applies_from_batch, old.applies_to_batch, old.version_label) then
    return new;
  end if;
  raise exception 'this programme version is % and can no longer be changed; create a new version', old.status
    using errcode = '55000';
end $$;

create trigger lock before update or delete on acad.programme_versions
  for each row execute function acad.lock_programme_version();

-- Periods and curriculum rows may change only while their programme version is a draft.
create or replace function acad.require_draft_programme() returns trigger
language plpgsql as $$
declare
  pv uuid;
  st acad.version_status;
begin
  if tg_table_name = 'programme_periods' then
    pv := coalesce(new.programme_version_id, old.programme_version_id);
    if tg_op = 'UPDATE' and new.programme_version_id <> old.programme_version_id then
      raise exception 'a period cannot move to another programme version' using errcode = '55000';
    end if;
  else
    select programme_version_id into pv from acad.programme_periods
     where id = coalesce(new.programme_period_id, old.programme_period_id);
    if tg_op = 'UPDATE' and new.programme_period_id <> old.programme_period_id then
      raise exception 'a curriculum entry cannot move to another period' using errcode = '55000';
    end if;
  end if;
  select status into st from acad.programme_versions where id = pv for share;
  if st is distinct from 'draft' then
    raise exception 'the programme version is % and its structure can no longer be changed', coalesce(st::text, 'missing')
      using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;

create trigger require_draft before insert or update or delete on acad.programme_periods
  for each row execute function acad.require_draft_programme();
create trigger require_draft before insert or update or delete on acad.curriculum_subjects
  for each row execute function acad.require_draft_programme();

-- ---------------------------------------------------------------------------
-- Touch and audit

do $$
declare t text;
begin
  foreach t in array array['acad.regulations', 'acad.regulation_versions', 'acad.programme_categories',
                           'acad.programmes', 'acad.programme_versions', 'acad.programme_periods',
                           'acad.subjects', 'acad.curriculum_subjects'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Row-level security

alter table acad.regulations enable row level security;
alter table acad.regulation_versions enable row level security;
alter table acad.programme_categories enable row level security;
alter table acad.programmes enable row level security;
alter table acad.programme_versions enable row level security;
alter table acad.programme_periods enable row level security;
alter table acad.subjects enable row level security;
alter table acad.curriculum_subjects enable row level security;

-- Group-owned: any member of the group reads; only group-wide scopes write.
do $$
declare t text;
begin
  foreach t in array array['regulations', 'regulation_versions', 'programme_categories'] loop
    execute format($p$create policy %1$s_read on acad.%1$s for select
      using (app.is_platform() or group_id = any (app.group_ids()))$p$, t);
    execute format($p$create policy %1$s_insert on acad.%1$s for insert
      with check (app.can_see(group_id, null))$p$, t);
    execute format($p$create policy %1$s_update on acad.%1$s for update
      using (app.can_see(group_id, null)) with check (app.can_see(group_id, null))$p$, t);
  end loop;
end $$;

-- Institution-owned: the usual tenant rule.
do $$
declare t text;
begin
  foreach t in array array['programmes', 'programme_versions', 'programme_periods', 'subjects',
                           'curriculum_subjects'] loop
    execute format($p$create policy %1$s_rw on acad.%1$s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

grant usage on schema acad to ucmaqs_app;
grant select, insert, update on all tables in schema acad to ucmaqs_app;
grant delete on acad.programme_periods, acad.curriculum_subjects to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions and default grants (SRS section 8)

insert into iam.permissions (code, module, description, requires_mfa) values
  ('acad.regulation.view',    'acad', 'View regulations and their versions', false),
  ('acad.regulation.manage',  'acad', 'Create regulations and edit draft versions', false),
  ('acad.regulation.publish', 'acad', 'Publish or retire regulation versions', true),
  ('acad.programme.view',     'acad', 'View programmes, versions and curriculum', false),
  ('acad.programme.manage',   'acad', 'Create programmes and edit draft versions and curriculum', false),
  ('acad.programme.publish',  'acad', 'Publish or retire programme versions', true),
  ('acad.subject.view',       'acad', 'View subjects', false),
  ('acad.subject.manage',     'acad', 'Create or edit subjects', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'acad';

with grants (role_code, perms) as (values
  ('group_admin', array['acad.regulation.view','acad.regulation.manage','acad.regulation.publish',
     'acad.programme.view','acad.programme.manage','acad.programme.publish','acad.subject.view','acad.subject.manage']),
  ('group_management', array['acad.regulation.view','acad.programme.view','acad.subject.view']),
  ('institution_admin', array['acad.regulation.view','acad.programme.view','acad.programme.manage',
     'acad.programme.publish','acad.subject.view','acad.subject.manage']),
  ('exam_controller', array['acad.regulation.view','acad.regulation.manage','acad.regulation.publish',
     'acad.programme.view','acad.subject.view']),
  ('principal', array['acad.regulation.view','acad.programme.view','acad.subject.view']),
  ('vice_principal', array['acad.regulation.view','acad.programme.view','acad.subject.view']),
  ('iqac_coordinator', array['acad.regulation.view','acad.programme.view','acad.subject.view']),
  ('accreditation_coordinator', array['acad.regulation.view','acad.programme.view','acad.subject.view']),
  ('hod', array['acad.regulation.view','acad.programme.view','acad.subject.view','acad.subject.manage']),
  ('faculty', array['acad.programme.view','acad.subject.view']),
  ('admission_officer', array['acad.programme.view']),
  ('auditor', array['acad.regulation.view','acad.programme.view','acad.subject.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
