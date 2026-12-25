-- EXM: re-exams for failed papers and improvement attempts (SRS PRG-03: the regulation version
-- defines improvement and its limits).
--
-- A group marks which exam types can be taken again (usually the university's end-semester papers).
-- The examination office opens a round (say "Re-exam, June 2027") with the last day to register.
-- From a period whose results are published, a student registers for a paper of a subject they
-- failed (a re-exam), or, where their regulation allows improvement, of a subject they passed,
-- within the regulation's number of improvement attempts. The office can also register every
-- student on the roll who failed a paper in one go. After the exam, the office records attendance
-- and marks; someone else approves them. Original marks are never overwritten: the period's results
-- are revised as usual and the revision uses the attempt. A re-exam's marks replace the earlier
-- ones when the student sat it; an improvement counts under the regulation's rule (best of, or
-- latest). Absence keeps the earlier marks.

alter table exm.exam_types add column reattemptable boolean not null default false;

create table exm.reexam_rounds (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(btrim(name)) between 2 and 120),
  registration_closes_on date not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, name),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create type exm.reattempt_kind as enum ('reexam', 'improvement');
create type exm.reattempt_status as enum ('registered', 'entered', 'approved', 'withdrawn');

create table exm.reattempts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  round_id uuid not null references exm.reexam_rounds (id),
  enrolment_id uuid not null references stu.enrolments (id),
  mark_id uuid not null references exm.marks (id),
  batch_id uuid not null,
  period_seq int not null,
  subject_id uuid not null,
  component_id uuid not null,
  kind exm.reattempt_kind not null,
  status exm.reattempt_status not null default 'registered',
  max_marks numeric(6, 2) not null,
  attendance exm.attendance,
  marks numeric(6, 2) check (marks is null or marks >= 0),
  registered_by uuid not null references iam.users (id),
  registered_at timestamptz not null default now(),
  entered_by uuid references iam.users (id),
  entered_at timestamptz,
  approved_by uuid references iam.users (id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (attendance is null or attendance in ('present', 'absent')),
  check ((attendance = 'present') = (marks is not null) or (attendance is null and marks is null)),
  check (marks is null or marks <= max_marks),
  check (status not in ('entered', 'approved') or (attendance is not null and entered_by is not null)),
  check (status <> 'approved' or approved_by is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
-- One attempt at a time per paper.
create unique index reattempts_pending on exm.reattempts (mark_id) where status in ('registered', 'entered');
create index reattempts_round_idx on exm.reattempts (round_id, status);
create index reattempts_enrolment_idx on exm.reattempts (enrolment_id);
create index reattempts_batch_idx on exm.reattempts (batch_id, period_seq) where status = 'approved';

-- The papers a student could take again: marks (present or absent, not exempt) from exam types that
-- can be taken again, on approved sheets, in periods with a published result for the student. The
-- kind follows the subject's standing in that published result; improvement lists the attempts used
-- and allowed under the student's regulation.
create or replace function exm.reattemptable(p_enrolment uuid)
returns table (mark_id uuid, batch_id uuid, period_seq int, subject_id uuid, subject_code text, subject_name text,
               component_id uuid, component_name text, max_marks numeric, kind exm.reattempt_kind, grade text,
               improvement_rule text, improvements_used int, improvements_allowed int, pending_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with e as (
    select en.id, en.batch_id, rv.rules
      from stu.enrolments en join acad.regulation_versions rv on rv.id = en.regulation_version_id
     where en.id = p_enrolment
  ), runs as (
    select rr.period_seq, rr.academic_year_id, r.subjects
      from exm.result_runs rr join e on e.batch_id = rr.batch_id
      join exm.results r on r.run_id = rr.id and r.enrolment_id = e.id
     where rr.status = 'published'
  ), x as (
    select m.id as mark_id, e.batch_id, p.period_seq, sub.id as subject_id, sub.code::text as subject_code, sub.name as subject_name,
           c.id as component_id, c.name as component_name, c.max_marks,
           (select (s ->> 'passed')::boolean from jsonb_array_elements(p.subjects) s where s ->> 'subjectId' = sub.id::text) as passed,
           (select s ->> 'grade' from jsonb_array_elements(p.subjects) s where s ->> 'subjectId' = sub.id::text) as grade,
           e.rules -> 'improvement' ->> 'rule' as improvement_rule,
           coalesce((e.rules -> 'improvement' ->> 'maxAttempts')::int, 0) as allowed
      from e join runs p on true
      join acad.batches b on b.id = e.batch_id
      join acad.programme_periods pp on pp.programme_version_id = b.programme_version_id and pp.seq_no = p.period_seq
      join acad.curriculum_subjects cs on cs.programme_period_id = pp.id
      join acad.subjects sub on sub.id = cs.subject_id
      join exm.schemes s on s.programme_version_id = b.programme_version_id and s.subject_id = sub.id
                        and s.academic_year_id = p.academic_year_id and s.status = 'approved'
      join exm.scheme_components c on c.scheme_id = s.id
      join exm.exam_types t on t.id = c.exam_type_id and t.reattemptable
      join exm.mark_sheets ms on ms.component_id = c.id and ms.batch_id = e.batch_id and ms.status = 'approved'
      join exm.marks m on m.sheet_id = ms.id and m.enrolment_id = e.id and m.attendance <> 'exempt'
  )
  select x.mark_id, x.batch_id, x.period_seq, x.subject_id, x.subject_code, x.subject_name, x.component_id, x.component_name, x.max_marks,
         case when x.passed then 'improvement' else 'reexam' end::exm.reattempt_kind, x.grade, x.improvement_rule,
         (select count(*)::int from exm.reattempts a where a.mark_id = x.mark_id and a.kind = 'improvement' and a.status <> 'withdrawn'),
         x.allowed,
         (select a.id from exm.reattempts a where a.mark_id = x.mark_id and a.status in ('registered', 'entered'))
    from x where x.passed is not null
$$;
revoke execute on function exm.reattemptable(uuid) from public;

-- Why a paper cannot be registered for now, or null when it can.
create or replace function exm.reattempt_blocked(p_pending uuid, p_kind exm.reattempt_kind, p_rule text, p_used int, p_allowed int) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case
    when p_pending is not null then 'you are already registered for this paper'
    when p_kind = 'improvement' and coalesce(p_rule, 'not_allowed') = 'not_allowed' then 'your regulation does not allow improvement attempts'
    when p_kind = 'improvement' and p_used >= p_allowed then
      'you have used the ' || p_allowed || ' improvement attempt' || case when p_allowed = 1 then '' else 's' end || ' your regulation allows'
  end
$$;

create or replace function exm.check_reattempt() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_me uuid := app.current_user_id();
begin
  if tg_op = 'INSERT' then
    new.status := 'registered';
    new.attendance := null; new.marks := null;
    new.entered_by := null; new.entered_at := null; new.approved_by := null; new.approved_at := null;
    return new;
  end if;
  if (new.round_id, new.enrolment_id, new.mark_id, new.kind, new.max_marks, new.registered_by, new.group_id, new.institution_id)
     is distinct from (old.round_id, old.enrolment_id, old.mark_id, old.kind, old.max_marks, old.registered_by, old.group_id, old.institution_id) then
    raise exception 'a registration cannot move' using errcode = '55000';
  end if;
  if old.status in ('approved', 'withdrawn') then
    raise exception 'this attempt is already %', old.status using errcode = '55000';
  end if;
  if new.status = 'entered' then
    if new.attendance is null then
      raise exception 'say whether the student sat the exam' using errcode = '22023';
    end if;
    if new.attendance = 'present' and new.marks is null then
      raise exception 'give the marks' using errcode = '22023';
    end if;
    if new.attendance = 'absent' then
      new.marks := null;
    end if;
    if new.marks > new.max_marks then
      raise exception 'marks cannot exceed the maximum of %', trim_scale(new.max_marks) using errcode = '22023';
    end if;
    new.entered_by := v_me;
    new.entered_at := now();
  elsif new.status = 'approved' then
    if old.status <> 'entered' or (new.attendance, new.marks) is distinct from (old.attendance, old.marks) then
      raise exception 'only entered marks can be approved, as they were entered' using errcode = '55000';
    end if;
    if v_me is not distinct from old.entered_by then
      raise exception 'someone other than the person who entered the marks must approve them' using errcode = '55000';
    end if;
    new.approved_by := v_me;
    new.approved_at := now();
  elsif new.status = 'withdrawn' then
    if old.status <> 'registered' then
      raise exception 'marks are already entered for this attempt' using errcode = '55000';
    end if;
  else
    raise exception 'an attempt cannot go back to registered' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_reattempt before insert or update on exm.reattempts for each row execute function exm.check_reattempt();

-- The student hears the approved marks.
create or replace function exm.on_reattempt() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_label text := (select sub.code || ' ' || c.name from acad.subjects sub, exm.scheme_components c where sub.id = new.subject_id and c.id = new.component_id);
  v_what text := case new.kind when 'reexam' then 'Re-exam' else 'Improvement' end;
begin
  if new.status = old.status or new.status <> 'approved' then
    return null;
  end if;
  perform ntf.send(array[ntf.enrolment_user(new.enrolment_id)], new.group_id, new.institution_id, 'exam.reattempt',
                   v_what || ' marks: ' || v_label,
                   case when new.attendance = 'absent' then 'You were marked absent, so your earlier marks stay.'
                        else 'You scored ' || trim_scale(new.marks) || ' out of ' || trim_scale(new.max_marks) || '. Your result will be revised.' end,
                   '/portal/results', new.id);
  return null;
end $$;
create trigger notify after update on exm.reattempts for each row execute function exm.on_reattempt();

insert into ntf.event_types (kind, label, recipients, can_opt_out) values ('exam.reattempt', 'Re-exam or improvement marks', 'The student', false);

create trigger touch before update on exm.reexam_rounds for each row execute function app.touch_row();
create trigger audit after insert or update or delete on exm.reexam_rounds for each row execute function ops.audit_row();
create trigger touch before update on exm.reattempts for each row execute function app.touch_row();
create trigger audit after insert or update or delete on exm.reattempts for each row execute function ops.audit_row();
alter table exm.reexam_rounds enable row level security;
alter table exm.reattempts enable row level security;
create policy rw on exm.reexam_rounds for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on exm.reattempts for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, name, registration_closes_on, created_by, updated_by),
      update (name, registration_closes_on, updated_by) on exm.reexam_rounds to ucmaqs_app;
grant select, update (status, attendance, marks, updated_by) on exm.reattempts to ucmaqs_app;

-- The office registers every student on the roll for each paper they failed, in one go. Papers a
-- student is already registered for are left as they are. Returns how many were added.
create or replace function exm.register_failed(p_round uuid, p_batch uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r exm.reexam_rounds;
  en record;
begin
  select * into r from exm.reexam_rounds where id = p_round;
  if r.id is null or not app.can_see(r.group_id, r.institution_id) then
    raise exception 'round not found' using errcode = 'P0002';
  end if;
  for en in select e.id from stu.enrolments e where e.institution_id = r.institution_id and e.status in ('admitted', 'active')
                                              and (p_batch is null or e.batch_id = p_batch) loop
    insert into exm.reattempts (group_id, institution_id, round_id, enrolment_id, mark_id, batch_id, period_seq, subject_id, component_id,
                                kind, max_marks, registered_by, updated_by)
    select r.group_id, r.institution_id, r.id, en.id, x.mark_id, x.batch_id, x.period_seq, x.subject_id, x.component_id,
           'reexam', x.max_marks, app.current_user_id(), app.current_user_id()
      from exm.reattemptable(en.id) x where x.kind = 'reexam' and x.pending_id is null;
  end loop;
  return (select count(*)::int from exm.reattempts where round_id = p_round and status <> 'withdrawn');
end $$;
revoke execute on function exm.register_failed(uuid, uuid) from public;
grant execute on function exm.register_failed(uuid, uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

create or replace function portal.my_reattempts(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  v_today date;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  v_today := (now() at time zone coalesce((select timezone from org.institutions where id = e.institution_id), 'Asia/Kolkata'))::date;
  return jsonb_build_object(
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'closesOn', r.registration_closes_on) order by r.registration_closes_on, r.name)
                          from exm.reexam_rounds r where r.institution_id = e.institution_id and r.registration_closes_on >= v_today), '[]'::jsonb),
    'papers', coalesce((select jsonb_agg(jsonb_build_object(
                 'markId', x.mark_id, 'periodSeq', x.period_seq, 'subjectCode', x.subject_code, 'subjectName', x.subject_name,
                 'componentName', x.component_name, 'kind', x.kind, 'grade', x.grade, 'blocked', exm.reattempt_blocked(x.pending_id, x.kind, x.improvement_rule, x.improvements_used, x.improvements_allowed))
                 order by x.period_seq, x.subject_code, x.component_name)
                 from exm.reattemptable(p_enrolment) x
                where x.pending_id is null and (x.kind = 'reexam' or coalesce(x.improvement_rule, 'not_allowed') <> 'not_allowed')), '[]'::jsonb),
    'attempts', coalesce((select jsonb_agg(jsonb_build_object(
                 'id', a.id, 'roundName', r.name, 'closesOn', r.registration_closes_on, 'open', r.registration_closes_on >= v_today,
                 'periodSeq', a.period_seq, 'subjectCode', sub.code, 'subjectName', sub.name, 'componentName', c.name,
                 'kind', a.kind, 'status', a.status, 'registeredAt', a.registered_at,
                 'attendance', case when a.status = 'approved' then a.attendance end,
                 'marks', case when a.status = 'approved' then a.marks end, 'maxMarks', a.max_marks)
                 order by a.registered_at desc)
                 from exm.reattempts a join exm.reexam_rounds r on r.id = a.round_id
                 join acad.subjects sub on sub.id = a.subject_id join exm.scheme_components c on c.id = a.component_id
                where a.enrolment_id = p_enrolment and a.status <> 'withdrawn'), '[]'::jsonb));
end $$;

create or replace function portal.register_reattempt(p_enrolment uuid, p_round uuid, p_mark uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  r exm.reexam_rounds;
  x record;
  v_blocked text;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into r from exm.reexam_rounds where id = p_round and institution_id = e.institution_id;
  if r.id is null then
    raise exception 'round not found' using errcode = 'P0002';
  end if;
  if r.registration_closes_on < (now() at time zone coalesce((select timezone from org.institutions where id = e.institution_id), 'Asia/Kolkata'))::date then
    raise exception 'registration for % closed on %', r.name, to_char(r.registration_closes_on, 'DD Mon YYYY') using errcode = '55000';
  end if;
  select * into x from exm.reattemptable(p_enrolment) t where t.mark_id = p_mark;
  if x.mark_id is null then
    raise exception 'mark not found' using errcode = 'P0002';
  end if;
  v_blocked := exm.reattempt_blocked(x.pending_id, x.kind, x.improvement_rule, x.improvements_used, x.improvements_allowed);
  if v_blocked is not null then
    raise exception '%', upper(left(v_blocked, 1)) || substr(v_blocked, 2) using errcode = '55000';
  end if;
  insert into exm.reattempts (group_id, institution_id, round_id, enrolment_id, mark_id, batch_id, period_seq, subject_id, component_id,
                              kind, max_marks, registered_by, updated_by)
  values (e.group_id, e.institution_id, r.id, p_enrolment, p_mark, x.batch_id, x.period_seq, x.subject_id, x.component_id,
          x.kind, x.max_marks, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

create or replace function portal.withdraw_reattempt(p_enrolment uuid, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_closes date;
  v_name text;
begin
  perform portal.assert_mine(p_enrolment);
  select r.registration_closes_on, r.name into v_closes, v_name
    from exm.reattempts a join exm.reexam_rounds r on r.id = a.round_id
   where a.id = p_id and a.enrolment_id = p_enrolment and a.status = 'registered';
  if v_closes is null then
    raise exception 'registration not found' using errcode = 'P0002';
  end if;
  if v_closes < (now() at time zone coalesce((select o.timezone from org.institutions o join stu.enrolments en on en.institution_id = o.id where en.id = p_enrolment), 'Asia/Kolkata'))::date then
    raise exception 'registration for % closed on %; ask the examination office', v_name, to_char(v_closes, 'DD Mon YYYY') using errcode = '55000';
  end if;
  update exm.reattempts set status = 'withdrawn', updated_by = app.current_user_id() where id = p_id;
end $$;

revoke execute on function portal.my_reattempts(uuid), portal.register_reattempt(uuid, uuid, uuid), portal.withdraw_reattempt(uuid, uuid) from public;
grant execute on function portal.my_reattempts(uuid), portal.register_reattempt(uuid, uuid, uuid), portal.withdraw_reattempt(uuid, uuid) to ucmaqs_app;
