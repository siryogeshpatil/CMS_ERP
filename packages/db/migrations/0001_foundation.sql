-- 0001 Foundation: helper functions, request context, audit log,
-- organisation masters, identity and access control.
-- Runs as ucmaqs_owner. The API connects as ucmaqs_app, which is subject to RLS.

create schema if not exists app;
create schema if not exists org;
create schema if not exists iam;
create schema if not exists ops;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Time-ordered, non-guessable UUID (RFC 9562 version 7).
create or replace function app.uuid_v7() returns uuid
language plpgsql volatile as $$
declare
  ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  b bytea := gen_random_bytes(16);
begin
  b := set_byte(b, 0, ((ms >> 40) & 255)::int);
  b := set_byte(b, 1, ((ms >> 32) & 255)::int);
  b := set_byte(b, 2, ((ms >> 24) & 255)::int);
  b := set_byte(b, 3, ((ms >> 16) & 255)::int);
  b := set_byte(b, 4, ((ms >> 8) & 255)::int);
  b := set_byte(b, 5, (ms & 255)::int);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);  -- version 7
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);  -- variant 10
  return encode(b, 'hex')::uuid;
end $$;

-- Request context, set per transaction by the API with SET LOCAL / set_config(..., true).
create or replace function app.setting_uuid_array(name text) returns uuid[]
language sql stable as $$
  select coalesce(nullif(current_setting(name, true), ''), '{}')::uuid[]
$$;

create or replace function app.current_user_id() returns uuid
language sql stable as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create or replace function app.is_platform() returns boolean
language sql stable as $$ select coalesce(current_setting('app.platform', true), '') = 'on' $$;

-- Groups the user belongs to at any level (can read group-level masters).
create or replace function app.group_ids() returns uuid[]
language sql stable as $$ select app.setting_uuid_array('app.group_ids') $$;

-- Groups where the user holds a group-wide scope (sees every institution in it).
create or replace function app.full_group_ids() returns uuid[]
language sql stable as $$ select app.setting_uuid_array('app.full_group_ids') $$;

-- Institutions the user was given explicitly (institution, campus or narrower scopes).
create or replace function app.institution_ids() returns uuid[]
language sql stable as $$ select app.setting_uuid_array('app.institution_ids') $$;

-- True when the current context may see a row owned by (group, institution).
create or replace function app.can_see(row_group uuid, row_institution uuid) returns boolean
language sql stable as $$
  select app.is_platform()
      or row_group = any (app.full_group_ids())
      or (row_institution is not null and row_institution = any (app.institution_ids()))
$$;

-- Keeps updated_at, updated_by and the optimistic-lock version current.
create or replace function app.touch_row() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(app.current_user_id(), new.updated_by);
  new.version := old.version + 1;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Audit log: append-only, partitioned by month, hash-chained
-- ---------------------------------------------------------------------------

create table ops.audit_logs (
  id uuid not null default app.uuid_v7(),
  at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  group_id uuid,
  institution_id uuid,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before jsonb,
  after jsonb,
  reason text,
  request_id text,
  ip text,
  prev_hash text not null,
  hash text not null,
  primary key (id, at)
) partition by range (at);

create index audit_logs_entity_idx on ops.audit_logs (entity_type, entity_id, at desc);
create index audit_logs_actor_idx on ops.audit_logs (actor_id, at desc);
create index audit_logs_institution_idx on ops.audit_logs (institution_id, at desc);

create table ops.audit_logs_default partition of ops.audit_logs default;

create or replace function ops.ensure_audit_partition(month_start date) returns void
language plpgsql as $$
declare
  m date := date_trunc('month', month_start)::date;
  part text := format('audit_logs_%s', to_char(m, 'YYYY_MM'));
begin
  if not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'ops' and c.relname = part) then
    execute format('create table ops.%I partition of ops.audit_logs for values from (%L) to (%L)',
                   part, m, (m + interval '1 month')::date);
  end if;
end $$;

select ops.ensure_audit_partition((date_trunc('month', now()) + make_interval(months => i))::date)
from generate_series(0, 2) as i;

-- Single-row head of the hash chain; updating it serialises audit writers.
create table ops.audit_chain_head (
  id boolean primary key default true check (id),
  last_hash text not null
);
insert into ops.audit_chain_head values (true, repeat('0', 64));

-- Hash of one audit entry, independent of session settings such as TimeZone.
create or replace function ops.audit_hash(p_prev text, p_at timestamptz, p_actor uuid, p_action text,
                                          p_entity_type text, p_entity_id uuid, p_before jsonb, p_after jsonb,
                                          p_reason text) returns text
language sql immutable as $$
  select encode(digest(concat_ws('|', p_prev, to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
                                 p_actor::text, p_action, p_entity_type, p_entity_id::text,
                                 p_before::text, p_after::text, p_reason), 'sha256'), 'hex')
$$;

-- Walks the chain in order. Returns the first entry whose hash or link is wrong, or no rows if intact.
create or replace function ops.verify_audit_chain()
returns table (broken_id uuid, broken_at timestamptz, problem text)
language plpgsql stable security definer set search_path = ops, app, public as $$
declare
  r record;
  v_prev text := repeat('0', 64);
begin
  for r in select * from ops.audit_logs order by at, id loop
    if r.prev_hash <> v_prev then
      return query select r.id, r.at, 'link to previous entry does not match'::text; return;
    end if;
    if r.hash <> ops.audit_hash(r.prev_hash, r.at, r.actor_id, r.action, r.entity_type, r.entity_id,
                                r.before, r.after, r.reason) then
      return query select r.id, r.at, 'entry content does not match its hash'::text; return;
    end if;
    v_prev := r.hash;
  end loop;
end $$;

create or replace function ops.write_audit(
  p_action text, p_entity_type text, p_entity_id uuid,
  p_group_id uuid, p_institution_id uuid,
  p_before jsonb, p_after jsonb, p_reason text default null
) returns void
language plpgsql security definer set search_path = ops, app, public as $$
declare
  v_prev text;
  v_at timestamptz;
  v_actor uuid := app.current_user_id();
  v_reason text := coalesce(p_reason, nullif(current_setting('app.reason', true), ''));
  v_request text := nullif(current_setting('app.request_id', true), '');
  v_ip text := nullif(current_setting('app.ip', true), '');
  v_hash text;
begin
  select last_hash into v_prev from ops.audit_chain_head where id for update;
  v_at := clock_timestamp(); -- taken after the lock so chain order equals time order
  v_hash := ops.audit_hash(v_prev, v_at, v_actor, p_action, p_entity_type, p_entity_id, p_before, p_after, v_reason);
  insert into ops.audit_logs (at, actor_id, group_id, institution_id, action, entity_type, entity_id,
                              before, after, reason, request_id, ip, prev_hash, hash)
  values (v_at, v_actor, p_group_id, p_institution_id, p_action, p_entity_type, p_entity_id,
          p_before, p_after, v_reason, v_request, v_ip, v_prev, v_hash);
  update ops.audit_chain_head set last_hash = v_hash where id;
end $$;

-- Row trigger for audited tables. TG_ARGV lists columns never written to the log (secrets).
create or replace function ops.audit_row() returns trigger
language plpgsql security definer set search_path = ops, app, public as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_row jsonb;
  k text;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after := to_jsonb(new); end if;
  foreach k in array coalesce(tg_argv, '{}'::text[]) loop
    v_before := v_before - k;
    v_after := v_after - k;
  end loop;
  if tg_op = 'UPDATE' and v_before - 'updated_at' - 'version' = v_after - 'updated_at' - 'version' then
    return null; -- nothing meaningful changed
  end if;
  v_row := coalesce(v_after, v_before);
  perform ops.write_audit(
    lower(tg_op), tg_table_schema || '.' || tg_table_name, (v_row ->> 'id')::uuid,
    (v_row ->> 'group_id')::uuid,
    coalesce((v_row ->> 'institution_id')::uuid,
             case when tg_table_schema || '.' || tg_table_name = 'org.institutions' then (v_row ->> 'id')::uuid end),
    v_before, v_after);
  return null;
end $$;

create or replace function ops.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'audit log is append-only' using errcode = '42501';
end $$;

create trigger audit_logs_append_only before update or delete on ops.audit_logs
  for each row execute function ops.forbid_change();

-- Application events that are not row changes (sign-in, export, permission denied).
create or replace function ops.log_event(p_action text, p_entity_type text, p_entity_id uuid,
                                         p_details jsonb default null, p_reason text default null)
returns void
language sql security definer set search_path = ops, app, public as $$
  select ops.write_audit(p_action, p_entity_type, p_entity_id,
                         nullif(p_details ->> 'groupId', '')::uuid,
                         nullif(p_details ->> 'institutionId', '')::uuid,
                         null, p_details, p_reason)
$$;

-- ---------------------------------------------------------------------------
-- Organisation masters
-- ---------------------------------------------------------------------------

create type org.record_status as enum ('active', 'inactive');
create type org.authority_type as enum ('university', 'board', 'awarding_authority', 'certification_authority',
                                        'professional_body', 'industry_partner');
create type org.affiliation_status as enum ('applied', 'active', 'expired', 'withdrawn', 'cancelled');

create table org.groups (
  id uuid primary key default app.uuid_v7(),
  code citext not null unique check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
  name text not null check (length(name) between 2 and 200),
  settings jsonb not null default '{}',
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz
);

create table org.institutions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
  name text not null check (length(name) between 2 and 200),
  institution_type text not null default 'college',
  aishe_code text,
  address jsonb not null default '{}',
  timezone text not null default 'Asia/Kolkata',
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique (group_id, code),
  unique (id, group_id)
);

create table org.campuses (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name text not null check (length(name) between 2 and 200),
  address jsonb not null default '{}',
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table org.departments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  campus_id uuid,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name text not null check (length(name) between 2 and 200),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (campus_id, institution_id) references org.campuses (id, institution_id)
);

-- Universities, boards and other bodies. group_id null = platform-wide master visible to all groups.
create table org.awarding_authorities (
  id uuid primary key default app.uuid_v7(),
  group_id uuid references org.groups (id),
  authority_type org.authority_type not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
  name text not null check (length(name) between 2 and 300),
  state text,
  website text,
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique nulls not distinct (group_id, code)
);

create table org.affiliations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  authority_id uuid not null references org.awarding_authorities (id),
  -- Which programmes the affiliation covers; ALL until programme masters exist (Phase 2).
  coverage_code text not null default 'ALL' check (coverage_code ~ '^[A-Z0-9_-]{1,32}$'),
  affiliation_no text not null check (length(affiliation_no) between 1 and 100),
  approval_ref text,
  registration_no text,
  valid_from date not null,
  valid_to date,
  sanctioned_intake int check (sanctioned_intake is null or sanctioned_intake >= 0),
  status org.affiliation_status not null default 'active',
  notes text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  check (valid_to is null or valid_to >= valid_from),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  -- No two live affiliations with the same body for the same coverage may overlap in time.
  exclude using gist (
    institution_id with =, authority_id with =, coverage_code with =,
    daterange(valid_from, coalesce(valid_to, 'infinity'::date), '[]') with &&
  ) where (deleted_at is null and status in ('applied', 'active'))
);

create index institutions_group_idx on org.institutions (group_id);
create index campuses_institution_idx on org.campuses (institution_id);
create index departments_institution_idx on org.departments (institution_id);
create index departments_campus_idx on org.departments (campus_id);
create index authorities_group_idx on org.awarding_authorities (group_id);
create index affiliations_institution_idx on org.affiliations (institution_id, valid_to);
create index affiliations_authority_idx on org.affiliations (authority_id);

-- ---------------------------------------------------------------------------
-- Identity and access
-- ---------------------------------------------------------------------------

create type iam.user_status as enum ('active', 'disabled');
create type iam.scope_type as enum ('platform', 'group', 'institution', 'campus', 'department',
                                    'programme', 'subject_offering', 'student_set', 'self');

-- Users are platform identities: one person may work in several groups.
create table iam.users (
  id uuid primary key default app.uuid_v7(),
  email citext not null unique check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  mobile text unique check (mobile is null or mobile ~ '^\+?[0-9]{10,15}$'),
  display_name text not null check (length(display_name) between 1 and 200),
  password_hash text not null,
  status iam.user_status not null default 'active',
  failed_attempts int not null default 0,
  locked_until timestamptz,
  mfa_enabled boolean not null default false,
  mfa_secret_enc text,
  mfa_pending_secret_enc text,
  password_changed_at timestamptz not null default now(),
  last_login_at timestamptz,
  valid_until timestamptz,
  person_type text,
  person_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1
);

create table iam.permissions (
  code text primary key check (code ~ '^[a-z_]+(\.[a-z_]+){2}$'),
  module text not null,
  description text not null,
  -- Permissions that require recent MFA verification on the session.
  requires_mfa boolean not null default false
);

create table iam.roles (
  id uuid primary key default app.uuid_v7(),
  group_id uuid references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,48}$'),
  name text not null,
  description text,
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  deleted_at timestamptz,
  unique nulls not distinct (group_id, code)
);

create table iam.role_permissions (
  role_id uuid not null references iam.roles (id) on delete cascade,
  permission_code text not null references iam.permissions (code),
  primary key (role_id, permission_code)
);

create table iam.user_role_assignments (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references iam.users (id),
  role_id uuid not null references iam.roles (id),
  scope_type iam.scope_type not null,
  scope_id uuid,
  group_id uuid references org.groups (id),
  institution_id uuid references org.institutions (id),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((scope_type = 'platform') = (group_id is null)),
  check (scope_type in ('platform', 'group') or institution_id is not null),
  check (scope_type in ('platform', 'group', 'institution', 'self') or scope_id is not null)
);

create index ura_user_idx on iam.user_role_assignments (user_id) where revoked_at is null;
create index ura_institution_idx on iam.user_role_assignments (institution_id);

create table iam.sessions (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references iam.users (id),
  token_hash text not null unique,
  csrf_hash text not null,
  mfa_verified_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  absolute_expires_at timestamptz not null,
  revoked_at timestamptz
);
create index sessions_user_idx on iam.sessions (user_id) where revoked_at is null;

-- One-time tokens: password reset and the MFA step of sign-in.
create table iam.one_time_tokens (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references iam.users (id),
  purpose text not null check (purpose in ('password_reset', 'mfa_login')),
  token_hash text not null unique,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Triggers: updated_at/version and audit
-- ---------------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['org.groups', 'org.institutions', 'org.campuses', 'org.departments',
                           'org.awarding_authorities', 'org.affiliations', 'iam.roles',
                           'iam.user_role_assignments', 'iam.users'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['org.groups', 'org.institutions', 'org.campuses', 'org.departments',
                           'org.awarding_authorities', 'org.affiliations', 'iam.roles',
                           'iam.user_role_assignments'] loop
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
  end loop;
end $$;

-- Users: never log password hashes, MFA secrets or counters that change on every sign-in.
create trigger audit after insert or update or delete on iam.users for each row
  execute function ops.audit_row('password_hash', 'mfa_secret_enc', 'mfa_pending_secret_enc',
                                 'failed_attempts', 'last_login_at', 'locked_until');

create trigger role_permissions_audit after insert or delete on iam.role_permissions
  for each row execute function ops.audit_row();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table org.groups enable row level security;
alter table org.institutions enable row level security;
alter table org.campuses enable row level security;
alter table org.departments enable row level security;
alter table org.awarding_authorities enable row level security;
alter table org.affiliations enable row level security;
alter table iam.roles enable row level security;
alter table iam.role_permissions enable row level security;
alter table iam.user_role_assignments enable row level security;
alter table ops.audit_logs enable row level security;

create policy groups_read on org.groups for select
  using (app.is_platform() or id = any (app.group_ids()));
create policy groups_insert on org.groups for insert with check (app.is_platform());
create policy groups_update on org.groups for update
  using (app.is_platform() or id = any (app.full_group_ids()))
  with check (app.is_platform() or id = any (app.full_group_ids()));

create policy institutions_rw on org.institutions for all
  using (app.can_see(group_id, id)) with check (app.can_see(group_id, id));

create policy campuses_rw on org.campuses for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

create policy departments_rw on org.departments for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

create policy affiliations_rw on org.affiliations for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

create policy authorities_read on org.awarding_authorities for select
  using (group_id is null or app.is_platform() or group_id = any (app.group_ids()));
create policy authorities_write on org.awarding_authorities for insert
  with check (app.is_platform() or (group_id is not null and group_id = any (app.full_group_ids())));
create policy authorities_update on org.awarding_authorities for update
  using (app.is_platform() or (group_id is not null and group_id = any (app.full_group_ids())))
  with check (app.is_platform() or (group_id is not null and group_id = any (app.full_group_ids())));

create policy roles_read on iam.roles for select
  using (group_id is null or app.is_platform() or group_id = any (app.group_ids())
         or exists (select 1 from iam.user_role_assignments a
                    where a.role_id = roles.id and a.user_id = app.current_user_id()));
create policy roles_write on iam.roles for insert
  with check (app.is_platform() or (group_id is not null and group_id = any (app.full_group_ids())));
create policy roles_update on iam.roles for update
  using (app.is_platform() or (not is_system and group_id = any (app.full_group_ids())));

create policy role_permissions_read on iam.role_permissions for select using (true);
create policy role_permissions_write on iam.role_permissions for all
  using (app.is_platform() or exists (select 1 from iam.roles r where r.id = role_id
                                       and not r.is_system and r.group_id = any (app.full_group_ids())))
  with check (app.is_platform() or exists (select 1 from iam.roles r where r.id = role_id
                                       and not r.is_system and r.group_id = any (app.full_group_ids())));

create policy ura_read on iam.user_role_assignments for select
  using (user_id = app.current_user_id()
         or app.is_platform()
         or group_id = any (app.full_group_ids())
         or (institution_id is not null and institution_id = any (app.institution_ids())));
create policy ura_write on iam.user_role_assignments for insert
  with check (app.is_platform()
              or (group_id = any (app.full_group_ids()))
              or (institution_id is not null and institution_id = any (app.institution_ids())));
create policy ura_update on iam.user_role_assignments for update
  using (app.is_platform()
         or (group_id = any (app.full_group_ids()))
         or (institution_id is not null and institution_id = any (app.institution_ids())));

create policy audit_read on ops.audit_logs for select
  using (app.is_platform()
         or group_id = any (app.full_group_ids())
         or (institution_id is not null and institution_id = any (app.institution_ids())));

-- ---------------------------------------------------------------------------
-- Grants for the application role (no deletes on org masters: soft delete only)
-- ---------------------------------------------------------------------------

grant usage on schema app, org, iam, ops to ucmaqs_app;
grant execute on all functions in schema app to ucmaqs_app;
grant execute on function ops.log_event(text, text, uuid, jsonb, text) to ucmaqs_app;
grant execute on function ops.verify_audit_chain() to ucmaqs_app;
revoke execute on function ops.verify_audit_chain() from public;
revoke execute on function ops.write_audit(text, text, uuid, uuid, uuid, jsonb, jsonb, text) from public;
grant select, insert, update on all tables in schema org to ucmaqs_app;
grant select, insert, update on iam.users, iam.roles, iam.user_role_assignments, iam.sessions,
  iam.one_time_tokens to ucmaqs_app;
grant select on iam.permissions to ucmaqs_app;
grant select, insert, delete on iam.role_permissions to ucmaqs_app;
grant select on ops.audit_logs to ucmaqs_app;
