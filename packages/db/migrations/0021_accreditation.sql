-- Phase 7 module 2: accreditation frameworks and evidence (SRS QAC-01, QAC-02).
--
-- Accreditation frameworks (NAAC, NBA, NIRF, a university's own audit) are data, not code. A
-- framework has versions; each version is one manual: its criteria (with key indicators as child
-- criteria) and its metrics. A version is built as a draft, then published, after which it is
-- frozen; a new manual is a new version, usually copied from the previous one and edited. A
-- retired version stays readable with its data but takes no new values.
--
-- A framework is shared by the whole group (set up by a group-wide administrator) or belongs to
-- one institution. Each institution records a value per metric and academic year (per programme
-- too, for programme-level frameworks such as NBA), drafted and then finalised by a verifier.
-- Evidence documents (an uploaded file or a link) belong to an institution and academic year and
-- are linked to the metrics they support. Readiness (how many metrics have final values and
-- evidence) is worked out from these rows.

create schema qa;
grant usage on schema qa to ucmaqs_app;

create type qa.framework_unit as enum ('institution', 'programme');
create type qa.version_status as enum ('draft', 'published', 'retired');
create type qa.value_type as enum ('number', 'percent', 'text', 'yes_no');
create type qa.value_status as enum ('draft', 'final');

-- ---------------------------------------------------------------------------
-- Frameworks, versions, criteria, metrics

create table qa.frameworks (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  -- Null: shared by every institution of the group. Otherwise the institution's own.
  institution_id uuid,
  code citext not null check (code ~ '^[A-Za-z0-9_.-]{2,40}$'),
  name text not null check (length(name) between 2 and 200),
  -- The accrediting body, for example NAAC, NBA or NIRF.
  body text not null check (length(body) between 2 and 100),
  -- Whether values are recorded for the whole institution (NAAC) or per programme (NBA).
  unit qa.framework_unit not null,
  description text not null default '' check (length(description) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique nulls not distinct (group_id, institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table qa.framework_versions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid,
  framework_id uuid not null references qa.frameworks (id),
  -- For example "2024 manual (RAF)".
  label text not null check (length(label) between 1 and 100),
  status qa.version_status not null default 'draft',
  copied_from uuid references qa.framework_versions (id),
  published_at timestamptz,
  published_by uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (framework_id, label),
  check ((status = 'draft') = (published_at is null))
);

create table qa.criteria (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid,
  version_id uuid not null references qa.framework_versions (id),
  -- A key indicator sits under its criterion.
  parent_id uuid references qa.criteria (id),
  code text not null check (code ~ '^[A-Za-z0-9_.-]{1,20}$'),
  title text not null check (length(title) between 2 and 300),
  seq int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (version_id, code)
);

create table qa.metrics (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid,
  version_id uuid not null references qa.framework_versions (id),
  criterion_id uuid not null references qa.criteria (id),
  code text not null check (code ~ '^[A-Za-z0-9_.-]{1,20}$'),
  title text not null check (length(title) between 2 and 500),
  -- Quantitative metrics are worked out from data; qualitative ones are described and judged.
  kind text not null check (kind in ('quantitative', 'qualitative')),
  value_type qa.value_type not null,
  unit text not null default '' check (length(unit) <= 40),
  weightage numeric(7, 2) check (weightage is null or weightage >= 0),
  -- What the metric asks for and which documents prove it.
  description text not null default '' check (length(description) <= 4000),
  seq int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (version_id, code)
);
create index metrics_criterion_idx on qa.metrics (criterion_id);

-- Frameworks: the owner (group or institution) is fixed once created.
create or replace function qa.check_framework() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and (new.group_id <> old.group_id or new.institution_id is distinct from old.institution_id) then
    raise exception 'a framework cannot move to another owner' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and new.unit <> old.unit and exists (select 1 from qa.framework_versions where framework_id = new.id and status <> 'draft') then
    raise exception 'the unit cannot change once a version is published' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_framework before update on qa.frameworks for each row execute function qa.check_framework();

-- Versions take their owner from the framework. A published version's label is frozen; status
-- moves only draft -> published -> retired.
create or replace function qa.check_version() returns trigger
language plpgsql as $$
begin
  select group_id, institution_id into new.group_id, new.institution_id from qa.frameworks where id = new.framework_id;
  if new.group_id is null then
    raise exception 'framework not found' using errcode = 'P0002';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new version starts as a draft' using errcode = '55000';
    end if;
    if new.copied_from is not null and not exists (select 1 from qa.framework_versions where id = new.copied_from and framework_id = new.framework_id) then
      raise exception 'copy from a version of the same framework' using errcode = '55000';
    end if;
    return new;
  end if;
  if new.framework_id <> old.framework_id then
    raise exception 'a version cannot move to another framework' using errcode = '55000';
  end if;
  if old.status <> 'draft' and new.label <> old.label then
    raise exception 'a published version cannot be renamed' using errcode = '55000';
  end if;
  if new.status <> old.status and not (
       (old.status = 'draft' and new.status = 'published') or (old.status = 'published' and new.status = 'retired')) then
    raise exception 'a % version cannot become %', old.status, new.status using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'published' then
    if not exists (select 1 from qa.metrics where version_id = new.id) then
      raise exception 'add at least one metric before publishing' using errcode = '55000';
    end if;
    new.published_at := now();
    new.published_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_version before insert or update on qa.framework_versions for each row execute function qa.check_version();

create or replace function qa.no_delete_published() returns trigger
language plpgsql as $$
begin
  if old.status <> 'draft' then
    raise exception 'a published version cannot be deleted; retire it instead' using errcode = '55000';
  end if;
  delete from qa.metrics where version_id = old.id;
  delete from qa.criteria where version_id = old.id and parent_id is not null;
  delete from qa.criteria where version_id = old.id;
  return old;
end $$;
create trigger no_delete_published before delete on qa.framework_versions for each row execute function qa.no_delete_published();

-- Criteria and metrics change only while their version is a draft.
create or replace function qa.assert_draft(p_version uuid) returns void
language plpgsql as $$
declare
  s qa.version_status;
begin
  select status into s from qa.framework_versions where id = p_version;
  if s is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  if s <> 'draft' then
    raise exception 'this version is %, so its criteria and metrics are frozen; start a new version to change them', s using errcode = '55000';
  end if;
end $$;

create or replace function qa.check_criterion() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    perform qa.assert_draft(old.version_id);
    if exists (select 1 from qa.metrics where criterion_id = old.id) or exists (select 1 from qa.criteria where parent_id = old.id) then
      raise exception 'remove the metrics and key indicators under this criterion first' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.version_id <> old.version_id then
    raise exception 'a criterion cannot move to another version' using errcode = '55000';
  end if;
  perform qa.assert_draft(new.version_id);
  select group_id, institution_id into new.group_id, new.institution_id from qa.framework_versions where id = new.version_id;
  if new.parent_id is not null then
    if new.parent_id = new.id or not exists (select 1 from qa.criteria where id = new.parent_id and version_id = new.version_id and parent_id is null) then
      raise exception 'a key indicator goes under a top-level criterion of the same version' using errcode = '55000';
    end if;
    if exists (select 1 from qa.criteria where parent_id = new.id) then
      raise exception 'a criterion with key indicators cannot itself go under another' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
-- Deleting a draft version removes its criteria and metrics; the version check runs first.
create trigger check_criterion before insert or update on qa.criteria for each row execute function qa.check_criterion();
create trigger check_criterion_delete before delete on qa.criteria for each row when (pg_trigger_depth() = 0) execute function qa.check_criterion();

create or replace function qa.check_metric() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    perform qa.assert_draft(old.version_id);
    return old;
  end if;
  select version_id, group_id, institution_id into new.version_id, new.group_id, new.institution_id from qa.criteria where id = new.criterion_id;
  if new.version_id is null then
    raise exception 'criterion not found' using errcode = 'P0002';
  end if;
  if tg_op = 'UPDATE' and new.version_id <> old.version_id then
    raise exception 'a metric cannot move to another version' using errcode = '55000';
  end if;
  perform qa.assert_draft(new.version_id);
  return new;
end $$;
create trigger check_metric before insert or update on qa.metrics for each row execute function qa.check_metric();
create trigger check_metric_delete before delete on qa.metrics for each row when (pg_trigger_depth() = 0) execute function qa.check_metric();

-- Copies a version's criteria (key indicators under their new parents) and metrics into a new
-- draft version.
create or replace function qa.copy_version(p_from uuid, p_label text) returns uuid
language plpgsql as $$
declare
  src qa.framework_versions;
  v_id uuid;
  c record;
  map jsonb := '{}';
  v_new uuid;
begin
  select * into src from qa.framework_versions where id = p_from;
  if src.id is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  insert into qa.framework_versions (framework_id, label, copied_from) values (src.framework_id, p_label, src.id) returning id into v_id;
  for c in select * from qa.criteria where version_id = src.id order by (parent_id is not null), seq, code loop
    insert into qa.criteria (version_id, parent_id, code, title, seq)
    values (v_id, (map ->> c.parent_id::text)::uuid, c.code, c.title, c.seq) returning id into v_new;
    map := map || jsonb_build_object(c.id::text, v_new);
  end loop;
  insert into qa.metrics (criterion_id, code, title, kind, value_type, unit, weightage, description, seq)
  select (map ->> x.criterion_id::text)::uuid, x.code, x.title, x.kind, x.value_type, x.unit, x.weightage, x.description, x.seq
    from qa.metrics x where x.version_id = src.id;
  return v_id;
end $$;
grant execute on function qa.copy_version(uuid, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Metric values

create table qa.metric_values (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  metric_id uuid not null references qa.metrics (id),
  academic_year_id uuid not null,
  -- Set for programme-level frameworks (NBA), null for institution-level ones (NAAC).
  programme_id uuid,
  number_value numeric(14, 2),
  text_value text check (text_value is null or length(text_value) <= 20000),
  bool_value boolean,
  notes text not null default '' check (length(notes) <= 2000),
  status qa.value_status not null default 'draft',
  finalised_by uuid references iam.users (id),
  finalised_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique nulls not distinct (metric_id, institution_id, academic_year_id, programme_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id),
  foreign key (programme_id, institution_id) references acad.programmes (id, institution_id),
  check ((status = 'final') = (finalised_at is not null))
);
create index metric_values_scope_idx on qa.metric_values (institution_id, academic_year_id);

-- The metric must belong to a published framework version this institution may use; the value
-- must fit the metric's type; a final value changes only after it is reopened.
create or replace function qa.check_value() returns trigger
language plpgsql as $$
declare
  m qa.metrics;
  f qa.frameworks;
  s qa.version_status;
begin
  if tg_op = 'DELETE' then
    if old.status = 'final' then
      raise exception 'a final value cannot be removed; reopen it first' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.metric_id <> old.metric_id or new.institution_id <> old.institution_id
       or new.academic_year_id <> old.academic_year_id or new.programme_id is distinct from old.programme_id) then
    raise exception 'a value cannot move to another metric, institution, year or programme' using errcode = '55000';
  end if;
  select * into m from qa.metrics where id = new.metric_id;
  select fw.* into f from qa.frameworks fw join qa.framework_versions v on v.framework_id = fw.id where v.id = m.version_id;
  select status into s from qa.framework_versions where id = m.version_id;
  if f.group_id is distinct from new.group_id or (f.institution_id is not null and f.institution_id <> new.institution_id) then
    raise exception 'this metric belongs to a framework this institution does not use' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' and s <> 'published' then
    raise exception 'values can be recorded only against a published version (this one is %)', s using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and s = 'retired' and not (old.status = 'final' and new.status = 'draft') then
    raise exception 'this version is retired, so its values cannot change' using errcode = '55000';
  end if;
  if f.unit = 'programme' and new.programme_id is null then
    raise exception 'choose the programme: this framework records values per programme' using errcode = '55000';
  end if;
  if f.unit = 'institution' and new.programme_id is not null then
    raise exception 'this framework records values for the whole institution, not per programme' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and old.status = 'final' and new.status = 'final' then
    raise exception 'this value is final; reopen it to change it' using errcode = '55000';
  end if;
  -- Exactly the field the metric's type uses.
  if (m.value_type in ('number', 'percent')) <> (new.number_value is not null)
     or (m.value_type = 'text') <> (new.text_value is not null)
     or (m.value_type = 'yes_no') <> (new.bool_value is not null) then
    raise exception 'give a % value for metric %', replace(m.value_type::text, '_', '/'), m.code using errcode = '22023';
  end if;
  if m.value_type = 'percent' and new.number_value not between 0 and 100 then
    raise exception 'a percentage is from 0 to 100' using errcode = '22023';
  end if;
  if m.value_type = 'text' and length(btrim(new.text_value)) = 0 then
    raise exception 'the description cannot be empty' using errcode = '22023';
  end if;
  if new.status = 'final' and (tg_op = 'INSERT' or old.status = 'draft') then
    new.finalised_at := now();
    new.finalised_by := app.current_user_id();
  elsif new.status = 'draft' then
    new.finalised_at := null;
    new.finalised_by := null;
  end if;
  return new;
end $$;
create trigger check_value before insert or update or delete on qa.metric_values for each row execute function qa.check_value();

-- ---------------------------------------------------------------------------
-- Evidence

create table qa.evidence (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  academic_year_id uuid not null,
  programme_id uuid,
  title text not null check (length(title) between 2 and 300),
  description text not null default '' check (length(description) <= 2000),
  file_id uuid references files.objects (id),
  url text check (url is null or (url ~ '^https://[^\s]+$' and length(url) <= 1000)),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id),
  foreign key (programme_id, institution_id) references acad.programmes (id, institution_id),
  check (file_id is not null or url is not null)
);
create index evidence_scope_idx on qa.evidence (institution_id, academic_year_id);

create table qa.evidence_metrics (
  evidence_id uuid not null references qa.evidence (id) on delete cascade,
  metric_id uuid not null references qa.metrics (id),
  group_id uuid not null,
  institution_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid default app.current_user_id(),
  primary key (evidence_id, metric_id)
);
create index evidence_metrics_metric_idx on qa.evidence_metrics (metric_id);

create or replace function qa.check_evidence() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and (new.institution_id <> old.institution_id or new.academic_year_id <> old.academic_year_id) then
    raise exception 'evidence cannot move to another institution or year' using errcode = '55000';
  end if;
  if new.file_id is not null and not exists (select 1 from files.objects where id = new.file_id and institution_id = new.institution_id) then
    raise exception 'the file belongs to another institution' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_evidence before insert or update on qa.evidence for each row execute function qa.check_evidence();

-- Evidence backing a final value stays until that value is reopened.
create or replace function qa.check_evidence_delete() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from qa.evidence_metrics em join qa.metric_values mv on mv.metric_id = em.metric_id
              where em.evidence_id = old.id and mv.institution_id = old.institution_id and mv.academic_year_id = old.academic_year_id
                and mv.status = 'final' and (old.programme_id is null or mv.programme_id is not distinct from old.programme_id)) then
    raise exception 'this evidence supports a final value; reopen the value first' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger check_evidence_delete before delete on qa.evidence for each row execute function qa.check_evidence_delete();

create or replace function qa.check_evidence_link() returns trigger
language plpgsql as $$
declare
  e qa.evidence;
  f qa.frameworks;
  s qa.version_status;
begin
  select * into e from qa.evidence where id = new.evidence_id;
  select fw.* into f from qa.frameworks fw join qa.framework_versions v on v.framework_id = fw.id join qa.metrics m on m.version_id = v.id where m.id = new.metric_id;
  select v.status into s from qa.framework_versions v join qa.metrics m on m.version_id = v.id where m.id = new.metric_id;
  if f.id is null then
    raise exception 'metric not found' using errcode = 'P0002';
  end if;
  if f.group_id <> e.group_id or (f.institution_id is not null and f.institution_id <> e.institution_id) then
    raise exception 'this metric belongs to a framework this institution does not use' using errcode = '55000';
  end if;
  if s <> 'published' then
    raise exception 'evidence can be linked only to metrics of a published version' using errcode = '55000';
  end if;
  new.group_id := e.group_id;
  new.institution_id := e.institution_id;
  return new;
end $$;
create trigger check_evidence_link before insert on qa.evidence_metrics for each row execute function qa.check_evidence_link();

-- Stores an uploaded evidence file's details. The API checks the permission; this checks that the
-- institution is in the caller's reach, since files.objects is read-only to the app role.
create or replace function qa.add_file(
  p_institution uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_group uuid;
  v_id uuid;
begin
  select group_id into v_group from org.institutions where id = p_institution;
  if v_group is null or not app.can_see(v_group, p_institution) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  insert into files.objects (group_id, institution_id, uploaded_by, original_name, kind, media_type, size_bytes, sha256, storage_key)
  values (v_group, p_institution, app.current_user_id(), p_name, p_kind, p_media_type, p_size, p_sha256, p_key)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function qa.add_file(uuid, text, text, text, bigint, text, text) from public;
grant execute on function qa.add_file(uuid, text, text, text, bigint, text, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Touch, audit, row-level security, grants

do $$
declare t text;
begin
  foreach t in array array['frameworks', 'framework_versions', 'criteria', 'metrics', 'metric_values', 'evidence'] loop
    execute format('create trigger touch before update on qa.%I for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['frameworks', 'framework_versions', 'criteria', 'metrics', 'metric_values', 'evidence', 'evidence_metrics'] loop
    execute format('create trigger audit after insert or update or delete on qa.%I for each row execute function ops.audit_row()', t);
    execute format('alter table qa.%I enable row level security', t);
  end loop;
  -- A shared framework is read by every member of the group and written only at group scope; an
  -- institution's own framework is that institution's alone.
  foreach t in array array['frameworks', 'framework_versions', 'criteria', 'metrics'] loop
    execute format($p$create policy read on qa.%1$I for select
      using (app.is_platform() or (institution_id is null and group_id = any (app.group_ids())) or app.can_see(group_id, institution_id))$p$, t);
    execute format($p$create policy write on qa.%1$I for insert with check (app.can_see(group_id, institution_id))$p$, t);
    execute format($p$create policy change on qa.%1$I for update
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
    execute format($p$create policy remove on qa.%1$I for delete using (app.can_see(group_id, institution_id))$p$, t);
  end loop;
  foreach t in array array['metric_values', 'evidence', 'evidence_metrics'] loop
    execute format($p$create policy rw on qa.%1$I for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

-- Group and institution on versions, criteria, metrics and evidence links come from the parent
-- row (the before-insert triggers fill them before the row-level check runs).
grant select, insert, update, delete on all tables in schema qa to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('qa.framework.manage', 'qa', 'Set up accreditation frameworks, versions, criteria and metrics', false),
  ('qa.data.view', 'qa', 'See accreditation metric values, evidence and readiness', false),
  ('qa.data.manage', 'qa', 'Record accreditation metric values and upload evidence', false),
  ('qa.data.verify', 'qa', 'Finalise and reopen accreditation metric values', false);

with grants (role_code, perms) as (values
  ('super_admin', array['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify']),
  ('group_admin', array['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify']),
  ('institution_admin', array['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify']),
  ('iqac_coordinator', array['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify']),
  ('accreditation_coordinator', array['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify']),
  ('principal', array['qa.data.view', 'qa.data.verify']),
  ('vice_principal', array['qa.data.view']),
  ('hod', array['qa.data.view']),
  ('group_management', array['qa.data.view']),
  ('auditor', array['qa.data.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
