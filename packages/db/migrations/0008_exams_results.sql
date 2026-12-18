-- Module 6: assessment schemes, marks with an approval chain, and results (EXM-01, EXM-02, EXM-06
-- marks entry, IAS-01, IAS-02, EVL-02, EVL-03, RES-01, RES-02).
--
-- Exam types are group configuration, each feeding one passing head of the regulation
-- (for example "internal" or "external"). An assessment scheme, per programme version, subject
-- and academic year, lists the components and how each head is worked out from them. Marks
-- are entered per component and batch on a mark sheet that moves through submit, review and
-- approval; every change is kept with its reason. Results apply the student's regulation
-- version and are frozen when published; a correction is a new revision.

create schema exm;
grant usage on schema exm to ucmaqs_app;

create type exm.exam_mode as enum ('offline', 'online');
create type exm.scheme_status as enum ('draft', 'approved', 'retired');
create type exm.sheet_status as enum ('open', 'submitted', 'reviewed', 'approved');
create type exm.attendance as enum ('present', 'absent', 'exempt');
create type exm.run_status as enum ('draft', 'published', 'superseded');
create type exm.result_status as enum ('pass', 'atkt', 'fail', 'withheld');

-- ---------------------------------------------------------------------------
-- Configuration

create table exm.exam_types (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,24}$'),
  name text not null check (length(name) between 2 and 100),
  -- The regulation's passing head these marks count towards.
  head text not null check (head ~ '^[a-z][a-z0-9_]{0,30}$'),
  mode exm.exam_mode not null default 'offline',
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (group_id, code)
);

-- EVL-02: the approval chain per institution. Review (HOD) can be switched off; approval
-- (examination controller) always applies.
create table exm.settings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null unique,
  review_required boolean not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

-- ---------------------------------------------------------------------------
-- Assessment schemes (IAS-01, IAS-02)

create table exm.schemes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  subject_id uuid not null,
  academic_year_id uuid not null,
  -- {"internal": {"formula": "best_n", "n": 2, "outOf": 30}, "external": {"formula": "sum", "outOf": 70}}
  heads jsonb not null check (jsonb_typeof(heads) = 'object'),
  status exm.scheme_status not null default 'draft',
  approved_by uuid references iam.users (id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);
create unique index schemes_one_live on exm.schemes (programme_version_id, subject_id, academic_year_id) where status <> 'retired';

create table exm.scheme_components (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  scheme_id uuid not null,
  exam_type_id uuid not null references exm.exam_types (id),
  seq int not null check (seq between 1 and 50),
  name text not null check (length(name) between 2 and 100),
  max_marks numeric(6, 2) not null check (max_marks > 0 and max_marks <= 1000),
  -- Used by the "weighted" formula: weights of a head's components add up to 100.
  weight numeric(5, 2) check (weight is null or (weight > 0 and weight <= 100)),
  scheduled_on date,
  evaluator_user_id uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (scheme_id, seq),
  unique (id, institution_id),
  foreign key (scheme_id, institution_id) references exm.schemes (id, institution_id) on delete cascade
);

create or replace function exm.check_scheme() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
       where cs.subject_id = new.subject_id and pp.programme_version_id = new.programme_version_id
    ) then
      raise exception 'the subject is not in this programme version''s curriculum' using errcode = '55000';
    end if;
    new.status := 'draft';
    return new;
  end if;
  if (new.programme_version_id, new.subject_id, new.academic_year_id) is distinct from (old.programme_version_id, old.subject_id, old.academic_year_id) then
    raise exception 'a scheme''s programme, subject and year cannot change' using errcode = '55000';
  end if;
  if old.status <> 'draft' and new.heads is distinct from old.heads then
    raise exception 'an approved scheme cannot change; retire it and create a new one' using errcode = '55000';
  end if;
  if old.status = 'retired' or (old.status = 'approved' and new.status = 'draft') then
    raise exception 'a scheme cannot go from % to %', old.status, new.status using errcode = '55000';
  end if;
  if new.status = 'approved' and old.status = 'draft' then
    if not exists (select 1 from exm.scheme_components where scheme_id = new.id) then
      raise exception 'add the scheme''s components before approving it' using errcode = '55000';
    end if;
    new.approved_by := app.current_user_id();
    new.approved_at := now();
  end if;
  return new;
end $$;
create trigger check_scheme before insert or update on exm.schemes for each row execute function exm.check_scheme();

create or replace function exm.check_component() returns trigger
language plpgsql as $$
declare
  s record;
  v_scheme uuid := coalesce(new.scheme_id, old.scheme_id);
begin
  select status, group_id into s from exm.schemes where id = v_scheme;
  -- Name, date and evaluator may still change on an approved scheme; marks-related values may not.
  if s.status <> 'draft' and (tg_op <> 'UPDATE' or (new.exam_type_id, new.max_marks, new.weight, new.seq)
       is distinct from (old.exam_type_id, old.max_marks, old.weight, old.seq)) then
    raise exception 'the scheme is % ; its components are fixed', s.status using errcode = '55000';
  end if;
  if tg_op <> 'DELETE' and not exists (select 1 from exm.exam_types where id = new.exam_type_id and group_id = s.group_id) then
    raise exception 'unknown exam type' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger check_component before insert or update or delete on exm.scheme_components
  for each row execute function exm.check_component();

-- ---------------------------------------------------------------------------
-- Mark sheets and marks (EVL-02, EVL-03)

create table exm.mark_sheets (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  component_id uuid not null,
  batch_id uuid not null,
  status exm.sheet_status not null default 'open',
  submitted_by uuid references iam.users (id),
  submitted_at timestamptz,
  reviewed_by uuid references iam.users (id),
  reviewed_at timestamptz,
  approved_by uuid references iam.users (id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (component_id, batch_id),
  unique (id, institution_id),
  foreign key (component_id, institution_id) references exm.scheme_components (id, institution_id),
  foreign key (batch_id, institution_id) references acad.batches (id, institution_id)
);

create or replace function exm.check_sheet() returns trigger
language plpgsql as $$
declare
  v_me uuid := app.current_user_id();
  v_reason text := nullif(current_setting('app.reason', true), '');
  v_review boolean;
begin
  if tg_op = 'INSERT' then
    if (select s.status from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = new.component_id) <> 'approved' then
      raise exception 'marks can only be entered once the assessment scheme is approved' using errcode = '55000';
    end if;
    new.status := 'open';
    return new;
  end if;
  if (new.component_id, new.batch_id) is distinct from (old.component_id, old.batch_id) then
    raise exception 'a mark sheet cannot move' using errcode = '55000';
  end if;
  if new.status = old.status then
    return new;
  end if;
  select coalesce((select review_required from exm.settings where institution_id = new.institution_id), true) into v_review;
  if old.status = 'open' and new.status = 'submitted' then
    if exists (
      select 1 from stu.enrolments e
       where e.batch_id = new.batch_id and e.status in ('admitted', 'active', 'detained')
         and not exists (select 1 from exm.marks m where m.sheet_id = new.id and m.enrolment_id = e.id)
    ) then
      raise exception 'every student in the batch needs marks or an absent or exempt entry before submitting' using errcode = '55000';
    end if;
    new.submitted_by := v_me;
    new.submitted_at := now();
  elsif old.status = 'submitted' and new.status = 'reviewed' and v_review then
    if v_me = old.submitted_by then
      raise exception 'the person who submitted the marks cannot review them' using errcode = '55000';
    end if;
    new.reviewed_by := v_me;
    new.reviewed_at := now();
  elsif (old.status = 'reviewed' or (old.status = 'submitted' and not v_review)) and new.status = 'approved' then
    if v_me = old.submitted_by or v_me = old.reviewed_by then
      raise exception 'approval must come from someone who did not submit or review the marks' using errcode = '55000';
    end if;
    new.approved_by := v_me;
    new.approved_at := now();
  elsif new.status = 'open' then
    -- Sending back or reopening for a correction always needs a reason.
    if v_reason is null then
      raise exception 'a reason is required to send marks back' using errcode = '55000';
    end if;
    new.submitted_by := null; new.submitted_at := null;
    new.reviewed_by := null; new.reviewed_at := null;
    new.approved_by := null; new.approved_at := null;
  else
    raise exception 'marks cannot go from % to %', old.status, new.status using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_sheet before insert or update on exm.mark_sheets for each row execute function exm.check_sheet();

create table exm.marks (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  sheet_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  attendance exm.attendance not null default 'present',
  marks numeric(6, 2),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (sheet_id, enrolment_id),
  check ((attendance = 'present') = (marks is not null)),
  check (marks is null or marks >= 0),
  foreign key (sheet_id, institution_id) references exm.mark_sheets (id, institution_id)
);

create or replace function exm.check_mark() returns trigger
language plpgsql as $$
declare
  sh record;
begin
  select ms.status, ms.batch_id, c.max_marks into sh
    from exm.mark_sheets ms join exm.scheme_components c on c.id = ms.component_id where ms.id = new.sheet_id;
  if sh.status <> 'open' then
    raise exception 'the marks are % ; send them back to change them', sh.status using errcode = '55000';
  end if;
  if new.marks > sh.max_marks then
    raise exception 'marks cannot exceed the maximum of %', sh.max_marks using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.sheet_id, new.enrolment_id) is distinct from (old.sheet_id, old.enrolment_id) then
    raise exception 'a mark cannot move' using errcode = '55000';
  end if;
  if not exists (select 1 from stu.enrolments where id = new.enrolment_id and batch_id = sh.batch_id) then
    raise exception 'the student is not in this batch' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_mark before insert or update on exm.marks for each row execute function exm.check_mark();

-- EVL-03: previous value, new value, who, when, why and where the sheet stood.
create table exm.mark_history (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  mark_id uuid not null references exm.marks (id),
  old_marks numeric(6, 2),
  new_marks numeric(6, 2),
  old_attendance exm.attendance,
  new_attendance exm.attendance not null,
  reason text,
  changed_by uuid,
  changed_at timestamptz not null default clock_timestamp()
);
create index mark_history_mark_idx on exm.mark_history (mark_id, changed_at);

create or replace function exm.record_mark() returns trigger
language plpgsql security definer set search_path = exm, app, public as $$
begin
  if tg_op = 'UPDATE' and (new.marks, new.attendance) is not distinct from (old.marks, old.attendance) then
    return null;
  end if;
  insert into exm.mark_history (group_id, institution_id, mark_id, old_marks, new_marks, old_attendance, new_attendance, reason, changed_by)
  values (new.group_id, new.institution_id, new.id,
          case when tg_op = 'UPDATE' then old.marks end, new.marks,
          case when tg_op = 'UPDATE' then old.attendance end, new.attendance,
          nullif(current_setting('app.reason', true), ''), app.current_user_id());
  return null;
end $$;
create trigger record_mark after insert or update on exm.marks for each row execute function exm.record_mark();

-- ---------------------------------------------------------------------------
-- Results (RES-01, RES-02)

create table exm.result_runs (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  batch_id uuid not null,
  period_seq int not null check (period_seq between 1 and 40),
  academic_year_id uuid not null,
  revision int not null default 1 check (revision >= 1),
  status exm.run_status not null default 'draft',
  computed_at timestamptz,
  published_by uuid references iam.users (id),
  published_at timestamptz,
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (batch_id, period_seq, revision),
  unique (id, institution_id),
  foreign key (batch_id, institution_id) references acad.batches (id, institution_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);
create unique index result_runs_one_draft on exm.result_runs (batch_id, period_seq) where status = 'draft';

create table exm.results (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  run_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  status exm.result_status not null,
  sgpa numeric(5, 3),
  cgpa numeric(5, 3),
  credits_attempted numeric(7, 2) not null,
  credits_earned numeric(7, 2) not null,
  backlogs int not null,
  -- Per subject: heads, totals, grace, grade, points, pass. Frozen with the run.
  subjects jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (run_id, enrolment_id),
  foreign key (run_id, institution_id) references exm.result_runs (id, institution_id) on delete cascade
);

create or replace function exm.check_run() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';
    return new;
  end if;
  if (new.batch_id, new.period_seq, new.revision, new.academic_year_id) is distinct from (old.batch_id, old.period_seq, old.revision, old.academic_year_id) then
    raise exception 'a result run cannot move' using errcode = '55000';
  end if;
  if old.status = 'superseded' or (old.status = 'published' and new.status not in ('published', 'superseded')) then
    raise exception 'a published result is frozen; revise it instead' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'published' then
    if not exists (select 1 from exm.results where run_id = new.id) then
      raise exception 'compute the results before publishing' using errcode = '55000';
    end if;
    new.published_by := app.current_user_id();
    new.published_at := now();
  end if;
  return new;
end $$;
create trigger check_run before insert or update on exm.result_runs for each row execute function exm.check_run();

-- Results of a published run never change; recomputing a draft replaces its rows.
create or replace function exm.freeze_results() returns trigger
language plpgsql as $$
begin
  if (select status from exm.result_runs where id = coalesce(new.run_id, old.run_id)) <> 'draft' then
    raise exception 'published results are frozen' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger freeze_results before insert or update or delete on exm.results for each row execute function exm.freeze_results();

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare t text;
begin
  foreach t in array array['exm.settings', 'exm.schemes', 'exm.scheme_components', 'exm.mark_sheets', 'exm.marks', 'exm.result_runs'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format($p$create policy rw on %s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
create trigger audit after insert or delete on exm.results for each row execute function ops.audit_row();
alter table exm.results enable row level security;
create policy rw on exm.results for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table exm.mark_history enable row level security;
create policy read on exm.mark_history for select using (app.can_see(group_id, institution_id));

create trigger touch before update on exm.exam_types for each row execute function app.touch_row();
create trigger audit after insert or update or delete on exm.exam_types for each row execute function ops.audit_row();
alter table exm.exam_types enable row level security;
create policy exam_types_read on exm.exam_types for select using (app.is_platform() or group_id = any (app.group_ids()));
create policy exam_types_insert on exm.exam_types for insert with check (app.can_see(group_id, null));
create policy exam_types_update on exm.exam_types for update using (app.can_see(group_id, null)) with check (app.can_see(group_id, null));

grant select, insert, update on exm.exam_types, exm.settings, exm.schemes, exm.scheme_components, exm.mark_sheets, exm.marks,
  exm.result_runs to ucmaqs_app;
grant delete on exm.scheme_components to ucmaqs_app;
grant select, insert, delete on exm.results to ucmaqs_app;
grant select on exm.mark_history to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions. Administrators hold all of them so they can hand out the roles below.

insert into iam.permissions (code, module, description, requires_mfa) values
  ('exm.config.manage',       'exm', 'Define exam types and the marks approval chain', false),
  ('exm.scheme.view',         'exm', 'View assessment schemes and marks', false),
  ('exm.scheme.manage',       'exm', 'Create and edit draft assessment schemes', false),
  ('exm.scheme.approve',      'exm', 'Approve or retire assessment schemes', false),
  ('exm.marks.enter_own',     'exm', 'Enter marks for subjects you teach or evaluate', false),
  ('exm.marks.enter_any',     'exm', 'Enter marks for any subject in scope', false),
  ('exm.marks.review',        'exm', 'Review submitted marks (head of department step)', false),
  ('exm.marks.approve',       'exm', 'Approve marks and send approved marks back for correction', true),
  ('exm.result.view',         'exm', 'View computed and published results', false),
  ('exm.result.compute',      'exm', 'Compute draft results', false),
  ('exm.result.publish',      'exm', 'Publish results and revisions', true);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'exm';

with grants (role_code, perms) as (values
  ('group_admin', array['exm.config.manage','exm.scheme.view','exm.scheme.manage','exm.scheme.approve','exm.marks.enter_own',
                        'exm.marks.enter_any','exm.marks.review','exm.marks.approve','exm.result.view','exm.result.compute','exm.result.publish']),
  ('group_management', array['exm.scheme.view','exm.result.view']),
  ('institution_admin', array['exm.config.manage','exm.scheme.view','exm.scheme.manage','exm.scheme.approve','exm.marks.enter_own','exm.marks.enter_any',
                              'exm.marks.review','exm.marks.approve','exm.result.view','exm.result.compute','exm.result.publish']),
  ('principal', array['exm.scheme.view','exm.result.view','exm.result.publish']),
  ('vice_principal', array['exm.scheme.view','exm.result.view']),
  ('exam_controller', array['exm.config.manage','exm.scheme.view','exm.scheme.manage','exm.scheme.approve','exm.marks.enter_any',
                            'exm.marks.approve','exm.result.view','exm.result.compute','exm.result.publish']),
  ('hod', array['exm.scheme.view','exm.scheme.manage','exm.marks.enter_own','exm.marks.review','exm.result.view']),
  ('faculty', array['exm.scheme.view','exm.marks.enter_own']),
  ('iqac_coordinator', array['exm.scheme.view','exm.result.view']),
  ('auditor', array['exm.scheme.view','exm.result.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
