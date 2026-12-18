-- Phase 2 module 4: admissions (ADM-01 to ADM-04).
--
-- An admission cycle admits to one published programme version. Its rules (the inputs an
-- applicant gives, eligibility minimums with category relaxations, and the merit formula) are
-- validated data, frozen once the cycle opens. Seats form a matrix: an open pool any
-- category may take, plus reserved pools per category. Applications move along a fixed
-- path to enrolment, which creates (or links) the student record and the enrolment.

create schema adm;
grant usage on schema adm to ucmaqs_app;

create type adm.cycle_status as enum ('draft', 'open', 'closed');
create type adm.application_status as enum (
  'submitted', 'verified', 'eligible', 'ineligible', 'waitlisted', 'offered', 'accepted', 'declined', 'enrolled', 'rejected', 'withdrawn'
);

alter table stu.number_series drop constraint number_series_kind_check;
alter table stu.number_series add constraint number_series_kind_check check (kind in ('student', 'enrolment', 'application'));

-- Application numbers get an "APP" marker after the college code.
create or replace function stu.next_number(p_group uuid, p_institution uuid, p_kind text) returns text
language plpgsql security definer set search_path = stu, org, app, public as $$
declare
  v_prefix text;
  v_pad int;
  v_n bigint;
begin
  if not (app.is_platform() or p_group = any (app.group_ids()) or current_setting('app.public', true) = 'on') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into stu.number_series (group_id, institution_id, kind, prefix)
  values (p_group, p_institution, p_kind,
          case when p_kind = 'student' then (select upper(code::text) from org.groups where id = p_group)
               when p_kind = 'application' then (select upper(code::text) || '-APP-' from org.institutions where id = p_institution)
               else (select upper(code::text) || '-' from org.institutions where id = p_institution) end)
  on conflict (group_id, institution_id, kind) do nothing;
  update stu.number_series set next_value = next_value + 1
   where group_id = p_group and institution_id is not distinct from p_institution and kind = p_kind
  returning prefix, pad, next_value - 1 into v_prefix, v_pad, v_n;
  return v_prefix || lpad(v_n::text, v_pad, '0');
end $$;

create table adm.cycles (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  batch_id uuid,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,32}$'),
  name text not null check (length(name) between 2 and 200),
  opens_on date not null,
  closes_on date not null,
  accepts_public boolean not null default false,
  notice_version text not null check (length(notice_version) between 1 and 40),
  -- Validated by the API (inputs, eligibility, merit); frozen once the cycle opens.
  rules jsonb not null check (jsonb_typeof(rules) = 'object'),
  status adm.cycle_status not null default 'draft',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (closes_on >= opens_on),
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id),
  foreign key (batch_id, programme_version_id) references acad.batches (id, programme_version_id)
);

-- category_id null = the open pool, which any applicant may take on merit.
create table adm.cycle_seats (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  cycle_id uuid not null,
  category_id uuid,
  seats int not null check (seats between 0 and 100000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique nulls not distinct (cycle_id, category_id),
  foreign key (cycle_id, institution_id) references adm.cycles (id, institution_id) on delete cascade,
  foreign key (category_id, group_id) references stu.reservation_categories (id, group_id)
);

create table adm.applications (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  cycle_id uuid not null,
  application_no citext not null,
  source text not null check (source in ('office', 'public')),
  first_name text not null check (length(first_name) between 1 and 100),
  middle_name text check (middle_name is null or length(middle_name) between 1 and 100),
  last_name text check (last_name is null or length(last_name) between 1 and 100),
  date_of_birth date not null check (date_of_birth > date '1900-01-01'),
  gender stu.gender not null,
  category_id uuid,
  email citext check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  mobile text check (mobile is null or mobile ~ '^\+?[0-9]{10,15}$'),
  aadhaar_enc text,
  aadhaar_hash text,
  aadhaar_last4 text check (aadhaar_last4 is null or aadhaar_last4 ~ '^[0-9]{4}$'),
  -- Values for the cycle's inputs, e.g. {"hsc_percentage": 82.5}.
  inputs jsonb not null default '{}' check (jsonb_typeof(inputs) = 'object'),
  consent_given_by stu.consent_giver not null,
  consent_guardian_name text,
  consent_notice_version text not null,
  status adm.application_status not null default 'submitted',
  status_note text,
  merit_score numeric(10, 4),
  merit_rank int,
  allotted_pool text check (allotted_pool is null or allotted_pool in ('open', 'reserved')),
  allotted_category_id uuid,
  student_id uuid,
  enrolment_id uuid,
  tracking_token_hash text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((consent_given_by = 'guardian') = (consent_guardian_name is not null)),
  check ((aadhaar_enc is null) = (aadhaar_hash is null) and (aadhaar_hash is null) = (aadhaar_last4 is null)),
  unique (institution_id, application_no),
  unique (cycle_id, aadhaar_hash),
  unique (cycle_id, email),
  foreign key (cycle_id, institution_id) references adm.cycles (id, institution_id),
  foreign key (category_id, group_id) references stu.reservation_categories (id, group_id),
  foreign key (allotted_category_id, group_id) references stu.reservation_categories (id, group_id),
  foreign key (student_id, group_id) references stu.students (id, group_id),
  foreign key (enrolment_id) references stu.enrolments (id)
);
create index applications_cycle_idx on adm.applications (cycle_id, status);

create table adm.application_history (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  application_id uuid not null references adm.applications (id),
  from_status adm.application_status,
  to_status adm.application_status not null,
  reason text,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid
);
create index application_history_idx on adm.application_history (application_id, changed_at);

-- ---------------------------------------------------------------------------
-- Rules

-- Once a cycle opens, its rules, programme and notice are fixed; seats may only change while it is not closed.
create or replace function adm.lock_cycle() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' and (new.rules, new.programme_version_id, new.notice_version, new.institution_id)
         is distinct from (old.rules, old.programme_version_id, old.notice_version, old.institution_id) then
      raise exception 'the cycle is %, so its rules and programme can no longer change', old.status using errcode = '55000';
    end if;
    if new.status <> old.status and not (
      (old.status = 'draft' and new.status = 'open') or
      (old.status = 'open' and new.status = 'closed') or
      (old.status = 'closed' and new.status = 'open')
    ) then
      raise exception 'a cycle cannot move from % to %', old.status, new.status using errcode = '55000';
    end if;
  end if;
  if new.status = 'open' and (tg_op = 'INSERT' or old.status <> 'open') and
     (select status from acad.programme_versions where id = new.programme_version_id) <> 'published' then
    raise exception 'a cycle can only open for a published programme version' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger lock_cycle before insert or update on adm.cycles for each row execute function adm.lock_cycle();

create or replace function adm.check_seats() returns trigger
language plpgsql as $$
begin
  if (select status from adm.cycles where id = coalesce(new.cycle_id, old.cycle_id)) = 'closed' then
    raise exception 'the cycle is closed; reopen it to change seats' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger check_seats before insert or update or delete on adm.cycle_seats for each row execute function adm.check_seats();

create or replace function adm.check_application() returns trigger
language plpgsql as $$
declare
  c record;
  v_reason text := nullif(current_setting('app.reason', true), '');
begin
  if tg_op = 'INSERT' then
    select status, opens_on, closes_on into c from adm.cycles where id = new.cycle_id;
    if c.status <> 'open' or current_date not between c.opens_on and c.closes_on then
      raise exception 'this admission cycle is not accepting applications' using errcode = '55000';
    end if;
    if new.status <> 'submitted' then
      raise exception 'a new application starts as submitted' using errcode = '55000';
    end if;
    if new.consent_given_by = 'self' and age(current_date, new.date_of_birth) < interval '18 years' then
      raise exception 'the applicant is under 18, so a parent or guardian must give consent' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.cycle_id, new.institution_id, new.group_id, new.application_no, new.source)
     is distinct from (old.cycle_id, old.institution_id, old.group_id, old.application_no, old.source) then
    raise exception 'cycle and number of an application cannot change' using errcode = '55000';
  end if;
  if old.status not in ('submitted') and (new.inputs, new.category_id, new.date_of_birth)
     is distinct from (old.inputs, old.category_id, old.date_of_birth) then
    raise exception 'marks, category and date of birth can only change before verification' using errcode = '55000';
  end if;
  if new.status <> old.status then
    if not (
      (old.status = 'submitted' and new.status in ('verified', 'rejected', 'withdrawn')) or
      (old.status = 'verified' and new.status in ('eligible', 'ineligible', 'withdrawn')) or
      (old.status = 'eligible' and new.status in ('offered', 'waitlisted', 'withdrawn')) or
      (old.status = 'waitlisted' and new.status in ('offered', 'withdrawn')) or
      (old.status = 'offered' and new.status in ('accepted', 'declined', 'withdrawn')) or
      (old.status = 'accepted' and new.status in ('enrolled', 'withdrawn'))
    ) then
      raise exception 'an application cannot move from % to %', old.status, new.status using errcode = '55000';
    end if;
    if new.status in ('rejected', 'withdrawn', 'declined') and v_reason is null then
      raise exception 'a reason is required to mark an application %', new.status using errcode = '55000';
    end if;
    if new.status = 'enrolled' and new.enrolment_id is null then
      raise exception 'an enrolled application must point to its enrolment' using errcode = '55000';
    end if;
    if new.status in ('offered') and new.allotted_pool is null then
      raise exception 'an offer needs an allotted seat pool' using errcode = '55000';
    end if;
    if new.status in ('declined', 'withdrawn', 'waitlisted') then
      new.allotted_pool := null;
      new.allotted_category_id := null;
    end if;
  end if;
  return new;
end $$;
create trigger check_application before insert or update on adm.applications
  for each row execute function adm.check_application();

create or replace function adm.record_status() returns trigger
language plpgsql security definer set search_path = adm, app, public as $$
begin
  if tg_op = 'INSERT' or new.status <> old.status then
    insert into adm.application_history (group_id, institution_id, application_id, from_status, to_status, reason, changed_by)
    values (new.group_id, new.institution_id, new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
            coalesce(nullif(current_setting('app.reason', true), ''), new.status_note), app.current_user_id());
  end if;
  return null;
end $$;
create trigger record_status after insert or update of status on adm.applications
  for each row execute function adm.record_status();

-- ---------------------------------------------------------------------------
-- Public application form (ADM-04): no session, so these run as the owner and do their own checks.

create or replace function adm.public_cycles() returns table (
  id uuid, code text, name text, institution_name text, programme text, opens_on date, closes_on date,
  notice_version text, rules jsonb, categories jsonb
)
language sql stable security definer set search_path = adm, org, acad, stu, public as $$
  select c.id, c.code::text, c.name, i.name, p.name || ' (' || v.version_label || ')', c.opens_on, c.closes_on, c.notice_version, c.rules,
         coalesce((select jsonb_agg(jsonb_build_object('id', rc.id, 'code', rc.code, 'name', rc.name) order by rc.code)
                     from stu.reservation_categories rc where rc.group_id = c.group_id and rc.status = 'active'), '[]')
    from adm.cycles c
    join org.institutions i on i.id = c.institution_id
    join acad.programme_versions v on v.id = c.programme_version_id
    join acad.programmes p on p.id = v.programme_id
   where c.status = 'open' and c.accepts_public and current_date between c.opens_on and c.closes_on and i.status = 'active'
   order by i.name, c.name
$$;

-- Inserts a public application. Validation of the payload happens in the API before this call;
-- the table's own constraints and triggers check the rest.
create or replace function adm.submit_public_application(p_cycle uuid, p jsonb) returns table (id uuid, application_no text)
language plpgsql security definer set search_path = adm, stu, org, app, public as $$
#variable_conflict use_column
declare
  c record;
  v_no text;
  v_id uuid;
begin
  select cy.group_id, cy.institution_id, cy.accepts_public into c from adm.cycles cy where cy.id = p_cycle;
  if c.group_id is null or not c.accepts_public then
    raise exception 'this admission cycle is not accepting applications' using errcode = '55000';
  end if;
  if (p ->> 'category_id') is not null and not exists (
    select 1 from stu.reservation_categories where id = (p ->> 'category_id')::uuid and group_id = c.group_id and status = 'active'
  ) then
    raise exception 'unknown category' using errcode = '55000';
  end if;
  perform set_config('app.public', 'on', true);
  v_no := stu.next_number(c.group_id, c.institution_id, 'application');
  perform set_config('app.public', 'off', true);
  insert into adm.applications (group_id, institution_id, cycle_id, application_no, source, first_name, middle_name, last_name,
    date_of_birth, gender, category_id, email, mobile, aadhaar_enc, aadhaar_hash, aadhaar_last4, inputs,
    consent_given_by, consent_guardian_name, consent_notice_version, tracking_token_hash)
  values (c.group_id, c.institution_id, p_cycle, v_no, 'public', p ->> 'first_name', p ->> 'middle_name', p ->> 'last_name',
    (p ->> 'date_of_birth')::date, (p ->> 'gender')::stu.gender, (p ->> 'category_id')::uuid, p ->> 'email', p ->> 'mobile',
    p ->> 'aadhaar_enc', p ->> 'aadhaar_hash', p ->> 'aadhaar_last4', coalesce(p -> 'inputs', '{}'),
    (p ->> 'consent_given_by')::stu.consent_giver, p ->> 'consent_guardian_name',
    (select notice_version from adm.cycles where adm.cycles.id = p_cycle), p ->> 'tracking_token_hash')
  returning adm.applications.id into v_id;
  return query select v_id, v_no;
end $$;

-- Status lookup for an applicant who holds the number and the tracking token.
create or replace function adm.public_status(p_no text, p_token_hash text) returns table (
  application_no text, cycle text, institution_name text, status adm.application_status, merit_rank int, updated_at timestamptz
)
language sql stable security definer set search_path = adm, org, public as $$
  select a.application_no::text, c.name, i.name, a.status, a.merit_rank, a.updated_at
    from adm.applications a join adm.cycles c on c.id = a.cycle_id join org.institutions i on i.id = a.institution_id
   where a.application_no = p_no and a.tracking_token_hash = p_token_hash
$$;

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare t text;
begin
  foreach t in array array['cycles', 'cycle_seats'] loop
    execute format('create trigger touch before update on adm.%s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on adm.%s for each row execute function ops.audit_row()', t);
    execute format('alter table adm.%s enable row level security', t);
    execute format($p$create policy %1$s_rw on adm.%1$s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
create trigger touch before update on adm.applications for each row execute function app.touch_row();
create trigger audit after insert or update or delete on adm.applications for each row
  execute function ops.audit_row('aadhaar_enc', 'aadhaar_hash', 'tracking_token_hash');
alter table adm.applications enable row level security;
create policy applications_rw on adm.applications for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table adm.application_history enable row level security;
create policy application_history_read on adm.application_history for select using (app.can_see(group_id, institution_id));

grant select, insert, update on adm.cycles, adm.cycle_seats, adm.applications to ucmaqs_app;
grant delete on adm.cycle_seats to ucmaqs_app;
grant select on adm.application_history to ucmaqs_app;
grant execute on function adm.public_cycles(), adm.submit_public_application(uuid, jsonb), adm.public_status(text, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('adm.cycle.view',          'adm', 'View admission cycles, seat matrices and merit lists', false),
  ('adm.cycle.manage',        'adm', 'Create admission cycles, set rules and seats, open and close them', false),
  ('adm.application.view',    'adm', 'View applications', false),
  ('adm.application.manage',  'adm', 'Enter, verify, reject or withdraw applications and record acceptance', false),
  ('adm.merit.run',           'adm', 'Generate merit lists and allot seats', true),
  ('adm.application.enrol',   'adm', 'Turn an accepted application into a student record and enrolment', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'adm';

with grants (role_code, perms) as (values
  ('group_admin', array['adm.cycle.view','adm.cycle.manage','adm.application.view','adm.application.manage','adm.merit.run','adm.application.enrol']),
  ('group_management', array['adm.cycle.view','adm.application.view']),
  ('institution_admin', array['adm.cycle.view','adm.cycle.manage','adm.application.view','adm.application.manage','adm.merit.run','adm.application.enrol']),
  ('principal', array['adm.cycle.view','adm.application.view','adm.merit.run']),
  ('vice_principal', array['adm.cycle.view','adm.application.view']),
  ('admission_officer', array['adm.cycle.view','adm.cycle.manage','adm.application.view','adm.application.manage','adm.application.enrol'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
