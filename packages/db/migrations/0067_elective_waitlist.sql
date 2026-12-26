-- STU: a waitlist for full electives.
--
-- When an elective has no seats left, a student can join its waitlist while registration is open.
-- When a seat frees up (someone drops the subject, or the office adds seats), the first student
-- waiting is registered automatically and told; a student who can no longer take it (the group is
-- already full for them, or a prerequisite is missing) is passed over with the reason, and the next
-- one gets the seat. After registration closes the waitlist stops moving and the office decides.

alter table stu.subject_registrations drop constraint subject_registrations_source_check;
alter table stu.subject_registrations add constraint subject_registrations_source_check check (source in ('portal', 'office', 'waitlist'));

create table stu.elective_waitlist (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  window_id uuid not null references stu.elective_windows (id),
  enrolment_id uuid not null references stu.enrolments (id),
  subject_id uuid not null references acad.subjects (id),
  status text not null default 'waiting' check (status in ('waiting', 'registered', 'left', 'passed_over')),
  note text check (note is null or length(note) <= 500),
  registration_id uuid references stu.subject_registrations (id),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1
);
create unique index elective_waitlist_once on stu.elective_waitlist (window_id, enrolment_id, subject_id) where status = 'waiting';
create index elective_waitlist_queue on stu.elective_waitlist (window_id, subject_id, created_at) where status = 'waiting';
create trigger touch before update on stu.elective_waitlist for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.elective_waitlist for each row execute function ops.audit_row();
alter table stu.elective_waitlist enable row level security;
create policy see on stu.elective_waitlist for select using (app.can_see(group_id, institution_id));
grant select on stu.elective_waitlist to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('elective.waitlist', 'A seat from the elective waitlist', 'The student who was waiting', false);

-- Fills the free seats of one subject in one window from its waitlist, in order; returns how many
-- were registered.
create or replace function stu.promote_waitlist(p_window uuid, p_subject uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w stu.elective_windows;
  q stu.elective_waitlist;
  v_seats int;
  v_taken int;
  v_reg uuid;
  v_name text;
  n int := 0;
begin
  select * into w from stu.elective_windows where id = p_window;
  if w.id is null or lib.today(w.institution_id) not between w.opens_on and w.closes_on then
    return 0;
  end if;
  v_seats := (w.seats ->> p_subject::text)::int;
  select code || ' ' || name into v_name from acad.subjects where id = p_subject;
  loop
    if v_seats is not null then
      select count(*) into v_taken from stu.subject_registrations r where r.window_id = w.id and r.subject_id = p_subject and r.status = 'registered';
      exit when v_taken >= v_seats;
    end if;
    select * into q from stu.elective_waitlist x where x.window_id = w.id and x.subject_id = p_subject and x.status = 'waiting'
     order by x.created_at limit 1 for update skip locked;
    exit when q.id is null;
    begin
      insert into stu.subject_registrations (group_id, institution_id, window_id, enrolment_id, subject_id, elective_group, source, created_by, updated_by)
      values (w.group_id, w.institution_id, w.id, q.enrolment_id, p_subject, '', 'waitlist', q.created_by, q.created_by)
      returning id into v_reg;
      update stu.elective_waitlist set status = 'registered', registration_id = v_reg where id = q.id;
      perform ntf.send(array[ntf.enrolment_user(q.enrolment_id)], w.group_id, w.institution_id, 'elective.waitlist',
        'You have a seat in ' || v_name, 'A seat came free and you are now registered for it, from the waitlist.', '/portal/electives', q.id);
      n := n + 1;
    exception when others then
      update stu.elective_waitlist set status = 'passed_over', note = left(sqlerrm, 500) where id = q.id;
    end;
    q := null;
  end loop;
  return n;
end $$;
revoke execute on function stu.promote_waitlist(uuid, uuid) from public;

create or replace function stu.promote_on_drop() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.status = 'withdrawn' and old.status = 'registered' then
    perform stu.promote_waitlist(new.window_id, new.subject_id);
  end if;
  return null;
end $$;
create trigger promote_waitlist after update of status on stu.subject_registrations for each row execute function stu.promote_on_drop();

create or replace function stu.promote_on_seats() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_subject uuid;
begin
  for v_subject in select distinct x.subject_id from stu.elective_waitlist x where x.window_id = new.id and x.status = 'waiting' loop
    perform stu.promote_waitlist(new.id, v_subject);
  end loop;
  return null;
end $$;
create trigger promote_waitlist after update of seats, closes_on, opens_on on stu.elective_windows for each row execute function stu.promote_on_seats();

-- The student joins a full elective's waitlist while registration is open.
create or replace function portal.join_waitlist(p_enrolment uuid, p_window uuid, p_subject uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w stu.elective_windows;
  e stu.enrolments;
  v_seats int;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into w from stu.elective_windows where id = p_window and batch_id = e.batch_id;
  if w.id is null then
    raise exception 'window not found' using errcode = 'P0002';
  end if;
  if lib.today(w.institution_id) not between w.opens_on and w.closes_on or e.status not in ('admitted', 'active') then
    raise exception 'elective registration is not open' using errcode = '55000';
  end if;
  if not exists (select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
                  where pp.programme_version_id = e.programme_version_id and pp.seq_no = w.period_seq and cs.subject_id = p_subject and cs.is_elective) then
    raise exception 'this subject is not an elective of period %', w.period_seq using errcode = '22023';
  end if;
  if exists (select 1 from stu.subject_registrations r where r.window_id = w.id and r.enrolment_id = e.id and r.subject_id = p_subject and r.status = 'registered') then
    raise exception 'you are already registered for this subject' using errcode = '55000';
  end if;
  v_seats := (w.seats ->> p_subject::text)::int;
  if v_seats is null or (select count(*) from stu.subject_registrations r where r.window_id = w.id and r.subject_id = p_subject and r.status = 'registered') < v_seats then
    raise exception 'there are seats left; register instead' using errcode = '55000';
  end if;
  insert into stu.elective_waitlist (group_id, institution_id, window_id, enrolment_id, subject_id, created_by, updated_by)
  values (w.group_id, w.institution_id, w.id, e.id, p_subject, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'you are already on the waitlist for this subject' using errcode = '55000';
end $$;

create or replace function portal.leave_waitlist(p_enrolment uuid, p_waitlist uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  update stu.elective_waitlist set status = 'left', updated_by = app.current_user_id()
   where id = p_waitlist and enrolment_id = p_enrolment and status = 'waiting';
  if not found then
    raise exception 'waitlist entry not found' using errcode = 'P0002';
  end if;
end $$;

revoke execute on function portal.join_waitlist(uuid, uuid, uuid), portal.leave_waitlist(uuid, uuid) from public;
grant execute on function portal.join_waitlist(uuid, uuid, uuid), portal.leave_waitlist(uuid, uuid) to ucmaqs_app;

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

