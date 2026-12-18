-- Phase 3 module 5: timetable, lecture sessions and attendance (TTL-01 to TTL-04, ATT-01 to ATT-05).
--
-- A teaching assignment says who teaches which subject to which batch (or division) in a term.
-- Weekly slots form the timetable template; generating it creates dated lecture sessions, each
-- with a Lecture ID, skipping holidays. Faculty, room and class clashes are refused in the
-- database itself. Attendance is marked per lecture with status codes each group defines;
-- marks are open for a configurable window after the lecture, and later changes go through a
-- correction request that someone other than the requester approves.

create schema tt;
create schema att;
grant usage on schema tt, att to ucmaqs_app;

create type tt.session_kind as enum ('lecture', 'tutorial', 'practical');
create type tt.lecture_status as enum ('scheduled', 'completed', 'cancelled');
create type att.mark_kind as enum ('present', 'absent', 'excused');
create type att.mark_source as enum ('manual', 'qr', 'biometric', 'import');
create type att.correction_status as enum ('pending', 'approved', 'rejected');

alter table acad.academic_terms add constraint academic_terms_id_institution_key unique (id, institution_id);

-- Lecture IDs come from the same per-institution number series as other numbers.
alter table stu.number_series drop constraint number_series_kind_check;
alter table stu.number_series add constraint number_series_kind_check check (kind in ('student', 'enrolment', 'application', 'lecture'));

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
               when p_kind = 'lecture' then (select upper(code::text) || '-LEC-' from org.institutions where id = p_institution)
               else (select upper(code::text) || '-' from org.institutions where id = p_institution) end)
  on conflict (group_id, institution_id, kind) do nothing;
  update stu.number_series set next_value = next_value + 1
   where group_id = p_group and institution_id is not distinct from p_institution and kind = p_kind
  returning prefix, pad, next_value - 1 into v_prefix, v_pad, v_n;
  return v_prefix || lpad(v_n::text, v_pad, '0');
end $$;

-- The local wall-clock time of an institution, for marking windows.
create or replace function tt.local_ts(p_institution uuid, p_date date, p_time time) returns timestamptz
language sql stable as $$
  select (p_date + p_time) at time zone (select timezone from org.institutions where id = p_institution)
$$;

-- ---------------------------------------------------------------------------
-- Rooms

create table tt.rooms (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  campus_id uuid,
  code citext not null check (code ~ '^[A-Za-z0-9_.-]{1,32}$'),
  name text not null check (length(name) between 1 and 200),
  capacity int check (capacity is null or capacity between 1 and 5000),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (campus_id, institution_id) references org.campuses (id, institution_id)
);

-- ---------------------------------------------------------------------------
-- Teaching assignments: who teaches what to whom in a term

create table tt.teaching_assignments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  term_id uuid not null,
  batch_id uuid not null,
  -- Null = the whole batch.
  division_id uuid,
  subject_id uuid not null,
  kind tt.session_kind not null default 'lecture',
  faculty_user_id uuid not null references iam.users (id),
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique nulls not distinct (term_id, batch_id, division_id, subject_id, kind),
  unique (id, institution_id),
  foreign key (term_id, institution_id) references acad.academic_terms (id, institution_id),
  foreign key (batch_id, institution_id) references acad.batches (id, institution_id),
  foreign key (division_id, batch_id) references acad.divisions (id, batch_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id)
);
create index teaching_assignments_faculty_idx on tt.teaching_assignments (faculty_user_id);

create or replace function tt.check_assignment() returns trigger
language plpgsql as $$
declare
  t record;
  b record;
begin
  select programme_version_id, period_seq, status into t from acad.academic_terms where id = new.term_id;
  select programme_version_id into b from acad.batches where id = new.batch_id;
  if t.programme_version_id is not null and t.programme_version_id <> b.programme_version_id then
    raise exception 'the term belongs to a different programme version than the batch' using errcode = '55000';
  end if;
  if not exists (
    select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
     where cs.subject_id = new.subject_id and pp.programme_version_id = b.programme_version_id
       and (t.period_seq is null or pp.seq_no = t.period_seq)
  ) then
    raise exception 'the subject is not in this batch''s curriculum for the term''s period' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.term_id, new.batch_id, new.division_id, new.subject_id, new.kind)
       is distinct from (old.term_id, old.batch_id, old.division_id, old.subject_id, old.kind)
     and exists (select 1 from tt.lectures where assignment_id = new.id) then
    raise exception 'lectures exist for this assignment; only the faculty member or the status can change' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_assignment before insert or update on tt.teaching_assignments
  for each row execute function tt.check_assignment();

-- ---------------------------------------------------------------------------
-- Weekly timetable slots (the template)

create table tt.slots (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  assignment_id uuid not null,
  weekday int not null check (weekday between 1 and 7), -- ISO: 1 = Monday
  start_time time not null,
  end_time time not null,
  room_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_time > start_time),
  foreign key (assignment_id, institution_id) references tt.teaching_assignments (id, institution_id) on delete cascade,
  foreign key (room_id, institution_id) references tt.rooms (id, institution_id)
);
create index slots_assignment_idx on tt.slots (assignment_id);

-- TTL-02 for the template: a faculty member, a room or a class cannot be in two slots at once
-- in terms whose dates overlap.
create or replace function tt.check_slot() returns trigger
language plpgsql as $$
declare
  me record;
  c record;
begin
  select a.faculty_user_id, a.batch_id, a.division_id, t.start_date, t.end_date into me
    from tt.teaching_assignments a join acad.academic_terms t on t.id = a.term_id where a.id = new.assignment_id;
  perform pg_advisory_xact_lock(hashtext('tt.slots:' || new.institution_id::text));
  select s.id, a.faculty_user_id, a.batch_id, a.division_id, s.room_id, sub.code as subject into c
    from tt.slots s
    join tt.teaching_assignments a on a.id = s.assignment_id and a.status = 'active'
    join acad.academic_terms t on t.id = a.term_id
    join acad.subjects sub on sub.id = a.subject_id
   where s.id <> new.id and s.weekday = new.weekday
     and s.start_time < new.end_time and new.start_time < s.end_time
     and t.start_date <= me.end_date and me.start_date <= t.end_date
     and (a.faculty_user_id = me.faculty_user_id
          or (new.room_id is not null and s.room_id = new.room_id)
          or (a.batch_id = me.batch_id and (a.division_id is null or me.division_id is null or a.division_id = me.division_id)))
   limit 1;
  if found then
    raise exception 'clash with the % slot at the same time: %', c.subject,
      case when c.faculty_user_id = me.faculty_user_id then 'the faculty member is already teaching'
           when new.room_id is not null and c.room_id = new.room_id then 'the room is already booked'
           else 'the class already has a session' end
      using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_slot before insert or update on tt.slots for each row execute function tt.check_slot();

-- ---------------------------------------------------------------------------
-- Lecture sessions (dated)

create table tt.lectures (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  lecture_no citext not null,
  assignment_id uuid not null,
  term_id uuid not null,
  batch_id uuid not null,
  division_id uuid,
  subject_id uuid not null,
  kind tt.session_kind not null,
  faculty_user_id uuid not null references iam.users (id),
  -- The assignment's faculty member; differs from faculty_user_id when someone substitutes.
  scheduled_faculty_user_id uuid not null references iam.users (id),
  room_id uuid,
  slot_id uuid references tt.slots (id) on delete set null,
  lecture_date date not null,
  start_time time not null,
  end_time time not null,
  status tt.lecture_status not null default 'scheduled',
  topic_covered text check (topic_covered is null or length(topic_covered) between 2 and 500),
  topic_id uuid references acad.topics (id),
  note text check (note is null or length(note) <= 500),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_time > start_time),
  check (status <> 'completed' or topic_covered is not null),
  unique (institution_id, lecture_no),
  unique (id, institution_id),
  foreign key (assignment_id, institution_id) references tt.teaching_assignments (id, institution_id),
  foreign key (room_id, institution_id) references tt.rooms (id, institution_id)
);
create index lectures_date_idx on tt.lectures (institution_id, lecture_date);
create index lectures_faculty_idx on tt.lectures (faculty_user_id, lecture_date);
create index lectures_assignment_idx on tt.lectures (assignment_id, lecture_date);
create index lectures_class_idx on tt.lectures (batch_id, lecture_date);

-- TTL-02 for dated sessions, and TTL-04: completion with the topic covered, cancellation with a
-- reason, rescheduling and substitution only while scheduled.
create or replace function tt.check_lecture() returns trigger
language plpgsql as $$
declare
  a record;
  c record;
  v_reason text := nullif(current_setting('app.reason', true), '');
begin
  if tg_op = 'INSERT' then
    select * into a from tt.teaching_assignments where id = new.assignment_id;
    if a.status <> 'active' then
      raise exception 'the teaching assignment is not active' using errcode = '55000';
    end if;
    new.term_id := a.term_id;
    new.batch_id := a.batch_id;
    new.division_id := a.division_id;
    new.subject_id := a.subject_id;
    new.kind := a.kind;
    new.scheduled_faculty_user_id := a.faculty_user_id;
    new.status := 'scheduled';
    if not exists (select 1 from acad.academic_terms t where t.id = a.term_id and new.lecture_date between t.start_date and t.end_date) then
      raise exception 'the lecture date must fall within the term' using errcode = '55000';
    end if;
  else
    if (new.assignment_id, new.term_id, new.batch_id, new.division_id, new.subject_id, new.kind, new.scheduled_faculty_user_id, new.lecture_no)
       is distinct from (old.assignment_id, old.term_id, old.batch_id, old.division_id, old.subject_id, old.kind, old.scheduled_faculty_user_id, old.lecture_no) then
      raise exception 'a lecture''s class, subject and number cannot change' using errcode = '55000';
    end if;
    if old.status = 'cancelled' then
      raise exception 'a cancelled lecture cannot change' using errcode = '55000';
    end if;
    if old.status = 'completed' and (new.status <> 'completed' or (new.lecture_date, new.start_time, new.end_time, new.faculty_user_id, new.room_id)
         is distinct from (old.lecture_date, old.start_time, old.end_time, old.faculty_user_id, old.room_id)) then
      raise exception 'a completed lecture cannot be moved, reassigned or reopened; only its topic can be corrected' using errcode = '55000';
    end if;
    if new.status = 'cancelled' and old.status <> 'cancelled' then
      if coalesce(v_reason, new.note) is null then
        raise exception 'a reason is required to cancel a lecture' using errcode = '55000';
      end if;
      if exists (select 1 from att.marks where lecture_id = new.id) then
        raise exception 'attendance has been marked for this lecture; it cannot be cancelled' using errcode = '55000';
      end if;
    end if;
    if new.status = 'completed' and old.status = 'scheduled' then
      if tt.local_ts(new.institution_id, new.lecture_date, new.start_time) > now() then
        raise exception 'a lecture cannot be completed before it starts' using errcode = '55000';
      end if;
      new.completed_at := now();
    end if;
    if (new.lecture_date) is distinct from (old.lecture_date)
       and not exists (select 1 from acad.academic_terms t where t.id = new.term_id and new.lecture_date between t.start_date and t.end_date) then
      raise exception 'the lecture date must fall within the term' using errcode = '55000';
    end if;
  end if;

  if new.status <> 'cancelled' then
    perform pg_advisory_xact_lock(hashtext('tt.lectures:' || new.institution_id::text || ':' || new.lecture_date::text));
    select l.lecture_no, l.faculty_user_id, l.room_id into c from tt.lectures l
     where l.id <> new.id and l.lecture_date = new.lecture_date and l.status <> 'cancelled'
       and l.start_time < new.end_time and new.start_time < l.end_time
       and (l.faculty_user_id = new.faculty_user_id
            or (new.room_id is not null and l.room_id = new.room_id)
            or (l.batch_id = new.batch_id and (l.division_id is null or new.division_id is null or l.division_id = new.division_id)))
     limit 1;
    if found then
      raise exception 'clash with lecture % on % at that time: %', c.lecture_no, new.lecture_date,
        case when c.faculty_user_id = new.faculty_user_id then 'the faculty member is already teaching'
             when new.room_id is not null and c.room_id = new.room_id then 'the room is already booked'
             else 'the class already has a session' end
        using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_lecture before insert or update on tt.lectures for each row execute function tt.check_lecture();

-- ---------------------------------------------------------------------------
-- Attendance configuration

-- ATT-01: each group defines its status codes and what kind each is. Whether "excused" (medical
-- or duty leave) counts as present comes from the regulation, not from here.
create table att.status_codes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null references org.groups (id),
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,8}$'),
  label text not null check (length(label) between 2 and 60),
  kind att.mark_kind not null,
  sort_order int not null default 0,
  status org.record_status not null default 'active',
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (group_id, code)
);

-- ATT-02 and ATT-04: per-institution marking window and alert margin.
create table att.settings (
  id uuid primary key default app.uuid_v7(),
  institution_id uuid not null unique,
  group_id uuid not null,
  marking_window_hours int not null check (marking_window_hours between 0 and 720),
  -- Alert students whose attendance is below the regulation minimum plus this margin.
  warning_margin_percent numeric(5, 2) not null check (warning_margin_percent between 0 and 50),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

-- ---------------------------------------------------------------------------
-- Marks

create table att.marks (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  lecture_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  status_code_id uuid not null references att.status_codes (id),
  -- ATT-05: where the mark came from.
  source att.mark_source not null default 'manual',
  marked_by uuid,
  marked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (lecture_id, enrolment_id),
  foreign key (lecture_id, institution_id) references tt.lectures (id, institution_id)
);
create index marks_enrolment_idx on att.marks (enrolment_id);

create or replace function att.check_mark() returns trigger
language plpgsql as $$
declare
  l record;
  e record;
  v_window int;
begin
  select * into l from tt.lectures where id = new.lecture_id;
  if tg_op = 'UPDATE' and (new.lecture_id, new.enrolment_id) is distinct from (old.lecture_id, old.enrolment_id) then
    raise exception 'a mark cannot move to another lecture or student' using errcode = '55000';
  end if;
  if l.status = 'cancelled' then
    raise exception 'the lecture was cancelled' using errcode = '55000';
  end if;
  if tt.local_ts(l.institution_id, l.lecture_date, l.start_time) > now() then
    raise exception 'attendance cannot be marked before the lecture starts' using errcode = '55000';
  end if;
  if coalesce(current_setting('app.att_correction', true), '') <> 'on' then
    select marking_window_hours into v_window from att.settings where institution_id = l.institution_id;
    if v_window is null then
      raise exception 'set the attendance marking window for this institution first' using errcode = '55000';
    end if;
    if tt.local_ts(l.institution_id, l.lecture_date, l.end_time) + make_interval(hours => v_window) < now() then
      raise exception 'the marking window (% hours after the lecture) has passed; raise a correction request', v_window using errcode = '55000';
    end if;
  end if;
  select batch_id, division_id, group_id into e from stu.enrolments where id = new.enrolment_id;
  if e.batch_id <> l.batch_id or (l.division_id is not null and e.division_id is distinct from l.division_id) then
    raise exception 'the student is not in this lecture''s class' using errcode = '55000';
  end if;
  if not exists (select 1 from att.status_codes where id = new.status_code_id and group_id = l.group_id and status = 'active') then
    raise exception 'unknown attendance status' using errcode = '55000';
  end if;
  new.group_id := l.group_id;
  new.institution_id := l.institution_id;
  new.marked_at := now();
  new.marked_by := coalesce(app.current_user_id(), new.marked_by);
  return new;
end $$;
create trigger check_mark before insert or update on att.marks for each row execute function att.check_mark();

-- ---------------------------------------------------------------------------
-- Correction requests (ATT-02)

create table att.corrections (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  lecture_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  from_status_code_id uuid references att.status_codes (id),
  to_status_code_id uuid not null references att.status_codes (id),
  reason text not null check (length(reason) between 5 and 500),
  status att.correction_status not null default 'pending',
  requested_by uuid not null references iam.users (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (lecture_id, institution_id) references tt.lectures (id, institution_id)
);
create unique index corrections_one_pending on att.corrections (lecture_id, enrolment_id) where status = 'pending';
create index corrections_status_idx on att.corrections (institution_id, status);

create or replace function att.check_correction() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      raise exception 'a correction request starts as pending' using errcode = '55000';
    end if;
    new.requested_by := coalesce(app.current_user_id(), new.requested_by);
    new.requested_at := now();
    return new;
  end if;
  if (new.lecture_id, new.enrolment_id, new.from_status_code_id, new.to_status_code_id, new.reason, new.requested_by)
     is distinct from (old.lecture_id, old.enrolment_id, old.from_status_code_id, old.to_status_code_id, old.reason, old.requested_by) then
    raise exception 'a correction request cannot be edited; withdraw it and raise another' using errcode = '55000';
  end if;
  if old.status <> 'pending' then
    raise exception 'this correction request has already been decided' using errcode = '55000';
  end if;
  if new.status <> 'pending' then
    new.decided_by := app.current_user_id();
    new.decided_at := now();
    -- Maker-checker: nobody approves or rejects their own request.
    if new.decided_by is null or new.decided_by = new.requested_by then
      raise exception 'a correction request must be decided by someone other than the requester' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_correction before insert or update on att.corrections for each row execute function att.check_correction();

-- Shortage alerts sent (ATT-04), so the office can see who was told and when.
create table att.alerts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  term_id uuid not null references acad.academic_terms (id),
  percent numeric(5, 2) not null,
  threshold numeric(5, 2) not null,
  recipients int not null,
  created_at timestamptz not null default now(),
  created_by uuid
);
create index alerts_term_idx on att.alerts (term_id, enrolment_id);

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare t text;
begin
  foreach t in array array['tt.rooms', 'tt.teaching_assignments', 'tt.slots', 'tt.lectures', 'att.settings', 'att.marks', 'att.corrections'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format($p$create policy rw on %s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;

create trigger touch before update on att.status_codes for each row execute function app.touch_row();
create trigger audit after insert or update or delete on att.status_codes for each row execute function ops.audit_row();
alter table att.status_codes enable row level security;
create policy status_codes_read on att.status_codes for select using (app.is_platform() or group_id = any (app.group_ids()));
create policy status_codes_insert on att.status_codes for insert with check (app.can_see(group_id, null));
create policy status_codes_update on att.status_codes for update using (app.can_see(group_id, null)) with check (app.can_see(group_id, null));

create trigger audit after insert on att.alerts for each row execute function ops.audit_row();
alter table att.alerts enable row level security;
create policy alerts_rw on att.alerts for all
  using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update on tt.rooms, tt.teaching_assignments, tt.slots, tt.lectures,
  att.status_codes, att.settings, att.marks, att.corrections to ucmaqs_app;
grant delete on tt.slots to ucmaqs_app;
grant select, insert on att.alerts to ucmaqs_app;
grant execute on function tt.local_ts(uuid, date, time) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions. Administrators hold every teaching permission too, so they can hand out the
-- faculty and HOD roles without breaking the no-escalation rule.

insert into iam.permissions (code, module, description, requires_mfa) values
  ('tt.room.manage',            'tt',  'Create and edit rooms', false),
  ('tt.timetable.view',         'tt',  'View teaching assignments, timetables and lectures', false),
  ('tt.timetable.manage',       'tt',  'Assign faculty, build timetables, generate, reschedule, substitute and cancel lectures', false),
  ('att.mark.own',              'att', 'Mark attendance and complete lectures you teach', false),
  ('att.mark.any',              'att', 'Mark attendance for any lecture in scope', false),
  ('att.correction.request',    'att', 'Request a change to attendance after the marking window', false),
  ('att.correction.approve',    'att', 'Approve or reject attendance correction requests', false),
  ('att.report.view',           'att', 'View attendance percentages and defaulter lists', false),
  ('att.alert.send',            'att', 'Send attendance shortage alerts', false),
  ('att.settings.manage',       'att', 'Define attendance status codes and the marking window', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module in ('tt', 'att');

with grants (role_code, perms) as (values
  ('group_admin', array['tt.room.manage','tt.timetable.view','tt.timetable.manage','att.mark.own','att.mark.any','att.correction.request','att.correction.approve',
                        'att.report.view','att.alert.send','att.settings.manage']),
  ('group_management', array['tt.timetable.view','att.report.view']),
  ('institution_admin', array['tt.room.manage','tt.timetable.view','tt.timetable.manage','att.mark.own','att.mark.any','att.correction.request','att.correction.approve',
                              'att.report.view','att.alert.send','att.settings.manage']),
  ('principal', array['tt.timetable.view','att.mark.any','att.correction.approve','att.report.view','att.alert.send']),
  ('vice_principal', array['tt.timetable.view','tt.timetable.manage','att.correction.approve','att.report.view','att.alert.send']),
  ('iqac_coordinator', array['tt.timetable.view','att.report.view']),
  ('hod', array['tt.timetable.view','tt.timetable.manage','att.mark.own','att.correction.request','att.correction.approve',
                'att.report.view','att.alert.send']),
  ('faculty', array['tt.timetable.view','att.mark.own','att.correction.request']),
  ('auditor', array['tt.timetable.view','att.report.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
