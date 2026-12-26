-- PLC-01: interview scheduling. For a round of a drive, the placement office sets interview slots,
-- each with a start time, a length, a venue (a room, or an online meeting) and how many students it
-- takes, and books applicants who are waiting for that round into them. A student has one slot per
-- round: booking them again moves them. A student is never booked into two interviews at the same
-- time, across drives. Students are told of each booking, move and cancellation, and see their
-- interviews in the portal.

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('placement.interview', 'Placement interview booked or cancelled', 'The student', true);

create table plc.interview_slots (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  drive_id uuid not null references plc.drives (id),
  round_no int not null check (round_no between 1 and 10),
  starts_at timestamptz not null,
  minutes int not null check (minutes between 5 and 480),
  venue text not null check (length(venue) between 2 and 200),
  capacity int not null check (capacity between 1 and 500),
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index on plc.interview_slots (drive_id, starts_at);

create or replace function plc.check_slot() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from plc.interview_bookings where slot_id = old.id) then
      raise exception 'move or cancel the students booked into this slot first' using errcode = '55000';
    end if;
    return old;
  end if;
  select * into d from plc.drives where id = new.drive_id;
  if d.institution_id <> new.institution_id or d.group_id <> new.group_id then
    raise exception 'drive not found' using errcode = '22023';
  end if;
  if d.status not in ('open', 'closed') then
    raise exception 'interviews can be scheduled only for a published drive that is not over' using errcode = '55000';
  end if;
  if new.round_no > cardinality(d.rounds) then
    raise exception 'this drive has % rounds', cardinality(d.rounds) using errcode = '22023';
  end if;
  if new.starts_at <= now() then
    raise exception 'a slot must start in the future' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_slot before insert or delete on plc.interview_slots for each row execute function plc.check_slot();
create trigger audit after insert or delete on plc.interview_slots for each row execute function ops.audit_row();
alter table plc.interview_slots enable row level security;
create policy rw on plc.interview_slots for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on plc.interview_slots to ucmaqs_app;

create table plc.interview_bookings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  slot_id uuid not null references plc.interview_slots (id),
  application_id uuid not null references plc.applications (id),
  round_no int not null,
  booked_at timestamptz not null default now(),
  booked_by uuid references iam.users (id),
  unique (application_id, round_no)
);
create index on plc.interview_bookings (slot_id);
create trigger audit after insert or delete on plc.interview_bookings for each row execute function ops.audit_row();
alter table plc.interview_bookings enable row level security;
create policy read on plc.interview_bookings for select using (app.can_see(group_id, institution_id));
grant select on plc.interview_bookings to ucmaqs_app;

-- How a slot reads in a notice, in the institution's time zone.
create or replace function plc.slot_text(s plc.interview_slots) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select to_char(s.starts_at at time zone coalesce(i.timezone, 'Asia/Kolkata'), 'Dy DD Mon YYYY, HH24:MI') || ' at ' || s.venue
         || ' (' || s.minutes || ' minutes)' || coalesce('. ' || s.note, '')
    from org.institutions i where i.id = s.institution_id
$$;
revoke execute on function plc.slot_text(plc.interview_slots) from public;

-- Books applicants into a slot, moving any already booked for that round; returns how many.
create or replace function plc.book_interviews(p_slot uuid, p_applications uuid[]) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s plc.interview_slots;
  d plc.drives;
  a plc.applications;
  v_id uuid;
  v_clash text;
  n int := 0;
begin
  select * into s from plc.interview_slots where id = p_slot for update;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) then
    raise exception 'slot not found' using errcode = 'P0002';
  end if;
  select * into d from plc.drives where id = s.drive_id;
  if d.status not in ('open', 'closed') then
    raise exception 'this drive is over' using errcode = '55000';
  end if;
  if s.starts_at <= now() then
    raise exception 'this slot has already started' using errcode = '55000';
  end if;
  if cardinality(p_applications) = 0 or cardinality(p_applications) <> (select count(distinct x) from unnest(p_applications) x) then
    raise exception 'name each applicant once' using errcode = '22023';
  end if;
  for v_id in select x from unnest(p_applications) x loop
    select * into a from plc.applications where id = v_id and drive_id = d.id for update;
    if a.id is null then
      raise exception 'application not found in this drive' using errcode = '22023';
    end if;
    if a.status not in ('applied', 'in_process') or a.cleared_rounds <> s.round_no - 1 then
      raise exception 'an applicant is not waiting for %', d.rounds[s.round_no] using errcode = '55000';
    end if;
    if exists (select 1 from plc.interview_bookings b where b.application_id = a.id and b.round_no = s.round_no and b.slot_id = s.id) then
      continue;
    end if;
    select e.enrolment_no into v_clash
      from plc.interview_bookings b join plc.interview_slots o on o.id = b.slot_id join plc.applications oa on oa.id = b.application_id
      join stu.enrolments e on e.id = oa.enrolment_id
     where oa.enrolment_id = a.enrolment_id and not (b.application_id = a.id and b.round_no = s.round_no)
       and tstzrange(o.starts_at, o.starts_at + make_interval(mins => o.minutes)) && tstzrange(s.starts_at, s.starts_at + make_interval(mins => s.minutes))
     limit 1;
    if v_clash is not null then
      raise exception '% already has an interview at that time', v_clash using errcode = '55000';
    end if;
    delete from plc.interview_bookings where application_id = a.id and round_no = s.round_no;
    insert into plc.interview_bookings (group_id, institution_id, slot_id, application_id, round_no, booked_by)
    values (a.group_id, a.institution_id, s.id, a.id, s.round_no, app.current_user_id())
    returning id into v_id;
    perform plc.tell(a.enrolment_id, a.group_id, a.institution_id, 'placement.interview',
                     'Interview: ' || d.title || ', ' || d.rounds[s.round_no], plc.slot_text(s), v_id);
    n := n + 1;
  end loop;
  if (select count(*) from plc.interview_bookings where slot_id = s.id) > s.capacity then
    raise exception 'this slot takes % students', s.capacity using errcode = '55000';
  end if;
  return n;
end $$;
revoke execute on function plc.book_interviews(uuid, uuid[]) from public;
grant execute on function plc.book_interviews(uuid, uuid[]) to ucmaqs_app;

-- Cancels an applicant's interview for a round and tells them; false if they had none.
create or replace function plc.cancel_interview(p_application uuid, p_round int) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a plc.applications;
  b plc.interview_bookings;
  d plc.drives;
begin
  select * into a from plc.applications where id = p_application;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  delete from plc.interview_bookings where application_id = a.id and round_no = p_round returning * into b;
  if b.id is null then
    return false;
  end if;
  select * into d from plc.drives where id = a.drive_id;
  perform ntf.send(array[ntf.enrolment_user(a.enrolment_id)], a.group_id, a.institution_id, 'placement.interview',
                   'Interview cancelled: ' || d.title || ', ' || d.rounds[p_round],
                   'The placement office will tell you if it is rescheduled', '/portal/placements', app.uuid_v7());
  return true;
end $$;
revoke execute on function plc.cancel_interview(uuid, int) from public;
grant execute on function plc.cancel_interview(uuid, int) to ucmaqs_app;

-- Students see their interviews with each application.
create or replace function portal.my_placements(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return jsonb_build_object(
    'academics', (select jsonb_build_object('cgpa', a.cgpa, 'backlogs', a.backlogs, 'secondaryPct', a.secondary_pct, 'higherSecondaryPct', a.higher_secondary_pct)
                    from plc.academics(p_enrolment) a),
    -- Open drives for the student's batch, and closed ones they applied to.
    'drives', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'title', d.title, 'employer', m.name, 'sector', m.sector, 'website', m.website, 'description', d.description,
        'location', d.location, 'payMin', d.pay_min, 'payMax', d.pay_max, 'applyFrom', d.apply_from, 'applyUntil', d.apply_until, 'rounds', d.rounds,
        'status', d.status, 'canApply', d.status = 'open' and now() between d.apply_from and d.apply_until,
        'rules', jsonb_build_object('minCgpa', d.min_cgpa, 'maxBacklogs', d.max_backlogs, 'minSecondaryPct', d.min_secondary_pct,
                                    'minHigherSecondaryPct', d.min_higher_secondary_pct, 'openToPlaced', d.open_to_placed),
        'eligibility', plc.eligibility(d.id, p_enrolment),
        'application', (select jsonb_build_object('id', a.id, 'status', a.status, 'clearedRounds', a.cleared_rounds, 'appliedAt', a.applied_at,
                          'results', coalesce((select jsonb_agg(jsonb_build_object('round', d.rounds[rr.round_no], 'outcome', rr.outcome) order by rr.round_no)
                                                 from plc.round_results rr where rr.application_id = a.id), '[]'::jsonb),
                          'interviews', coalesce((select jsonb_agg(jsonb_build_object('round', d.rounds[b.round_no], 'startsAt', s.starts_at, 'minutes', s.minutes,
                                                                               'venue', s.venue, 'note', s.note) order by s.starts_at)
                                                    from plc.interview_bookings b join plc.interview_slots s on s.id = b.slot_id
                                                   where b.application_id = a.id), '[]'::jsonb),
                          'offer', (select jsonb_build_object('id', o.id, 'role', o.role, 'pay', o.pay, 'location', o.location, 'joiningDate', o.joining_date,
                                                              'endDate', o.end_date, 'status', o.status, 'respondBy', o.respond_by, 'offerRef', o.offer_ref)
                                      from plc.offers o where o.application_id = a.id))
                          from plc.applications a where a.drive_id = d.id and a.enrolment_id = p_enrolment)
      ) order by d.apply_until desc)
        from plc.drives d join plc.employers m on m.id = d.employer_id
       where d.institution_id = e.institution_id and d.status <> 'draft'
         and ((d.status = 'open' and e.batch_id = any (d.batch_ids))
              or exists (select 1 from plc.applications a where a.drive_id = d.id and a.enrolment_id = p_enrolment))), '[]'::jsonb),
    'internships', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'organisation', i.organisation, 'role', i.role, 'startDate', i.start_date, 'endDate', i.end_date,
                                          'stipend', i.stipend, 'mentorName', i.mentor_name, 'status', i.status) order by i.start_date desc)
        from plc.internships i where i.enrolment_id = p_enrolment), '[]'::jsonb));
end $$;

