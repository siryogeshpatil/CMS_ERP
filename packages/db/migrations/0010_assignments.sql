-- Module 8: assignments (SRS ASG-01 to ASG-04, first part) and stored files.
--
-- A teacher sets an assignment for a class they teach (a teaching assignment: term, batch,
-- optional division, subject). Once published, the students on the class roll see it in the
-- student portal and hand in text, files or both before the due time; a later "late until" time
-- can accept late work with a configured percentage penalty. The teacher marks each submission
-- and returns the marks with feedback; students see marks only after they are returned.
--
-- Files are stored outside the database (the storage driver is configured on the server); this
-- table keeps who uploaded what, its checked type, size and SHA-256.

-- New rows created inside the portal's SECURITY DEFINER functions (whose search path is locked
-- down) get their ids from app.uuid_v7(), so it must find pgcrypto on its own.
do $$
begin
  execute format('alter function app.uuid_v7() set search_path = %I, pg_catalog',
                 (select extnamespace::regnamespace::text from pg_extension where extname = 'pgcrypto'));
end $$;

create schema asg;
create schema files;
grant usage on schema asg, files to ucmaqs_app;

create type asg.assignment_status as enum ('draft', 'published', 'closed');
create type asg.submission_status as enum ('submitted', 'graded', 'returned');

-- ---------------------------------------------------------------------------
-- Stored files

create table files.objects (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  uploaded_by uuid not null references iam.users (id),
  original_name text not null check (length(original_name) between 1 and 200),
  -- The checked kind (pdf, docx, png, ...), from the file's own bytes, not the name.
  kind text not null check (kind ~ '^[a-z0-9]{2,8}$'),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  created_at timestamptz not null default now(),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index objects_uploader_idx on files.objects (uploaded_by, created_at);

-- ---------------------------------------------------------------------------
-- Assignments

create table asg.assignments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  teaching_assignment_id uuid not null,
  title text not null check (length(title) between 2 and 200),
  instructions text not null default '' check (length(instructions) <= 20000),
  max_marks numeric(7, 2) not null check (max_marks > 0),
  opens_at timestamptz not null,
  due_at timestamptz not null,
  -- Null = no late work. Otherwise work handed in after due_at and up to this time is late.
  late_until timestamptz,
  late_penalty_percent numeric(5, 2) not null default 0 check (late_penalty_percent between 0 and 100),
  allow_text boolean not null default true,
  max_files int not null default 0 check (max_files between 0 and 10),
  max_file_mb int not null default 10 check (max_file_mb between 1 and 50),
  file_kinds text[] not null default '{}',
  status asg.assignment_status not null default 'draft',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (teaching_assignment_id, institution_id) references tt.teaching_assignments (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check (due_at > opens_at),
  check (late_until is null or late_until > due_at),
  check (allow_text or max_files > 0),
  check (max_files = 0 or cardinality(file_kinds) > 0),
  check (file_kinds <@ array['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'png', 'jpg', 'txt', 'zip'])
);
create index assignments_ta_idx on asg.assignments (teaching_assignment_id);

create or replace function asg.check_assignment() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' and (new.teaching_assignment_id, new.max_marks, new.allow_text, new.max_files, new.file_kinds, new.opens_at)
         is distinct from (old.teaching_assignment_id, old.max_marks, old.allow_text, old.max_files, old.file_kinds, old.opens_at) then
      raise exception 'once published, only the title, instructions, due time, late window and penalty can change' using errcode = '55000';
    end if;
    if old.status <> 'draft' and new.status = 'draft' then
      raise exception 'a published assignment cannot go back to draft' using errcode = '55000';
    end if;
    if new.status = 'published' and old.status = 'draft' then
      new.published_at := now();
    end if;
    if old.status <> 'draft' and new.late_penalty_percent is distinct from old.late_penalty_percent
       and exists (select 1 from asg.submissions where assignment_id = new.id and status <> 'submitted' and is_late) then
      raise exception 'late work has been marked; the penalty can no longer change' using errcode = '55000';
    end if;
  elsif new.status <> 'draft' then
    raise exception 'an assignment starts as a draft' using errcode = '55000';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Submissions: one per student and assignment; handing in again replaces the work (attempt + 1)
-- until it is marked.

create table asg.submissions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  assignment_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  body text not null default '' check (length(body) <= 50000),
  attempt int not null default 1 check (attempt >= 1),
  submitted_at timestamptz not null,
  is_late boolean not null,
  status asg.submission_status not null default 'submitted',
  marks numeric(7, 2) check (marks >= 0),
  -- Copied from the assignment when marked, so later edits cannot change a returned mark.
  penalty_percent numeric(5, 2),
  final_marks numeric(7, 2),
  feedback text check (length(feedback) <= 5000),
  graded_by uuid references iam.users (id),
  graded_at timestamptz,
  returned_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (assignment_id, enrolment_id),
  foreign key (assignment_id, institution_id) references asg.assignments (id, institution_id),
  check ((status = 'submitted') = (marks is null))
);

create table asg.submission_files (
  id uuid primary key default app.uuid_v7(),
  submission_id uuid not null references asg.submissions (id),
  file_id uuid not null unique references files.objects (id),
  group_id uuid not null,
  institution_id uuid not null,
  position int not null
);

-- Marks: the late penalty is applied exactly (numeric), rounded half up to 2 places.
create or replace function asg.check_submission() returns trigger
language plpgsql as $$
declare
  a record;
begin
  select * into a from asg.assignments where id = new.assignment_id;
  if tg_op = 'UPDATE' and old.status = 'returned' and new.status <> 'returned' then
    raise exception 'returned marks are final' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and old.status = 'returned' and (new.marks, new.feedback) is distinct from (old.marks, old.feedback) then
    raise exception 'returned marks are final' using errcode = '55000';
  end if;
  if new.marks is not null then
    if new.marks > a.max_marks then
      raise exception 'marks cannot exceed the maximum of %', a.max_marks using errcode = '55000';
    end if;
    new.penalty_percent := case when new.is_late then a.late_penalty_percent else 0 end;
    new.final_marks := round(new.marks * (100 - new.penalty_percent) / 100, 2);
    if tg_op = 'INSERT' or new.marks is distinct from old.marks or new.feedback is distinct from old.feedback then
      new.graded_by := app.current_user_id();
      new.graded_at := now();
    end if;
  else
    new.penalty_percent := null;
    new.final_marks := null;
  end if;
  if new.status = 'returned' and (tg_op = 'INSERT' or old.status <> 'returned') then
    new.returned_at := now();
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

create trigger check_assignment before insert or update on asg.assignments for each row execute function asg.check_assignment();
create trigger check_submission before insert or update on asg.submissions for each row execute function asg.check_submission();

do $$
declare t text;
begin
  foreach t in array array['asg.assignments', 'asg.submissions'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format($p$create policy rw on %s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
create trigger audit after insert or delete on asg.submission_files for each row execute function ops.audit_row();
alter table asg.submission_files enable row level security;
create policy read on asg.submission_files for select using (app.can_see(group_id, institution_id));
create trigger audit after insert on files.objects for each row execute function ops.audit_row();
alter table files.objects enable row level security;
create policy read on files.objects for select using (app.can_see(group_id, institution_id));

grant select, insert, update on asg.assignments, asg.submissions to ucmaqs_app;
grant select on asg.submission_files, files.objects to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('asg.assignment.view',       'asg', 'View assignments and submissions in scope', false),
  ('asg.assignment.manage_own', 'asg', 'Set and mark assignments for classes you teach', false),
  ('asg.assignment.manage_any', 'asg', 'Set and mark assignments for any class in scope', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'asg';

with grants (role_code, perms) as (values
  ('group_admin', array['asg.assignment.view', 'asg.assignment.manage_own', 'asg.assignment.manage_any']),
  ('institution_admin', array['asg.assignment.view', 'asg.assignment.manage_own', 'asg.assignment.manage_any']),
  ('principal', array['asg.assignment.view']),
  ('vice_principal', array['asg.assignment.view']),
  ('hod', array['asg.assignment.view', 'asg.assignment.manage_own']),
  ('faculty', array['asg.assignment.manage_own']),
  ('iqac_coordinator', array['asg.assignment.view']),
  ('auditor', array['asg.assignment.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;

-- ---------------------------------------------------------------------------
-- Student portal: own assignments, uploads and hand-in. Every function checks the enrolment is
-- the signed-in student's (portal.assert_mine) and that the student is on the class roll.

create or replace function portal.assignment_for(p_enrolment uuid, p_assignment uuid) returns asg.assignments
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
begin
  perform portal.assert_mine(p_enrolment);
  select x.* into a
    from asg.assignments x
    join tt.teaching_assignments ta on ta.id = x.teaching_assignment_id
    join stu.enrolments e on e.id = p_enrolment and e.batch_id = ta.batch_id
         and (ta.division_id is null or ta.division_id = e.division_id) and e.status in ('admitted', 'active')
   where x.id = p_assignment and x.status <> 'draft';
  if a.id is null then
    raise exception 'assignment not found' using errcode = 'P0002';
  end if;
  return a;
end $$;

create or replace function portal.my_assignments(p_enrolment uuid)
returns table (
  assignment_id uuid, title text, subject_code text, subject_name text, teacher_name text, opens_at timestamptz, due_at timestamptz,
  late_until timestamptz, max_marks float8, status text, submission_status text, submitted_at timestamptz, is_late boolean,
  final_marks float8
)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select x.id, x.title, sub.code::text, sub.name::text, u.display_name::text, x.opens_at, x.due_at, x.late_until, x.max_marks::float8,
         x.status::text, s.status::text, s.submitted_at, s.is_late,
         case when s.status = 'returned' then s.final_marks::float8 end
    from stu.enrolments e
    join tt.teaching_assignments ta on ta.batch_id = e.batch_id and (ta.division_id is null or ta.division_id = e.division_id)
    join asg.assignments x on x.teaching_assignment_id = ta.id and x.status <> 'draft'
    join acad.subjects sub on sub.id = ta.subject_id
    join iam.users u on u.id = ta.faculty_user_id
    left join asg.submissions s on s.assignment_id = x.id and s.enrolment_id = e.id
   where e.id = p_enrolment and e.status in ('admitted', 'active')
   order by x.due_at desc, x.title;
end $$;

create or replace function portal.my_assignment(p_enrolment uuid, p_assignment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
  s asg.submissions;
  out jsonb;
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  select * into s from asg.submissions where assignment_id = a.id and enrolment_id = p_enrolment;
  select jsonb_build_object(
    'id', a.id, 'title', a.title, 'instructions', a.instructions, 'maxMarks', a.max_marks::float8,
    'opensAt', a.opens_at, 'dueAt', a.due_at, 'lateUntil', a.late_until, 'latePenaltyPercent', a.late_penalty_percent::float8,
    'allowText', a.allow_text, 'maxFiles', a.max_files, 'maxFileMb', a.max_file_mb, 'fileKinds', to_jsonb(a.file_kinds),
    'status', a.status, 'subjectCode', sub.code, 'subjectName', sub.name, 'teacherName', u.display_name,
    'now', now(),
    'submission', case when s.id is null then null else jsonb_build_object(
      'id', s.id, 'body', s.body, 'attempt', s.attempt, 'submittedAt', s.submitted_at, 'isLate', s.is_late, 'status', s.status,
      'marks', case when s.status = 'returned' then s.marks::float8 end,
      'penaltyPercent', case when s.status = 'returned' then s.penalty_percent::float8 end,
      'finalMarks', case when s.status = 'returned' then s.final_marks::float8 end,
      'feedback', case when s.status = 'returned' then s.feedback end,
      'returnedAt', s.returned_at,
      'files', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes) order by sf.position)
                           from asg.submission_files sf join files.objects f on f.id = sf.file_id where sf.submission_id = s.id), '[]'::jsonb)
    ) end
  ) into out
    from tt.teaching_assignments ta join acad.subjects sub on sub.id = ta.subject_id join iam.users u on u.id = ta.faculty_user_id
   where ta.id = a.teaching_assignment_id;
  return out;
end $$;

-- Whether work can be handed in now, and if so whether it is late. Raises 55000 with the reason otherwise.
create or replace function portal.hand_in_window(a asg.assignments, p_enrolment uuid) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if a.status <> 'published' then
    raise exception 'this assignment is closed' using errcode = '55000';
  end if;
  if now() < a.opens_at then
    raise exception 'this assignment opens at %', a.opens_at using errcode = '55000';
  end if;
  if now() > coalesce(a.late_until, a.due_at) then
    raise exception 'the hand-in time has passed' using errcode = '55000';
  end if;
  if exists (select 1 from asg.submissions where assignment_id = a.id and enrolment_id = p_enrolment and status <> 'submitted') then
    raise exception 'your work has been marked and can no longer change' using errcode = '55000';
  end if;
  return now() > a.due_at;
end $$;

-- Records a file the API has already stored, after checking the assignment accepts it.
create or replace function portal.add_file(
  p_enrolment uuid, p_assignment uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
  v_id uuid;
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  perform portal.hand_in_window(a, p_enrolment);
  if a.max_files = 0 then
    raise exception 'this assignment does not take files' using errcode = '55000';
  end if;
  if not p_kind = any (a.file_kinds) then
    raise exception 'this assignment takes only these file types: %', array_to_string(a.file_kinds, ', ') using errcode = '55000';
  end if;
  if p_size > a.max_file_mb::bigint * 1024 * 1024 then
    raise exception 'files for this assignment can be at most % MB', a.max_file_mb using errcode = '55000';
  end if;
  insert into files.objects (group_id, institution_id, uploaded_by, original_name, kind, media_type, size_bytes, sha256, storage_key)
  values (a.group_id, a.institution_id, app.current_user_id(), p_name, p_kind, p_media_type, p_size, p_sha256, p_key)
  returning id into v_id;
  return v_id;
end $$;

-- Hands in (or replaces) the work: the text and the files, in order. Files must be the student's
-- own uploads, not part of another submission.
create or replace function portal.hand_in(p_enrolment uuid, p_assignment uuid, p_body text, p_files uuid[]) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
  v_late boolean;
  v_id uuid;
  v_count int := coalesce(cardinality(p_files), 0);
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  v_late := portal.hand_in_window(a, p_enrolment);
  p_body := coalesce(p_body, '');
  if not a.allow_text and length(btrim(p_body)) > 0 then
    raise exception 'this assignment takes files only' using errcode = '55000';
  end if;
  if v_count > a.max_files then
    raise exception 'at most % files', a.max_files using errcode = '55000';
  end if;
  if length(btrim(p_body)) = 0 and v_count = 0 then
    raise exception 'add your answer or a file before handing in' using errcode = '55000';
  end if;
  if v_count <> (select count(distinct x) from unnest(p_files) x) then
    raise exception 'a file is listed twice' using errcode = '55000';
  end if;
  if exists (
    select 1 from unnest(p_files) x
     where not exists (
       select 1 from files.objects f
        where f.id = x and f.uploaded_by = app.current_user_id() and f.institution_id = a.institution_id
          and not exists (select 1 from asg.submission_files sf join asg.submissions s on s.id = sf.submission_id
                           where sf.file_id = f.id and not (s.assignment_id = a.id and s.enrolment_id = p_enrolment))
     )
  ) then
    raise exception 'file not found' using errcode = 'P0002';
  end if;

  insert into asg.submissions (group_id, institution_id, assignment_id, enrolment_id, body, submitted_at, is_late, created_by, updated_by)
  values (a.group_id, a.institution_id, a.id, p_enrolment, p_body, now(), v_late, app.current_user_id(), app.current_user_id())
  on conflict (assignment_id, enrolment_id) do update
     set body = excluded.body, submitted_at = excluded.submitted_at, is_late = excluded.is_late, attempt = asg.submissions.attempt + 1
  returning id into v_id;

  delete from asg.submission_files where submission_id = v_id;
  insert into asg.submission_files (submission_id, file_id, group_id, institution_id, position)
  select v_id, x, a.group_id, a.institution_id, n from unnest(p_files) with ordinality as t(x, n);
  return v_id;
end $$;

-- A file the student may download: their own upload, or part of their own submission.
create or replace function portal.my_file(p_file uuid)
returns table (storage_key text, media_type text, original_name text, size_bytes bigint)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select f.storage_key, f.media_type, f.original_name, f.size_bytes
    from files.objects f
   where f.id = p_file
     and f.uploaded_by = app.current_user_id()
     and exists (select 1 from portal.my_student_ids())
$$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
