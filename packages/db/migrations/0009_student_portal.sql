-- Module 7: student portal (SRS SPT-01, first part: profile, timetable, attendance, results).
--
-- A student signs in with their own account, linked to their student record. Their role
-- assignment has the 'self' scope, which the API leaves out of the row-level security context,
-- so a student's database session sees no institution data at all. Everything they may see is
-- read through the portal.* functions below, which return only rows of the student linked to the
-- signed-in user, and only while their portal access is active.

create schema portal;
grant usage on schema portal to ucmaqs_app;

alter table stu.students add column user_id uuid unique references iam.users (id);

insert into iam.permissions (code, module, description, requires_mfa) values
  ('portal.self.view', 'portal', 'Use the student portal to see your own records', false),
  ('stu.portal.manage', 'stu', 'Give students portal access and take it away', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, 'stu.portal.manage' from iam.roles r
 where r.group_id is null and r.code in ('super_admin', 'group_admin', 'institution_admin', 'admission_officer');
insert into iam.role_permissions (role_id, permission_code)
select r.id, 'portal.self.view' from iam.roles r where r.group_id is null and r.code = 'student';

-- ---------------------------------------------------------------------------
-- Own-record functions. Each one checks that the enrolment belongs to the signed-in user's
-- student record and that the user holds an active student assignment in the student's group.
-- ---------------------------------------------------------------------------

create or replace function portal.my_student_ids() returns setof uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.id
    from stu.students s
    join iam.users u on u.id = s.user_id and u.status = 'active'
   where s.user_id = app.current_user_id()
     and exists (
       select 1 from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
        where a.user_id = s.user_id and r.code = 'student' and a.scope_type = 'self'
          and a.group_id = s.group_id and a.revoked_at is null
          and (a.valid_from is null or a.valid_from <= now()) and (a.valid_to is null or a.valid_to > now())
     )
$$;

create or replace function portal.assert_mine(p_enrolment uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from stu.enrolments e where e.id = p_enrolment and e.student_id in (select portal.my_student_ids())) then
    raise exception 'enrolment not found' using errcode = 'P0002';
  end if;
end $$;

create or replace function portal.my_enrolments()
returns table (
  enrolment_id uuid, student_id uuid, institution_id uuid, institution_name text, enrolment_no text, status text,
  admitted_on date, programme_label text, period_count int, batch_code text, division_code text,
  first_name text, middle_name text, last_name text, email text, mobile text, date_of_birth date, attendance_rules jsonb
)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select e.id, s.id, e.institution_id, i.name, e.enrolment_no, e.status::text, e.admitted_on,
         pr.code || ' ' || v.version_label, v.period_count, b.code, d.code,
         s.first_name, s.middle_name, s.last_name, s.email::text, s.mobile, s.date_of_birth, rv.rules -> 'attendance'
    from stu.enrolments e
    join stu.students s on s.id = e.student_id
    join org.institutions i on i.id = e.institution_id
    join acad.programme_versions v on v.id = e.programme_version_id
    join acad.programmes pr on pr.id = v.programme_id
    join acad.batches b on b.id = e.batch_id
    left join acad.divisions d on d.id = e.division_id
    join acad.regulation_versions rv on rv.id = e.regulation_version_id
   where s.id in (select portal.my_student_ids())
   order by e.admitted_on desc, e.enrolment_no
$$;

-- The weekly timetable of the student's class in terms that cover the given date (default: today
-- in the institution's own time zone).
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
   where e.id = p_enrolment
   order by sl.weekday, sl.start_time, sub.code;
end $$;

-- Attendance tallies per term and subject (lectures not cancelled), for the regulation's rules to judge.
create or replace function portal.my_attendance(p_enrolment uuid)
returns table (term_id uuid, term_label text, start_date date, subject_code text, subject_name text, conducted int, present int, excused int)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select t.id, t.label::text, t.start_date, sub.code::text, sub.name::text, count(*)::int,
         (count(*) filter (where sc.kind = 'present'))::int, (count(*) filter (where sc.kind = 'excused'))::int
    from att.marks m
    join tt.lectures l on l.id = m.lecture_id and l.status <> 'cancelled'
    join att.status_codes sc on sc.id = m.status_code_id
    join acad.academic_terms t on t.id = l.term_id
    join acad.subjects sub on sub.id = l.subject_id
   where m.enrolment_id = p_enrolment
   group by t.id, t.label, t.start_date, sub.code, sub.name
   order by t.start_date, sub.code;
end $$;

-- Published results only, the latest revision of each period.
create or replace function portal.my_results(p_enrolment uuid)
returns table (
  period_seq int, revision int, published_at timestamptz, status text, sgpa float8, cgpa float8,
  credits_attempted float8, credits_earned float8, backlogs int, subjects jsonb
)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select rr.period_seq, rr.revision, rr.published_at, r.status::text, r.sgpa::float8, r.cgpa::float8,
         r.credits_attempted::float8, r.credits_earned::float8, r.backlogs, r.subjects
    from exm.results r join exm.result_runs rr on rr.id = r.run_id
   where r.enrolment_id = p_enrolment and rr.status = 'published'
   order by rr.period_seq;
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
