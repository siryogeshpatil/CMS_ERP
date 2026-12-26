-- ALU-01: alumni mentoring of students. An alumnus offers to mentor (the areas they can help with,
-- a few words about themselves and how many students they will take at a time) from the alumni
-- portal. Students of the same institution see the offers in the student portal and ask for one
-- with a note, agreeing that their name, programme, batch and email go to that alumnus if they
-- accept. The alumnus accepts or declines with a reply; only once accepted does each side see the
-- other's email. Either side can end it. Students and alumni are told of each step; those who
-- manage alumni see who is mentoring whom, but not the notes.

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('alumni.mentoring', 'Mentoring request or answer', 'The alumnus or the student', true);

create table alu.mentor_offers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  alumni_id uuid not null unique,
  areas text not null check (length(areas) between 2 and 300),
  about text not null default '' check (length(about) <= 1000),
  capacity int not null check (capacity between 1 and 20),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id)
);
create trigger touch before update on alu.mentor_offers for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.mentor_offers for each row execute function ops.audit_row();
alter table alu.mentor_offers enable row level security;
create policy read on alu.mentor_offers for select using (app.can_see(group_id, institution_id));
grant select on alu.mentor_offers to ucmaqs_app;

create type alu.mentorship_status as enum ('requested', 'accepted', 'declined', 'withdrawn', 'ended');

create table alu.mentorships (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  offer_id uuid not null references alu.mentor_offers (id),
  alumni_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  note text not null check (length(note) between 10 and 1000),
  consent_text text not null,
  status alu.mentorship_status not null default 'requested',
  reply text check (reply is null or length(reply) <= 1000),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  ended_at timestamptz,
  ended_by text check (ended_by in ('student', 'alumnus')),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id)
);
-- One open request or mentorship between an alumnus and a student at a time.
create unique index mentorships_open_uq on alu.mentorships (alumni_id, enrolment_id) where status in ('requested', 'accepted');
create trigger touch before update on alu.mentorships for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.mentorships for each row execute function ops.audit_row('note', 'reply');
alter table alu.mentorships enable row level security;
create policy read on alu.mentorships for select using (app.can_see(group_id, institution_id));
grant select (id, group_id, institution_id, offer_id, alumni_id, enrolment_id, status, requested_at, decided_at, ended_at, ended_by, version)
  on alu.mentorships to ucmaqs_app;

create or replace function alu.mentor_taken(p_offer uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select count(*)::int from alu.mentorships where offer_id = p_offer and status = 'accepted'
$$;
revoke execute on function alu.mentor_taken(uuid) from public;
grant execute on function alu.mentor_taken(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The alumnus's side

create or replace function portal.alumni_set_offer(p_alumni uuid, p_areas text, p_about text, p_capacity int, p_active boolean) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  insert into alu.mentor_offers (group_id, institution_id, alumni_id, areas, about, capacity, active)
  values (a.group_id, a.institution_id, a.id, btrim(p_areas), coalesce(btrim(p_about), ''), p_capacity, p_active)
  on conflict (alumni_id) do update set areas = excluded.areas, about = excluded.about, capacity = excluded.capacity, active = excluded.active;
end $$;

create or replace function portal.alumni_answer_mentoring(p_alumni uuid, p_mentorship uuid, p_accept boolean, p_reply text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  m alu.mentorships;
  o alu.mentor_offers;
  v_name text;
begin
  perform alu.assert_mine(p_alumni);
  select * into m from alu.mentorships where id = p_mentorship and alumni_id = p_alumni for update;
  if m.id is null then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if m.status <> 'requested' then
    raise exception 'this request is already %', m.status using errcode = '55000';
  end if;
  select * into o from alu.mentor_offers where id = m.offer_id for update;
  if p_accept and alu.mentor_taken(o.id) >= o.capacity then
    raise exception 'you are already mentoring % students, as many as you offered; raise the number or end one first', o.capacity using errcode = '55000';
  end if;
  update alu.mentorships set status = case when p_accept then 'accepted' else 'declined' end::alu.mentorship_status,
         reply = nullif(btrim(coalesce(p_reply, '')), ''), decided_at = now()
   where id = m.id;
  select concat_ws(' ', s.first_name, s.middle_name, s.last_name) into v_name from alu.alumni a join stu.students s on s.id = a.student_id where a.id = p_alumni;
  perform ntf.send(array[ntf.enrolment_user(m.enrolment_id)], m.group_id, m.institution_id, 'alumni.mentoring',
                   case when p_accept then v_name || ' will mentor you' else v_name || ' cannot mentor you now' end,
                   coalesce(nullif(btrim(coalesce(p_reply, '')), ''), case when p_accept then 'You can now see each other''s email.' else 'You can ask another alumnus.' end),
                   '/portal/mentoring', app.uuid_v7());
end $$;

create or replace function portal.alumni_end_mentoring(p_alumni uuid, p_mentorship uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  m alu.mentorships;
begin
  perform alu.assert_mine(p_alumni);
  select * into m from alu.mentorships where id = p_mentorship and alumni_id = p_alumni for update;
  if m.id is null then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if m.status <> 'accepted' then
    raise exception 'only an ongoing mentorship can be ended' using errcode = '55000';
  end if;
  update alu.mentorships set status = 'ended', ended_at = now(), ended_by = 'alumnus' where id = m.id;
  perform ntf.send(array[ntf.enrolment_user(m.enrolment_id)], m.group_id, m.institution_id, 'alumni.mentoring', 'Your mentorship has ended',
                   'Your alumni mentor has ended the mentorship. Thank them, and ask another alumnus whenever you like.', '/portal/mentoring', app.uuid_v7());
end $$;

-- The alumnus's offer and the students who asked; a student's email only once accepted.
create or replace function portal.alumni_mentoring(p_alumni uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform alu.assert_mine(p_alumni);
  return jsonb_build_object(
    'offer', (select jsonb_build_object('areas', o.areas, 'about', o.about, 'capacity', o.capacity, 'active', o.active, 'taken', alu.mentor_taken(o.id))
                from alu.mentor_offers o where o.alumni_id = p_alumni),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'status', m.status, 'note', m.note, 'reply', m.reply, 'requestedAt', m.requested_at, 'decidedAt', m.decided_at, 'endedAt', m.ended_at,
        'student', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'programme', pr.name, 'batch', b.code,
        'email', case when m.status = 'accepted' then s.email end
      ) order by m.status <> 'requested', m.requested_at desc)
        from alu.mentorships m join stu.enrolments e on e.id = m.enrolment_id join stu.students s on s.id = e.student_id
        join acad.batches b on b.id = e.batch_id join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes pr on pr.id = v.programme_id
       where m.alumni_id = p_alumni), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- The student's side

create or replace function portal.my_mentoring(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return jsonb_build_object(
    -- Active offers with room, from alumni of the student's institution.
    'mentors', coalesce((
      select jsonb_agg(jsonb_build_object(
        'offerId', o.id, 'name', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'graduationYear', a.graduation_year, 'programme', pr.name,
        'organisation', a.organisation, 'designation', a.designation, 'city', a.city, 'areas', o.areas, 'about', o.about,
        'full', alu.mentor_taken(o.id) >= o.capacity,
        'asked', exists (select 1 from alu.mentorships m where m.offer_id = o.id and m.enrolment_id = p_enrolment and m.status in ('requested', 'accepted'))
      ) order by s.first_name, s.last_name)
        from alu.mentor_offers o join alu.alumni a on a.id = o.alumni_id join stu.students s on s.id = a.student_id
        join stu.enrolments ae on ae.id = a.enrolment_id join acad.programme_versions v on v.id = ae.programme_version_id
        join acad.programmes pr on pr.id = v.programme_id
       where o.institution_id = e.institution_id and o.active and alu.user_of(a.id) is not null), '[]'::jsonb),
    'mine', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'status', m.status, 'note', m.note, 'reply', m.reply, 'requestedAt', m.requested_at, 'decidedAt', m.decided_at, 'endedAt', m.ended_at,
        'mentor', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'organisation', a.organisation,
        'email', case when m.status = 'accepted' then a.email end
      ) order by m.requested_at desc)
        from alu.mentorships m join alu.alumni a on a.id = m.alumni_id join stu.students s on s.id = a.student_id
       where m.enrolment_id = p_enrolment), '[]'::jsonb));
end $$;

create or replace function portal.ask_mentor(p_enrolment uuid, p_offer uuid, p_note text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  o alu.mentor_offers;
  v_name text;
  v_student text;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  if e.status not in ('admitted', 'active') then
    raise exception 'only current students can ask for a mentor' using errcode = '55000';
  end if;
  select * into o from alu.mentor_offers where id = p_offer and institution_id = e.institution_id and active;
  if o.id is null or alu.user_of(o.alumni_id) is null then
    raise exception 'mentor not found' using errcode = 'P0002';
  end if;
  if alu.mentor_taken(o.id) >= o.capacity then
    raise exception 'this alumnus is mentoring as many students as they can for now' using errcode = '55000';
  end if;
  if (select count(*) from alu.mentorships where enrolment_id = p_enrolment and status = 'requested') >= 3 then
    raise exception 'you can have at most 3 requests waiting at a time' using errcode = '55000';
  end if;
  if exists (select 1 from alu.mentorships where offer_id = o.id and enrolment_id = p_enrolment and status in ('requested', 'accepted')) then
    raise exception 'you have already asked this alumnus' using errcode = '55000';
  end if;
  select concat_ws(' ', s.first_name, s.middle_name, s.last_name) into v_name from alu.alumni a join stu.students s on s.id = a.student_id where a.id = o.alumni_id;
  select concat_ws(' ', s.first_name, s.middle_name, s.last_name) into v_student from stu.students s where s.id = e.student_id;
  insert into alu.mentorships (group_id, institution_id, offer_id, alumni_id, enrolment_id, note, consent_text)
  values (o.group_id, o.institution_id, o.id, o.alumni_id, p_enrolment, btrim(p_note),
          'I agree that my name, programme, batch and email may be shared with ' || v_name || ' if they agree to mentor me.');
  perform ntf.send(array[alu.user_of(o.alumni_id)], o.group_id, o.institution_id, 'alumni.mentoring', 'A student asks you to mentor them',
                   v_student || ' has asked you to be their mentor.', '/portal/alumni', app.uuid_v7());
end $$;

create or replace function portal.leave_mentoring(p_enrolment uuid, p_mentorship uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  m alu.mentorships;
begin
  perform portal.assert_mine(p_enrolment);
  select * into m from alu.mentorships where id = p_mentorship and enrolment_id = p_enrolment for update;
  if m.id is null then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if m.status = 'requested' then
    update alu.mentorships set status = 'withdrawn', ended_at = now(), ended_by = 'student' where id = m.id;
  elsif m.status = 'accepted' then
    update alu.mentorships set status = 'ended', ended_at = now(), ended_by = 'student' where id = m.id;
    perform ntf.send(array[alu.user_of(m.alumni_id)], m.group_id, m.institution_id, 'alumni.mentoring', 'A mentorship has ended',
                     'A student you mentor has ended the mentorship.', '/portal/alumni', app.uuid_v7());
  else
    raise exception 'this request is already %', m.status using errcode = '55000';
  end if;
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
