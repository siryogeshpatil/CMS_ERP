-- EXM-07: scheduled exams, hall tickets, seating plans and invigilator duty lists.
--
-- An exam session (say "December 2026 end-semester") belongs to an academic term and lists its
-- papers: a subject, the batches that write it, a date and a time. A batch never has two papers
-- at once. Hall tickets are made for every live enrolment of those batches; a ticket is withheld
-- when the session says so and the student's attendance for the term (by their own regulation's
-- rules) or overdue fees fall short, and the office can release or withhold one by hand, always
-- with a reason. Once the session is published its papers are fixed and students see their
-- tickets. Seating places each sitting's candidates in the session's rooms, alternating papers so
-- neighbours write different ones, and invigilators are put on duty by room and sitting, never
-- in two places at once.

create type exm.session_status as enum ('draft', 'published');
create type exm.ticket_status as enum ('issued', 'withheld');

create table exm.exam_sessions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  term_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9-]{2,16}$'),
  name text not null check (length(name) between 3 and 120),
  instructions text not null default '' check (length(instructions) <= 3000),
  withhold_for_attendance boolean not null default true,
  withhold_for_dues boolean not null default false,
  status exm.session_status not null default 'draft',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (term_id, institution_id) references acad.academic_terms (id, institution_id),
  check ((status = 'published') = (published_at is not null))
);

create table exm.exam_papers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  session_id uuid not null,
  subject_id uuid not null,
  exam_date date not null,
  starts_at time not null,
  ends_at time not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (ends_at > starts_at),
  unique (session_id, subject_id),
  unique (id, institution_id),
  foreign key (session_id, institution_id) references exm.exam_sessions (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id)
);
create index exam_papers_session_idx on exm.exam_papers (session_id, exam_date, starts_at);

create table exm.paper_batches (
  paper_id uuid not null references exm.exam_papers (id) on delete cascade,
  batch_id uuid not null references acad.batches (id),
  group_id uuid not null,
  institution_id uuid not null,
  primary key (paper_id, batch_id)
);
create index paper_batches_batch_idx on exm.paper_batches (batch_id);

create table exm.session_rooms (
  session_id uuid not null references exm.exam_sessions (id),
  room_id uuid not null references tt.rooms (id),
  group_id uuid not null,
  institution_id uuid not null,
  -- Seats used for exams, often fewer than the room holds; defaults to the room's capacity.
  seats int not null check (seats between 1 and 5000),
  primary key (session_id, room_id)
);

create table exm.hall_tickets (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  session_id uuid not null references exm.exam_sessions (id),
  enrolment_id uuid not null references stu.enrolments (id),
  number text not null,
  status exm.ticket_status not null,
  -- Why it was withheld, as worked out or as the office wrote it.
  withheld_reason text check (withheld_reason is null or length(withheld_reason) between 3 and 500),
  -- Set when the office released or withheld it by hand; regenerating then leaves it alone.
  decided_by uuid references iam.users (id),
  decided_reason text check (decided_reason is null or length(decided_reason) between 3 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (session_id, enrolment_id),
  unique (session_id, number),
  check ((status = 'withheld') = (withheld_reason is not null)),
  check ((decided_by is null) = (decided_reason is null))
);

create table exm.seats (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  paper_id uuid not null references exm.exam_papers (id) on delete cascade,
  ticket_id uuid not null references exm.hall_tickets (id) on delete cascade,
  room_id uuid not null references tt.rooms (id),
  seat_no int not null check (seat_no > 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (paper_id, ticket_id)
);
create index seats_room_idx on exm.seats (room_id, paper_id);

create table exm.invigilations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  session_id uuid not null references exm.exam_sessions (id),
  exam_date date not null,
  starts_at time not null,
  room_id uuid not null references tt.rooms (id),
  staff_user_id uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (session_id, exam_date, starts_at, room_id, staff_user_id)
);
create index invigilations_staff_idx on exm.invigilations (staff_user_id, exam_date);

-- ---------------------------------------------------------------------------
-- Checks

create or replace function exm.session_of(p_session uuid) returns exm.exam_sessions
language sql stable as $$ select * from exm.exam_sessions where id = p_session $$;

create or replace function exm.check_session() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status = 'published' and new.status = 'draft' then
      raise exception 'a published session cannot go back to draft' using errcode = '55000';
    end if;
    if old.status = 'published' and (new.term_id, new.withhold_for_attendance, new.withhold_for_dues) is distinct from (old.term_id, old.withhold_for_attendance, old.withhold_for_dues) then
      raise exception 'the term and the withholding rules are fixed once the session is published' using errcode = '55000';
    end if;
    if new.status = 'published' and old.status = 'draft' then
      if not exists (select 1 from exm.exam_papers where session_id = new.id) then
        raise exception 'add the papers before publishing' using errcode = '55000';
      end if;
      if not exists (select 1 from exm.hall_tickets where session_id = new.id) then
        raise exception 'make the hall tickets before publishing' using errcode = '55000';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger check_row before insert or update on exm.exam_sessions for each row execute function exm.check_session();

create or replace function exm.check_paper() returns trigger
language plpgsql as $$
declare
  s exm.exam_sessions;
  t acad.academic_terms;
begin
  s := exm.session_of(coalesce(new.session_id, old.session_id));
  if s.status = 'published' then
    raise exception 'the papers are fixed once the session is published' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  select * into t from acad.academic_terms where id = s.term_id;
  if new.exam_date < t.start_date or new.exam_date > t.end_date + 90 then
    raise exception 'the exam date must fall within the term or the 90 days after it' using errcode = '22023';
  end if;
  -- Moving a paper must not clash for the batches already on it.
  if tg_op = 'UPDATE' then
    perform exm.assert_no_clash(new.id, b.batch_id, new.exam_date, new.starts_at, new.ends_at) from exm.paper_batches b where b.paper_id = new.id;
  end if;
  return new;
end $$;
create trigger check_row before insert or update or delete on exm.exam_papers for each row execute function exm.check_paper();

create or replace function exm.assert_no_clash(p_paper uuid, p_batch uuid, p_date date, p_start time, p_end time) returns void
language plpgsql as $$
declare
  c text;
begin
  select sub.code into c
    from exm.paper_batches b join exm.exam_papers p on p.id = b.paper_id join acad.subjects sub on sub.id = p.subject_id
   where b.batch_id = p_batch and p.id <> p_paper and p.exam_date = p_date and p.starts_at < p_end and p.ends_at > p_start
   limit 1;
  if c is not null then
    raise exception 'the batch already writes % at that time', c using errcode = '22023';
  end if;
end $$;

create or replace function exm.check_paper_batch() returns trigger
language plpgsql as $$
declare
  p exm.exam_papers;
  s exm.exam_sessions;
  t acad.academic_terms;
  b acad.batches;
begin
  select * into p from exm.exam_papers where id = coalesce(new.paper_id, old.paper_id);
  s := exm.session_of(p.session_id);
  if s.status = 'published' then
    raise exception 'the papers are fixed once the session is published' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  select * into b from acad.batches where id = new.batch_id;
  if b.institution_id <> p.institution_id then
    raise exception 'the batch belongs to another institution' using errcode = '22023';
  end if;
  select * into t from acad.academic_terms where id = s.term_id;
  if t.programme_version_id is not null and t.programme_version_id <> b.programme_version_id then
    raise exception 'the batch % is not in the session''s term', b.code using errcode = '22023';
  end if;
  if not exists (
    select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
     where cs.subject_id = p.subject_id and pp.programme_version_id = b.programme_version_id and (t.period_seq is null or pp.seq_no = t.period_seq)
  ) then
    raise exception 'the subject is not in the curriculum of batch % for this term', b.code using errcode = '22023';
  end if;
  perform exm.assert_no_clash(p.id, new.batch_id, p.exam_date, p.starts_at, p.ends_at);
  new.group_id := p.group_id;
  new.institution_id := p.institution_id;
  return new;
end $$;
create trigger check_row before insert or update or delete on exm.paper_batches for each row execute function exm.check_paper_batch();

create or replace function exm.check_session_room() returns trigger
language plpgsql as $$
declare
  s exm.exam_sessions;
  r tt.rooms;
begin
  s := exm.session_of(new.session_id);
  select * into r from tt.rooms where id = new.room_id;
  if r.institution_id <> s.institution_id or r.status <> 'active' then
    raise exception 'the room is not an active room of this institution' using errcode = '22023';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  return new;
end $$;
create trigger check_row before insert or update on exm.session_rooms for each row execute function exm.check_session_room();

create or replace function exm.check_ticket() returns trigger
language plpgsql as $$
declare
  s exm.exam_sessions;
begin
  s := exm.session_of(new.session_id);
  if tg_op = 'INSERT' then
    if not exists (select 1 from stu.enrolments e where e.id = new.enrolment_id and e.institution_id = s.institution_id) then
      raise exception 'the enrolment belongs to another institution' using errcode = '22023';
    end if;
    new.group_id := s.group_id;
    new.institution_id := s.institution_id;
  elsif (new.session_id, new.enrolment_id, new.number) is distinct from (old.session_id, old.enrolment_id, old.number) then
    raise exception 'a hall ticket keeps its session, student and number' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_row before insert or update on exm.hall_tickets for each row execute function exm.check_ticket();

create or replace function exm.guard_ticket_delete() returns trigger
language plpgsql as $$
begin
  if (exm.session_of(old.session_id)).status = 'published' then
    raise exception 'hall tickets of a published session are kept' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger guard_delete before delete on exm.hall_tickets for each row execute function exm.guard_ticket_delete();

create or replace function exm.check_seat() returns trigger
language plpgsql as $$
declare
  p exm.exam_papers;
  t exm.hall_tickets;
begin
  select * into p from exm.exam_papers where id = new.paper_id;
  select * into t from exm.hall_tickets where id = new.ticket_id;
  if t.session_id <> p.session_id or t.status <> 'issued' then
    raise exception 'only an issued hall ticket of this session gets a seat' using errcode = '22023';
  end if;
  if not exists (select 1 from exm.session_rooms r where r.session_id = p.session_id and r.room_id = new.room_id and new.seat_no <= r.seats) then
    raise exception 'the seat is not in one of the session''s rooms' using errcode = '22023';
  end if;
  -- One candidate per seat at a sitting, whichever paper they write.
  if exists (
    select 1 from exm.seats x join exm.exam_papers q on q.id = x.paper_id
     where x.room_id = new.room_id and x.seat_no = new.seat_no and x.id <> new.id
       and q.exam_date = p.exam_date and q.starts_at < p.ends_at and q.ends_at > p.starts_at
  ) then
    raise exception 'that seat is already taken at this sitting' using errcode = '22023';
  end if;
  new.group_id := p.group_id;
  new.institution_id := p.institution_id;
  return new;
end $$;
create trigger check_row before insert or update on exm.seats for each row execute function exm.check_seat();

-- Staff of the institution: anyone holding a non-student role there or across its group.
create or replace function exm.is_staff(p_institution uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from iam.user_role_assignments a join iam.roles r on r.id = a.role_id join org.institutions i on i.id = p_institution
      join iam.users u on u.id = a.user_id and u.status = 'active'
     where a.user_id = p_user and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
       and r.code not in ('student', 'alumni')
       and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = i.id) or (a.scope_type = 'group' and a.group_id = i.group_id)))
$$;
revoke execute on function exm.is_staff(uuid, uuid) from public;
grant execute on function exm.is_staff(uuid, uuid) to ucmaqs_app;

create or replace function exm.check_invigilation() returns trigger
language plpgsql as $$
declare
  s exm.exam_sessions;
  v_end time;
  c text;
begin
  s := exm.session_of(new.session_id);
  select max(ends_at) into v_end from exm.exam_papers where session_id = new.session_id and exam_date = new.exam_date and starts_at = new.starts_at;
  if v_end is null then
    raise exception 'no paper of this session starts at that date and time' using errcode = '22023';
  end if;
  if not exists (select 1 from exm.session_rooms where session_id = new.session_id and room_id = new.room_id) then
    raise exception 'the room is not one of the session''s rooms' using errcode = '22023';
  end if;
  if not exm.is_staff(s.institution_id, new.staff_user_id) then
    raise exception 'the invigilator must be a member of staff of this institution' using errcode = '22023';
  end if;
  -- Never in two rooms at once, in any session.
  select r.code into c
    from exm.invigilations i join tt.rooms r on r.id = i.room_id
   where i.staff_user_id = new.staff_user_id and i.id <> new.id and i.exam_date = new.exam_date
     and i.starts_at < v_end
     and (select max(p.ends_at) from exm.exam_papers p where p.session_id = i.session_id and p.exam_date = i.exam_date and p.starts_at = i.starts_at) > new.starts_at
   limit 1;
  if c is not null then
    raise exception 'that invigilator is already on duty in % at that time', c using errcode = '22023';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  return new;
end $$;
create trigger check_row before insert or update on exm.invigilations for each row execute function exm.check_invigilation();

-- Telling students their hall ticket is ready when the session is published.
create or replace function ntf.on_exam_session() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.status = 'published' and old.status = 'draft' then
    perform ntf.send(
      (select array_agg(distinct ntf.enrolment_user(t.enrolment_id)) from exm.hall_tickets t where t.session_id = new.id and t.status = 'issued'),
      new.group_id, new.institution_id, 'exam.hall_ticket', 'Hall ticket ready: ' || new.name,
      'Your timetable, seats and hall ticket are in the portal', '/portal/hall-tickets', new.id);
    perform ntf.send(
      (select array_agg(distinct ntf.enrolment_user(t.enrolment_id)) from exm.hall_tickets t where t.session_id = new.id and t.status = 'withheld'),
      new.group_id, new.institution_id, 'exam.hall_ticket', 'Hall ticket withheld: ' || new.name,
      'See the reason in the portal and speak to the examination office', '/portal/hall-tickets', new.id);
  end if;
  return null;
end $$;
create trigger notify after update of status on exm.exam_sessions for each row execute function ntf.on_exam_session();
insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('exam.hall_ticket', 'Hall ticket ready or withheld', 'Students of the exam session', false);

-- ---------------------------------------------------------------------------
-- The student's own view (portal)

create or replace function portal.my_exam_sessions(p_enrolment uuid)
returns table (session_id uuid, session_name text, instructions text, ticket_id uuid, ticket_number text, ticket_status exm.ticket_status,
               withheld_reason text, papers jsonb)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select s.id, s.name, s.instructions, t.id, t.number, t.status, t.withheld_reason,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'date', p.exam_date, 'startsAt', to_char(p.starts_at, 'HH24:MI'), 'endsAt', to_char(p.ends_at, 'HH24:MI'),
                    'subjectCode', sub.code, 'subjectName', sub.name,
                    'room', case when t.status = 'issued' then r.code end, 'roomName', case when t.status = 'issued' then r.name end,
                    'seat', case when t.status = 'issued' then x.seat_no end)
                  order by p.exam_date, p.starts_at)
             from exm.exam_papers p join exm.paper_batches b on b.paper_id = p.id join acad.subjects sub on sub.id = p.subject_id
             join stu.enrolments e on e.id = t.enrolment_id and e.batch_id = b.batch_id
             left join exm.seats x on x.paper_id = p.id and x.ticket_id = t.id left join tt.rooms r on r.id = x.room_id
            where p.session_id = s.id), '[]')
    from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id
   where t.enrolment_id = p_enrolment and s.status = 'published'
   order by s.published_at desc;
end $$;
revoke execute on function portal.my_exam_sessions(uuid) from public;

-- What a hall ticket prints, for the student's own issued ticket of a published session.
create or replace function portal.my_hall_ticket(p_enrolment uuid, p_ticket uuid)
returns table (number text, session_name text, instructions text, institution_name text, name text, enrolment_no text, programme text, batch text, papers jsonb)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select t.number, s.name, s.instructions, i.name, concat_ws(' ', st.first_name, st.middle_name, st.last_name), e.enrolment_no::text, p.name, b.code::text,
         (select m.papers from portal.my_exam_sessions(p_enrolment) m where m.ticket_id = t.id)
    from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id join org.institutions i on i.id = s.institution_id
    join stu.enrolments e on e.id = t.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
   where t.id = p_ticket and t.enrolment_id = p_enrolment and s.status = 'published' and t.status = 'issued';
end $$;
revoke execute on function portal.my_hall_ticket(uuid, uuid) from public;
grant execute on function portal.my_hall_ticket(uuid, uuid) to ucmaqs_app;
grant execute on function portal.my_exam_sessions(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Touch, audit, row-level security, grants

do $$
declare t text;
begin
  foreach t in array array['exam_sessions', 'exam_papers', 'hall_tickets'] loop
    execute format('create trigger touch before update on exm.%I for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['exam_sessions', 'exam_papers', 'paper_batches', 'session_rooms', 'hall_tickets', 'seats', 'invigilations'] loop
    execute format('create trigger audit after insert or update or delete on exm.%I for each row execute function ops.audit_row()', t);
    execute format('alter table exm.%I enable row level security', t);
    execute format($p$create policy rw on exm.%I for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
-- An invigilator sees their own duties wherever they are.
create policy own on exm.invigilations for select using (staff_user_id = app.current_user_id());

grant select, insert, update, delete on exm.exam_sessions, exm.exam_papers, exm.paper_batches, exm.session_rooms, exm.hall_tickets, exm.seats, exm.invigilations to ucmaqs_app;
revoke delete on exm.exam_sessions from ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('exm.schedule.manage', 'exm', 'Schedule exam sessions and papers, make hall tickets, seat candidates and put invigilators on duty', false),
  ('exm.hall_ticket.release', 'exm', 'Release a withheld hall ticket or withhold one, with a reason', false);

with grants (role_code, perms) as (values
  ('super_admin', array['exm.schedule.manage', 'exm.hall_ticket.release']),
  ('group_admin', array['exm.schedule.manage', 'exm.hall_ticket.release']),
  ('institution_admin', array['exm.schedule.manage', 'exm.hall_ticket.release']),
  ('principal', array['exm.schedule.manage', 'exm.hall_ticket.release']),
  ('exam_controller', array['exm.schedule.manage', 'exm.hall_ticket.release'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
