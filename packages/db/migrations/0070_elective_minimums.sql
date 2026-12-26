-- STU: minimum class sizes for electives.
--
-- A window may set, per elective subject, the fewest students it runs for. The office sees which
-- subjects fall short and may withdraw one with a reason: its registrations are dropped (unless
-- attendance or marks already exist), anyone waiting for it is told it will not run, and every
-- student who had chosen it is told to choose again (on the portal while the window is open, or
-- through the office). A withdrawn subject cannot be chosen or waited for; the office may offer it
-- again, and students then choose it afresh.

alter table stu.elective_windows add column minimums jsonb not null default '{}' check (jsonb_typeof(minimums) = 'object');
grant insert (minimums), update (minimums) on stu.elective_windows to ucmaqs_app;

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
  for k, v in select * from jsonb_each(new.minimums) loop
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 1 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
      raise exception 'minimum class sizes must be whole numbers of at least 1' using errcode = '22023';
    end if;
    if not exists (select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
                    where pp.programme_version_id = b.programme_version_id and pp.seq_no = new.period_seq and cs.is_elective
                      and cs.subject_id::text = k) then
      raise exception 'a minimum is set for a subject that is not an elective of this period' using errcode = '22023';
    end if;
    if new.seats ? k and (new.seats ->> k)::int < (v #>> '{}')::int then
      raise exception 'a subject''s minimum class size cannot be more than its seats' using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;

create table stu.elective_withdrawals (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  window_id uuid not null references stu.elective_windows (id),
  subject_id uuid not null references acad.subjects (id),
  reason text not null check (length(reason) between 5 and 500),
  -- Students registered when it was withdrawn.
  students int not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (window_id, subject_id)
);
create trigger audit after insert or update or delete on stu.elective_withdrawals for each row execute function ops.audit_row();
alter table stu.elective_withdrawals enable row level security;
create policy rw on stu.elective_withdrawals for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, delete on stu.elective_withdrawals to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('elective.withdrawn', 'Elective withdrawn', 'Students who chose or were waiting for it', false);

-- A withdrawn subject takes no registrations and no waiting students.
create or replace function stu.check_not_withdrawn() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from stu.elective_withdrawals x where x.window_id = new.window_id and x.subject_id = new.subject_id) then
    raise exception 'this subject has been withdrawn for this registration window' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger a_not_withdrawn before insert on stu.subject_registrations for each row execute function stu.check_not_withdrawn();
create trigger a_not_withdrawn before insert on stu.elective_waitlist for each row execute function stu.check_not_withdrawn();

-- Withdraws a subject that has fewer students than its minimum. The API checks the caller may
-- manage enrolments; this checks visibility and the shortfall.
create or replace function stu.withdraw_elective(p_window uuid, p_subject uuid, p_reason text) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w stu.elective_windows;
  s acad.subjects;
  v_n int;
  v_users uuid[];
  r record;
begin
  select * into w from stu.elective_windows where id = p_window for update;
  if w.id is null or not app.can_see(w.group_id, w.institution_id) then
    raise exception 'elective window not found' using errcode = 'P0002';
  end if;
  select * into s from acad.subjects where id = p_subject;
  if not (w.minimums ? p_subject::text) then
    raise exception 'set a minimum class size for this subject first' using errcode = '55000';
  end if;
  select count(*) into v_n from stu.subject_registrations where window_id = p_window and subject_id = p_subject and status = 'registered';
  if v_n >= (w.minimums ->> p_subject::text)::int then
    raise exception '% has % students, which meets its minimum of %', s.code, v_n, (w.minimums ->> p_subject::text) using errcode = '55000';
  end if;
  insert into stu.elective_withdrawals (group_id, institution_id, window_id, subject_id, reason, students, created_by)
  values (w.group_id, w.institution_id, p_window, p_subject, p_reason, v_n, app.current_user_id());
  -- Those waiting are passed over first, so dropping the registrations promotes no one.
  select array_agg(ntf.enrolment_user(q.enrolment_id)) into v_users from stu.elective_waitlist q
   where q.window_id = p_window and q.subject_id = p_subject and q.status = 'waiting';
  update stu.elective_waitlist set status = 'passed_over', note = s.code || ' will not run: ' || p_reason, updated_by = app.current_user_id()
   where window_id = p_window and subject_id = p_subject and status = 'waiting';
  for r in select id, enrolment_id from stu.subject_registrations where window_id = p_window and subject_id = p_subject and status = 'registered' loop
    update stu.subject_registrations set status = 'withdrawn', updated_by = app.current_user_id() where id = r.id;
    v_users := array_append(v_users, ntf.enrolment_user(r.enrolment_id));
  end loop;
  perform ntf.send(v_users, w.group_id, w.institution_id, 'elective.withdrawn', s.code || ' ' || s.name || ' will not run',
    p_reason || '. ' || case when lib.today(w.institution_id) <= w.closes_on then 'Choose another elective by ' || to_char(w.closes_on, 'DD Mon YYYY') || '.'
                             else 'The office will help you choose another elective.' end,
    '/portal/electives', (select x.id from stu.elective_withdrawals x where x.window_id = p_window and x.subject_id = p_subject));
  return v_n;
end $$;
revoke execute on function stu.withdraw_elective(uuid, uuid, text) from public;
grant execute on function stu.withdraw_elective(uuid, uuid, text) to ucmaqs_app;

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
                                                                                       and r.subject_id = sub.id and r.status = 'registered'),
                        'waitlistId', (select q.id from stu.elective_waitlist q where q.window_id = w.id and q.enrolment_id = e.id
                                                                                 and q.subject_id = sub.id and q.status = 'waiting'),
                        'waitlistPosition', (select count(*)::int from stu.elective_waitlist q, stu.elective_waitlist mine
                                              where mine.window_id = w.id and mine.enrolment_id = e.id and mine.subject_id = sub.id and mine.status = 'waiting'
                                                and q.window_id = w.id and q.subject_id = sub.id and q.status = 'waiting' and q.created_at <= mine.created_at),
                        'waiting', (select count(*)::int from stu.elective_waitlist q where q.window_id = w.id and q.subject_id = sub.id and q.status = 'waiting'),
                        'minimum', (w.minimums ->> sub.id::text)::int,
                        'withdrawn', (select x.reason from stu.elective_withdrawals x where x.window_id = w.id and x.subject_id = sub.id),
                        'waitlistNote', (select q.note from stu.elective_waitlist q where q.window_id = w.id and q.enrolment_id = e.id
                                          and q.subject_id = sub.id and q.status = 'passed_over' order by q.updated_at desc limit 1))
                      order by coalesce(cs.elective_group, ''), sub.code), '[]')
                 from acad.curriculum_subjects cs join acad.subjects sub on sub.id = cs.subject_id
                where cs.programme_period_id = pp.id and cs.is_elective))
           order by w.period_seq)
      from stu.elective_windows w
      join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id and pp.seq_no = w.period_seq
     where w.batch_id = e.batch_id and w.opens_on <= lib.today(w.institution_id)), '[]');
end $$;
