-- PLC-01: pre-placement talks and placement training. The placement office schedules a session
-- (a company's pre-placement talk, or training such as aptitude practice or mock interviews) for
-- chosen batches, with a time, a venue or online link and optional places. Publishing tells the
-- students of those batches; they register and cancel on the portal before it starts; once it
-- starts the office marks who attended. Cancelling tells everyone registered.

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('placement.session', 'Pre-placement talks and training', 'Students of the batches a session is for', true)
on conflict (kind) do nothing;

create type plc.session_kind as enum ('talk', 'training');
create type plc.session_status as enum ('draft', 'published', 'cancelled');

create table plc.sessions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  kind plc.session_kind not null,
  title text not null check (length(title) between 2 and 200),
  description text not null default '' check (length(description) <= 5000),
  -- The company giving a pre-placement talk.
  employer_id uuid references plc.employers (id),
  batch_ids uuid[] not null check (cardinality(batch_ids) between 1 and 50),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  venue text check (venue is null or length(venue) between 2 and 200),
  online_url text check (online_url is null or online_url ~ '^https://'),
  capacity int check (capacity is null or capacity between 1 and 5000),
  status plc.session_status not null default 'draft',
  published_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (ends_at > starts_at),
  check (venue is not null or online_url is not null),
  check (kind = 'talk' or employer_id is null),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index sessions_inst_idx on plc.sessions (institution_id, starts_at desc);

create or replace function plc.check_session() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'only a draft session can be deleted; cancel it instead' using errcode = '55000';
    end if;
    return old;
  end if;
  if new.employer_id is not null and not exists (select 1 from plc.employers e where e.id = new.employer_id and e.institution_id = new.institution_id) then
    raise exception 'employer not found' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(new.batch_ids) b where not exists (select 1 from acad.batches x where x.id = b and x.institution_id = new.institution_id)) then
    raise exception 'batch not found' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new session starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a session stays with its institution' using errcode = '55000';
  end if;
  if old.status = 'cancelled' then
    raise exception 'this session is cancelled' using errcode = '55000';
  end if;
  if old.status = 'published' and new.status = 'published'
     and (new.kind, new.employer_id, new.batch_ids, new.starts_at) is distinct from (old.kind, old.employer_id, old.batch_ids, old.starts_at) then
    raise exception 'a published session keeps its kind, company, batches and start; cancel it and schedule another' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_session before insert or update or delete on plc.sessions for each row execute function plc.check_session();
create trigger touch before update on plc.sessions for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.sessions for each row execute function ops.audit_row();
alter table plc.sessions enable row level security;
create policy rw on plc.sessions for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on plc.sessions to ucmaqs_app;
grant update (kind, title, description, employer_id, batch_ids, starts_at, ends_at, venue, online_url, capacity, updated_by) on plc.sessions to ucmaqs_app;

create table plc.session_registrations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  session_id uuid not null references plc.sessions (id),
  enrolment_id uuid not null references stu.enrolments (id),
  registered_at timestamptz not null default now(),
  cancelled_at timestamptz,
  -- Marked by the office once the session has started.
  attended boolean,
  marked_at timestamptz,
  unique (session_id, enrolment_id)
);
create trigger audit after insert or update or delete on plc.session_registrations for each row execute function ops.audit_row();
alter table plc.session_registrations enable row level security;
create policy read on plc.session_registrations for select using (app.can_see(group_id, institution_id));
grant select on plc.session_registrations to ucmaqs_app;

create or replace function plc.session_taken(p_session uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select count(*)::int from plc.session_registrations where session_id = p_session and cancelled_at is null
$$;
revoke execute on function plc.session_taken(uuid) from public;
grant execute on function plc.session_taken(uuid) to ucmaqs_app;

create or replace function plc.session_line(s plc.sessions) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select to_char(s.starts_at at time zone coalesce(i.timezone, 'Asia/Kolkata'), 'DD Mon YYYY HH24:MI') || ', ' || coalesce(s.venue, 'online')
    from org.institutions i where i.id = s.institution_id
$$;
revoke execute on function plc.session_line(plc.sessions) from public;

-- Publish: the students of its batches are told.
create or replace function plc.publish_session(p_session uuid, p_version int) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s plc.sessions;
  n int;
begin
  select * into s from plc.sessions where id = p_session for update;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  if s.version <> p_version then
    return null;
  end if;
  if s.status <> 'draft' then
    raise exception 'only a draft session can be published' using errcode = '55000';
  end if;
  if s.starts_at <= now() then
    raise exception 'this session has already started' using errcode = '55000';
  end if;
  update plc.sessions set status = 'published', published_at = now(), updated_by = app.current_user_id() where id = s.id;
  select ntf.send(coalesce(array_agg(ntf.enrolment_user(e.id)), '{}'), s.group_id, s.institution_id, 'placement.session',
                  case s.kind when 'talk' then 'Pre-placement talk: ' else 'Placement training: ' end || s.title,
                  plc.session_line(s) || '. Register in Placements.', '/portal/placements', s.id)
    into n
    from stu.enrolments e where e.batch_id = any (s.batch_ids) and e.status in ('admitted', 'active');
  return coalesce(n, 0);
end $$;
revoke execute on function plc.publish_session(uuid, int) from public;
grant execute on function plc.publish_session(uuid, int) to ucmaqs_app;

create or replace function plc.cancel_session(p_session uuid, p_version int, p_reason text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s plc.sessions;
begin
  select * into s from plc.sessions where id = p_session for update;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  if s.version <> p_version then
    return false;
  end if;
  if s.status <> 'published' then
    raise exception 'only a published session can be cancelled' using errcode = '55000';
  end if;
  if s.ends_at <= now() then
    raise exception 'this session is over' using errcode = '55000';
  end if;
  update plc.sessions set status = 'cancelled', cancel_reason = btrim(p_reason), updated_by = app.current_user_id() where id = s.id;
  perform ntf.send(coalesce(array_agg(ntf.enrolment_user(r.enrolment_id)), '{}'), s.group_id, s.institution_id, 'placement.session',
                   'Cancelled: ' || s.title, btrim(p_reason), '/portal/placements', app.uuid_v7())
    from plc.session_registrations r where r.session_id = s.id and r.cancelled_at is null;
  return true;
end $$;
revoke execute on function plc.cancel_session(uuid, int, text) from public;
grant execute on function plc.cancel_session(uuid, int, text) to ucmaqs_app;

-- Attendance, once it has started: [{"enrolmentId": ..., "attended": true}, ...] for registered students.
create or replace function plc.mark_session_attendance(p_session uuid, p_marks jsonb) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s plc.sessions;
  m jsonb;
  n int := 0;
begin
  select * into s from plc.sessions where id = p_session for update;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  if s.status <> 'published' then
    raise exception 'attendance is marked for a published session' using errcode = '55000';
  end if;
  if s.starts_at > now() then
    raise exception 'attendance can be marked once the session starts' using errcode = '55000';
  end if;
  for m in select * from jsonb_array_elements(p_marks) loop
    update plc.session_registrations set attended = (m ->> 'attended')::boolean, marked_at = now()
     where session_id = s.id and enrolment_id = (m ->> 'enrolmentId')::uuid and cancelled_at is null;
    if not found then
      raise exception 'only registered students can be marked' using errcode = '22023';
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function plc.mark_session_attendance(uuid, jsonb) from public;
grant execute on function plc.mark_session_attendance(uuid, jsonb) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The student

create or replace function portal.my_sessions(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'kind', s.kind, 'title', s.title, 'description', s.description, 'employer', (select name from plc.employers where id = s.employer_id),
      'startsAt', s.starts_at, 'endsAt', s.ends_at, 'venue', s.venue, 'onlineUrl', s.online_url, 'status', s.status, 'cancelReason', s.cancel_reason,
      'placesLeft', case when s.capacity is null then null else greatest(s.capacity - plc.session_taken(s.id), 0) end,
      'canRegister', s.status = 'published' and now() < s.starts_at,
      'registered', r.id is not null and r.cancelled_at is null, 'attended', r.attended
    ) order by s.starts_at)
      from plc.sessions s left join plc.session_registrations r on r.session_id = s.id and r.enrolment_id = p_enrolment
     where s.institution_id = e.institution_id and s.status <> 'draft' and e.batch_id = any (s.batch_ids)
       and (s.ends_at > now() - interval '30 days' or r.id is not null)), '[]'::jsonb);
end $$;
revoke execute on function portal.my_sessions(uuid) from public;
grant execute on function portal.my_sessions(uuid) to ucmaqs_app;

create or replace function portal.session_register(p_enrolment uuid, p_session uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  s plc.sessions;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into s from plc.sessions where id = p_session and institution_id = e.institution_id and status <> 'draft' and e.batch_id = any (batch_ids) for update;
  if s.id is null then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  if s.status <> 'published' or now() >= s.starts_at then
    raise exception 'registration for this session is closed' using errcode = '55000';
  end if;
  if e.status not in ('admitted', 'active') then
    raise exception 'only current students can register' using errcode = '55000';
  end if;
  if exists (select 1 from plc.session_registrations where session_id = s.id and enrolment_id = p_enrolment and cancelled_at is null) then
    return;
  end if;
  if s.capacity is not null and plc.session_taken(s.id) >= s.capacity then
    raise exception 'this session is full' using errcode = '55000';
  end if;
  insert into plc.session_registrations (group_id, institution_id, session_id, enrolment_id)
  values (s.group_id, s.institution_id, s.id, p_enrolment)
  on conflict (session_id, enrolment_id) do update set cancelled_at = null, registered_at = now();
end $$;
revoke execute on function portal.session_register(uuid, uuid) from public;
grant execute on function portal.session_register(uuid, uuid) to ucmaqs_app;

create or replace function portal.session_cancel(p_enrolment uuid, p_session uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s plc.sessions;
begin
  perform portal.assert_mine(p_enrolment);
  select * into s from plc.sessions where id = p_session;
  if s.id is null or not exists (select 1 from plc.session_registrations where session_id = s.id and enrolment_id = p_enrolment and cancelled_at is null) then
    raise exception 'registration not found' using errcode = 'P0002';
  end if;
  if now() >= s.starts_at then
    raise exception 'this session has started' using errcode = '55000';
  end if;
  update plc.session_registrations set cancelled_at = now() where session_id = s.id and enrolment_id = p_enrolment;
end $$;
revoke execute on function portal.session_cancel(uuid, uuid) from public;
grant execute on function portal.session_cancel(uuid, uuid) to ucmaqs_app;
