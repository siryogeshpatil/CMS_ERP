-- Elective subjects: prerequisites, registration windows per batch and period, and the students'
-- registrations. A student "takes" a subject unless it is an elective in their curriculum, in which
-- case they take it only once registered. Class lists, marks, results, hall tickets, the timetable
-- and assignments all follow that one rule (acad.takes).

-- ---------------------------------------------------------------------------
-- Prerequisites (per institution, for any subject)

create table acad.subject_prerequisites (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  subject_id uuid not null,
  requires_subject_id uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (subject_id, requires_subject_id),
  check (subject_id <> requires_subject_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id),
  foreign key (requires_subject_id, institution_id) references acad.subjects (id, institution_id)
);
create index subject_prerequisites_requires_idx on acad.subject_prerequisites (requires_subject_id);

-- No loops: a subject cannot (through others) require itself.
create or replace function acad.check_prerequisite() returns trigger
language plpgsql as $$
begin
  if exists (
    with recursive up (id) as (
      select p.requires_subject_id from acad.subject_prerequisites p where p.subject_id = new.requires_subject_id
      union
      select p.requires_subject_id from acad.subject_prerequisites p join up on p.subject_id = up.id
    ) select 1 from up where id = new.subject_id) then
    raise exception 'that would make the subject a prerequisite of itself' using errcode = '22023';
  end if;
  select s.group_id into new.group_id from acad.subjects s where s.id = new.subject_id;
  return new;
end $$;
create trigger check_prerequisite before insert on acad.subject_prerequisites for each row execute function acad.check_prerequisite();
create trigger touch before update on acad.subject_prerequisites for each row execute function app.touch_row();
create trigger audit after insert or update or delete on acad.subject_prerequisites for each row execute function ops.audit_row();
alter table acad.subject_prerequisites enable row level security;
create policy rw on acad.subject_prerequisites for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, subject_id, requires_subject_id, created_by, updated_by), delete on acad.subject_prerequisites to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Registration windows: when a batch's students choose the electives of one period

create table stu.elective_windows (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  batch_id uuid not null references acad.batches (id),
  period_seq int not null check (period_seq between 1 and 40),
  opens_on date not null,
  closes_on date not null,
  -- How many subjects each student chooses from each elective group of the period.
  choices_per_group int not null default 1 check (choices_per_group between 1 and 10),
  -- Seats per subject, {"<subject id>": 40}; a subject not listed has no limit.
  seats jsonb not null default '{}' check (jsonb_typeof(seats) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (batch_id, period_seq),
  check (closes_on >= opens_on)
);

create or replace function stu.check_elective_window() returns trigger
language plpgsql as $$
declare
  b record;
  k text;
  v jsonb;
begin
  select x.group_id, x.institution_id, x.programme_version_id into b from acad.batches x where x.id = new.batch_id;
  if tg_op = 'UPDATE' and (new.batch_id, new.period_seq) is distinct from (old.batch_id, old.period_seq) then
    raise exception 'a window cannot move to another batch or period' using errcode = '55000';
  end if;
  new.group_id := b.group_id;
  new.institution_id := b.institution_id;
  if not exists (select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
                  where pp.programme_version_id = b.programme_version_id and pp.seq_no = new.period_seq and cs.is_elective) then
    raise exception 'period % of this programme has no elective subjects', new.period_seq using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(new.seats) loop
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
      raise exception 'seats must be whole numbers' using errcode = '22023';
    end if;
    if not exists (select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
                    where pp.programme_version_id = b.programme_version_id and pp.seq_no = new.period_seq and cs.is_elective
                      and cs.subject_id::text = k) then
      raise exception 'seats are set for a subject that is not an elective of this period' using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;
create trigger check_window before insert or update on stu.elective_windows for each row execute function stu.check_elective_window();
create trigger touch before update on stu.elective_windows for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.elective_windows for each row execute function ops.audit_row();
alter table stu.elective_windows enable row level security;
create policy rw on stu.elective_windows for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, batch_id, period_seq, opens_on, closes_on, choices_per_group, seats, created_by, updated_by),
      update (opens_on, closes_on, choices_per_group, seats, updated_by) on stu.elective_windows to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Registrations

create type stu.registration_status as enum ('registered', 'withdrawn');

create table stu.subject_registrations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  window_id uuid not null references stu.elective_windows (id),
  enrolment_id uuid not null references stu.enrolments (id),
  subject_id uuid not null references acad.subjects (id),
  elective_group text not null,
  status stu.registration_status not null default 'registered',
  source text not null check (source in ('portal', 'office')),
  -- The office may register a student who has not passed a prerequisite, with a reason.
  waiver_reason text check (waiver_reason is null or length(waiver_reason) between 3 and 500),
  withdrawn_at timestamptz,
  withdrawn_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1
);
create unique index subject_registrations_live on stu.subject_registrations (enrolment_id, subject_id) where status = 'registered';
create index subject_registrations_window_idx on stu.subject_registrations (window_id, subject_id) where status = 'registered';

-- Prerequisites the enrolment has not passed in a published result (subject codes).
create or replace function stu.missing_prerequisites(p_enrolment uuid, p_subject uuid) returns text[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(s.code::text order by s.code), '{}')
    from acad.subject_prerequisites p join acad.subjects s on s.id = p.requires_subject_id
   where p.subject_id = p_subject
     and not exists (
       select 1 from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
         cross join lateral jsonb_array_elements(r.subjects) x
        where r.enrolment_id = p_enrolment and x ->> 'subjectId' = p.requires_subject_id::text and (x ->> 'passed')::boolean)
$$;
revoke execute on function stu.missing_prerequisites(uuid, uuid) from public;
grant execute on function stu.missing_prerequisites(uuid, uuid) to ucmaqs_app;

create or replace function stu.check_registration() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w stu.elective_windows;
  e stu.enrolments;
  v_group text;
  v_seats int;
  v_taken int;
  v_missing text[];
begin
  if tg_op = 'UPDATE' then
    if (new.window_id, new.enrolment_id, new.subject_id, new.elective_group, new.source, new.waiver_reason)
       is distinct from (old.window_id, old.enrolment_id, old.subject_id, old.elective_group, old.source, old.waiver_reason) then
      raise exception 'a registration cannot change; withdraw it and register again' using errcode = '55000';
    end if;
    if old.status = 'withdrawn' then
      raise exception 'this registration is already withdrawn' using errcode = '55000';
    end if;
    if new.status = 'withdrawn' then
      if exists (select 1 from exm.marks m join exm.mark_sheets ms on ms.id = m.sheet_id join exm.scheme_components c on c.id = ms.component_id
                   join exm.schemes s on s.id = c.scheme_id where m.enrolment_id = new.enrolment_id and s.subject_id = new.subject_id)
         or exists (select 1 from att.marks m join tt.lectures l on l.id = m.lecture_id where m.enrolment_id = new.enrolment_id and l.subject_id = new.subject_id) then
        raise exception 'attendance or marks are already recorded for this subject, so it cannot be dropped' using errcode = '55000';
      end if;
      new.withdrawn_at := now();
      new.withdrawn_by := app.current_user_id();
    end if;
    return new;
  end if;

  select * into w from stu.elective_windows where id = new.window_id;
  select * into e from stu.enrolments where id = new.enrolment_id;
  if e.id is null or e.batch_id <> w.batch_id then
    raise exception 'the student is not in this batch' using errcode = '22023';
  end if;
  if e.status not in ('admitted', 'active') then
    raise exception 'the enrolment is %', e.status using errcode = '55000';
  end if;
  select coalesce(cs.elective_group, '') into v_group
    from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
   where pp.programme_version_id = e.programme_version_id and pp.seq_no = w.period_seq and cs.subject_id = new.subject_id and cs.is_elective;
  if not found then
    raise exception 'this subject is not an elective of period %', w.period_seq using errcode = '22023';
  end if;
  new.elective_group := v_group;
  new.group_id := w.group_id;
  new.institution_id := w.institution_id;
  if new.source = 'portal' and lib.today(w.institution_id) not between w.opens_on and w.closes_on then
    raise exception 'elective registration is open from % to %', to_char(w.opens_on, 'DD Mon YYYY'), to_char(w.closes_on, 'DD Mon YYYY') using errcode = '55000';
  end if;
  if new.source = 'portal' and new.waiver_reason is not null then
    raise exception 'only the office can waive a prerequisite' using errcode = '42501';
  end if;
  if (select count(*) from stu.subject_registrations r where r.window_id = w.id and r.enrolment_id = e.id and r.elective_group = v_group
         and r.status = 'registered') >= w.choices_per_group then
    raise exception 'you can choose % subject(s) from this group; drop one first', w.choices_per_group using errcode = '55000';
  end if;
  v_missing := stu.missing_prerequisites(e.id, new.subject_id);
  if cardinality(v_missing) > 0 and new.waiver_reason is null then
    raise exception 'pass % first (a prerequisite)', array_to_string(v_missing, ', ') using errcode = '55000';
  end if;
  v_seats := (w.seats ->> new.subject_id::text)::int;
  if v_seats is not null then
    -- One registration at a time per subject and window, so two students cannot take the last seat.
    perform pg_advisory_xact_lock(hashtextextended(w.id::text || new.subject_id::text, 0));
    select count(*) into v_taken from stu.subject_registrations r where r.window_id = w.id and r.subject_id = new.subject_id and r.status = 'registered';
    if v_taken >= v_seats then
      raise exception 'no seats are left in this subject' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_registration before insert or update on stu.subject_registrations for each row execute function stu.check_registration();
create trigger touch before update on stu.subject_registrations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.subject_registrations for each row execute function ops.audit_row();
alter table stu.subject_registrations enable row level security;
create policy rw on stu.subject_registrations for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, window_id, enrolment_id, subject_id, elective_group, source, waiver_reason, created_by, updated_by),
      update (status, updated_by) on stu.subject_registrations to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The one rule: does this enrolment take this subject?

create or replace function acad.takes(p_enrolment uuid, p_subject uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select not exists (
           select 1 from stu.enrolments e join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id
             join acad.curriculum_subjects cs on cs.programme_period_id = pp.id and cs.subject_id = p_subject
            where e.id = p_enrolment and cs.is_elective)
      or exists (
           select 1 from stu.enrolments e join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id
             join acad.curriculum_subjects cs on cs.programme_period_id = pp.id and cs.subject_id = p_subject
            where e.id = p_enrolment and not cs.is_elective)
      or exists (select 1 from stu.subject_registrations r where r.enrolment_id = p_enrolment and r.subject_id = p_subject and r.status = 'registered')
$$;
revoke execute on function acad.takes(uuid, uuid) from public;
grant execute on function acad.takes(uuid, uuid) to ucmaqs_app;

-- New attendance and exam marks only for students who take the subject.
create or replace function att.check_takes() returns trigger
language plpgsql as $$
begin
  if not acad.takes(new.enrolment_id, (select l.subject_id from tt.lectures l where l.id = new.lecture_id)) then
    raise exception 'the student has not registered for this elective' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger takes before insert on att.marks for each row execute function att.check_takes();

create or replace function exm.check_takes() returns trigger
language plpgsql as $$
begin
  if not acad.takes(new.enrolment_id, (select s.subject_id from exm.mark_sheets ms join exm.scheme_components c on c.id = ms.component_id
                                          join exm.schemes s on s.id = c.scheme_id where ms.id = new.sheet_id)) then
    raise exception 'the student has not registered for this elective' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger takes before insert on exm.marks for each row execute function exm.check_takes();

-- A mark sheet is complete once every student who takes the subject has an entry.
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
       where e.batch_id = new.batch_id and e.status in ('admitted', 'active')
         and acad.takes(e.id, (select s.subject_id from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = new.component_id))
         and not exists (select 1 from exm.marks m where m.sheet_id = new.id and m.enrolment_id = e.id)
    ) then
      raise exception 'every student who takes the subject needs marks or an absent or exempt entry before submitting' using errcode = '55000';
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

-- Hall tickets and seating: a paper's candidates are the students who take its subject.
create or replace function exm.is_candidate(p_paper uuid, p_enrolment uuid) returns boolean
language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from exm.exam_papers p join exm.exam_sessions s on s.id = p.session_id
      join exm.paper_batches b on b.paper_id = p.id join stu.enrolments e on e.id = p_enrolment and e.batch_id = b.batch_id
     where p.id = p_paper
       and (s.reexam_round_id is null and acad.takes(e.id, p.subject_id)
            or exists (select 1 from exm.reattempts a where a.round_id = s.reexam_round_id and a.enrolment_id = e.id
                                                      and a.subject_id = p.subject_id and a.status <> 'withdrawn')))
$$;

-- ---------------------------------------------------------------------------
-- The student portal

create or replace function portal.my_timetable(p_enrolment uuid, p_on date)
returns table (
  on_date date, term_label text, weekday int, start_time text, end_time text, subject_code text, subject_name text, kind text,
  faculty_name text, room_code text
)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  if p_on is null then
    select (now() at time zone i.timezone)::date into p_on
      from stu.enrolments e join org.institutions i on i.id = e.institution_id where e.id = p_enrolment;
  end if;
  return query
  select p_on, t.label::text, sl.weekday, to_char(sl.start_time, 'HH24:MI'), to_char(sl.end_time, 'HH24:MI'), sub.code::text, sub.name::text,
         ta.kind::text, u.display_name::text, r.code::text
    from stu.enrolments e
    join tt.teaching_assignments ta on ta.batch_id = e.batch_id and ta.status = 'active'
         and (ta.division_id is null or ta.division_id = e.division_id)
    join acad.academic_terms t on t.id = ta.term_id and p_on between t.start_date and t.end_date
    join tt.slots sl on sl.assignment_id = ta.id
    join acad.subjects sub on sub.id = ta.subject_id
    join iam.users u on u.id = ta.faculty_user_id
    left join tt.rooms r on r.id = sl.room_id
   where e.id = p_enrolment and acad.takes(e.id, ta.subject_id)
   order by sl.weekday, sl.start_time, sub.code;
end $$;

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
   where x.id = p_assignment and x.status <> 'draft' and acad.takes(e.id, ta.subject_id);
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
   where e.id = p_enrolment and e.status in ('admitted', 'active') and acad.takes(e.id, ta.subject_id)
   order by x.due_at desc, x.title;
end $$;

-- Online exams of an elective: only for the students who take it.
create or replace function portal.exam_for(p_enrolment uuid, p_exam uuid) returns onl.exams
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  x onl.exams;
begin
  perform portal.assert_mine(p_enrolment);
  select e.* into x from onl.exams e join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id
   where e.id = p_exam and e.status <> 'draft' and en.status in ('admitted', 'active')
     and acad.takes(en.id, (select s.subject_id from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = e.component_id));
  if x.id is null then
    raise exception 'exam not found' using errcode = 'P0002';
  end if;
  return x;
end $$;

create or replace function portal.my_exams(p_enrolment uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r record;
begin
  perform portal.assert_mine(p_enrolment);
  for r in select e.id from onl.exams e join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id where e.status <> 'draft' loop
    perform onl.expire(r.id);
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id, 'title', e.title, 'subjectCode', sub.code, 'subjectName', sub.name, 'opensAt', e.opens_at, 'closesAt', e.closes_at,
      'durationMinutes', e.duration_minutes, 'attemptsAllowed', e.attempts_allowed, 'status', e.status,
      'attemptsUsed', (select count(*) from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment),
      'inProgress', exists (select 1 from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment and a.status = 'in_progress'),
      'released', e.results_released_at is not null,
      'score', case when e.results_released_at is not null then (
        select case when e.score_policy = 'best' then max(a.total_marks) else (array_agg(a.total_marks order by a.attempt_no desc))[1] end
          from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment and a.status = 'submitted') end,
      'maxMarks', c.max_marks
    ) order by e.opens_at desc)
      from onl.exams e
      join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id and en.status in ('admitted', 'active')
      join exm.scheme_components c on c.id = e.component_id
      join exm.schemes s on s.id = c.scheme_id
      join acad.subjects sub on sub.id = s.subject_id
     where e.status <> 'draft' and acad.takes(en.id, s.subject_id)
  ), '[]'::jsonb);
end $$;

-- The student's electives: every open or past window of their batch, its subjects with seats left and
-- prerequisites, and what they registered for.
create or replace function portal.my_electives(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', w.id, 'periodSeq', w.period_seq, 'periodLabel', pp.label, 'opensOn', w.opens_on, 'closesOn', w.closes_on,
             'open', lib.today(w.institution_id) between w.opens_on and w.closes_on and e.status in ('admitted', 'active'),
             'choicesPerGroup', w.choices_per_group,
             'subjects', (
               select coalesce(jsonb_agg(jsonb_build_object(
                        'subjectId', sub.id, 'code', sub.code, 'name', sub.name, 'credits', coalesce(cs.credits_override, sub.credits)::float8,
                        'group', coalesce(cs.elective_group, ''),
                        'seatsLeft', case when w.seats ? sub.id::text then greatest(0, (w.seats ->> sub.id::text)::int
                                       - (select count(*) from stu.subject_registrations r where r.window_id = w.id and r.subject_id = sub.id and r.status = 'registered'))::int end,
                        'missingPrerequisites', to_jsonb(stu.missing_prerequisites(e.id, sub.id)),
                        'registrationId', (select r.id from stu.subject_registrations r where r.window_id = w.id and r.enrolment_id = e.id
                                                                                       and r.subject_id = sub.id and r.status = 'registered'))
                      order by coalesce(cs.elective_group, ''), sub.code), '[]')
                 from acad.curriculum_subjects cs join acad.subjects sub on sub.id = cs.subject_id
                where cs.programme_period_id = pp.id and cs.is_elective))
           order by w.period_seq)
      from stu.elective_windows w
      join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id and pp.seq_no = w.period_seq
     where w.batch_id = e.batch_id and w.opens_on <= lib.today(w.institution_id)), '[]');
end $$;

create or replace function portal.register_elective(p_enrolment uuid, p_window uuid, p_subject uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  insert into stu.subject_registrations (group_id, institution_id, window_id, enrolment_id, subject_id, elective_group, source, created_by, updated_by)
  values ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', p_window, p_enrolment, p_subject, '', 'portal',
          app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

create or replace function portal.drop_elective(p_enrolment uuid, p_registration uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w stu.elective_windows;
begin
  perform portal.assert_mine(p_enrolment);
  select x.* into w from stu.elective_windows x join stu.subject_registrations r on r.window_id = x.id
   where r.id = p_registration and r.enrolment_id = p_enrolment and r.status = 'registered';
  if w.id is null then
    raise exception 'registration not found' using errcode = 'P0002';
  end if;
  if lib.today(w.institution_id) not between w.opens_on and w.closes_on then
    raise exception 'elective registration is closed; ask the office to change it' using errcode = '55000';
  end if;
  update stu.subject_registrations set status = 'withdrawn', updated_by = app.current_user_id() where id = p_registration;
end $$;

revoke execute on function portal.my_electives(uuid), portal.register_elective(uuid, uuid, uuid), portal.drop_elective(uuid, uuid) from public;
grant execute on function portal.my_electives(uuid), portal.register_elective(uuid, uuid, uuid), portal.drop_elective(uuid, uuid) to ucmaqs_app;
