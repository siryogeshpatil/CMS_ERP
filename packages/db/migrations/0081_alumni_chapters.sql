-- ALU-01: alumni chapters by city. Each institution keeps its chapters (Pune, Bengaluru, Dubai…);
-- alumni join and leave them from the portal, and only they can. Fellow members see each other's
-- names only if they are listed in the alumni directory; those who manage alumni see every member.
-- An event can be for one chapter: only its members are told when it opens, see it and can
-- register.

create table alu.chapters (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(name) between 2 and 120),
  city text not null check (length(city) between 2 and 100),
  description text not null default '' check (length(description) <= 2000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index chapters_name_uq on alu.chapters (institution_id, lower(name));
create trigger touch before update on alu.chapters for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.chapters for each row execute function ops.audit_row();
alter table alu.chapters enable row level security;
create policy rw on alu.chapters for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert on alu.chapters to ucmaqs_app;
grant update (name, city, description, active, updated_by) on alu.chapters to ucmaqs_app;

create table alu.chapter_members (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  chapter_id uuid not null references alu.chapters (id),
  alumni_id uuid not null,
  joined_at timestamptz not null default now(),
  unique (chapter_id, alumni_id),
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id)
);
create trigger audit after insert or delete on alu.chapter_members for each row execute function ops.audit_row();
alter table alu.chapter_members enable row level security;
create policy read on alu.chapter_members for select using (app.can_see(group_id, institution_id));
grant select on alu.chapter_members to ucmaqs_app;

alter table alu.events add column chapter_id uuid references alu.chapters (id);
grant update (chapter_id) on alu.events to ucmaqs_app;

create or replace function alu.check_event() returns trigger
language plpgsql as $$
begin
  if new.chapter_id is not null and not exists (select 1 from alu.chapters c where c.id = new.chapter_id and c.institution_id = new.institution_id) then
    raise exception 'chapter not found' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new event starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'an event cannot move to another institution' using errcode = '55000';
  end if;
  if old.status in ('cancelled', 'completed') then
    raise exception 'this event is %; it can no longer change', old.status using errcode = '55000';
  end if;
  if new.status <> old.status and not (
       (old.status = 'draft' and new.status = 'published')
    or (old.status = 'published' and new.status in ('cancelled', 'completed'))) then
    raise exception 'a % event cannot become %', old.status, new.status using errcode = '55000';
  end if;
  if new.status = 'completed' and new.starts_at > now() then
    raise exception 'an event can be marked held only once it has started' using errcode = '55000';
  end if;
  -- Who it is open to, and how many guests each may bring, stay as they were when it was announced.
  if old.status <> 'draft' and (new.kind, new.year_from, new.year_to, new.max_guests, new.chapter_id)
       is distinct from (old.kind, old.year_from, old.year_to, old.max_guests, old.chapter_id) then
    raise exception 'who a published event is open to, and its guest limit, are fixed; cancel it and create another' using errcode = '55000';
  end if;
  if new.status = 'published' and old.status = 'draft' then
    new.published_at := now();
  end if;
  return new;
end $$;

-- Is this alumnus within the event's graduation years, and in its chapter if it has one?
create or replace function alu.open_to(e alu.events, a alu.alumni) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select alu.open_to(e, a.graduation_year)
     and (e.chapter_id is null or exists (select 1 from alu.chapter_members m where m.chapter_id = e.chapter_id and m.alumni_id = a.id))
$$;
revoke execute on function alu.open_to(alu.events, alu.alumni) from public;

-- Chapter events are announced to the chapter's members only.
create or replace function alu.publish_event(p_event uuid, p_version int) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e alu.events;
  tz text;
begin
  select * into e from alu.events where id = p_event for update;
  if e.id is null or not app.can_see(e.group_id, e.institution_id) then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if e.version <> p_version then
    return null;
  end if;
  if e.status <> 'draft' then
    raise exception 'only a draft event can be published' using errcode = '55000';
  end if;
  if e.register_until <= now() then
    raise exception 'registration for this event has already closed' using errcode = '55000';
  end if;
  update alu.events set status = 'published', updated_by = app.current_user_id() where id = e.id;
  select coalesce(timezone, 'Asia/Kolkata') into tz from org.institutions where id = e.institution_id;
  return alu.tell(array(select alu.user_of(a.id) from alu.alumni a
                          where a.institution_id = e.institution_id and a.contact_consent and alu.open_to(e, a)),
                  e.group_id, e.institution_id, 'alumni.event', e.title,
                  'On ' || to_char(e.starts_at at time zone tz, 'DD Mon YYYY HH24:MI') || '. Register by '
                    || to_char(e.register_until at time zone tz, 'DD Mon YYYY HH24:MI') || '.', e.id);
end $$;

create or replace function portal.alumni_register(p_alumni uuid, p_event uuid, p_guests int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
  e alu.events;
  r alu.registrations;
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  select * into e from alu.events where id = p_event and institution_id = a.institution_id and status <> 'draft' for update;
  if e.id is null or not (alu.open_to(e, a) or exists (select 1 from alu.registrations where event_id = e.id and alumni_id = a.id)) then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if e.status <> 'published' or now() >= e.register_until then
    raise exception 'registration for this event is closed' using errcode = '55000';
  end if;
  if coalesce(p_guests, 0) not between 0 and e.max_guests then
    raise exception 'you can bring at most % guest(s) to this event', e.max_guests using errcode = '22023';
  end if;
  select * into r from alu.registrations where event_id = e.id and alumni_id = a.id;
  if e.capacity is not null
     and alu.headcount(e.id) - coalesce(case when r.status <> 'cancelled' then 1 + r.guests end, 0) + 1 + coalesce(p_guests, 0) > e.capacity then
    raise exception 'not enough places left for this event' using errcode = '55000';
  end if;
  if r.id is null then
    insert into alu.registrations (group_id, institution_id, event_id, alumni_id, guests, created_by, updated_by)
    values (a.group_id, a.institution_id, e.id, a.id, coalesce(p_guests, 0), app.current_user_id(), app.current_user_id());
  elsif r.status = 'attended' then
    raise exception 'your attendance is already recorded' using errcode = '55000';
  else
    update alu.registrations set status = 'registered', guests = coalesce(p_guests, 0), cancelled_at = null,
           registered_at = case when r.status = 'cancelled' then now() else r.registered_at end, updated_by = app.current_user_id()
     where id = r.id;
  end if;
end $$;

-- The alumnus joins or leaves a chapter; only they can.
create or replace function portal.alumni_join_chapter(p_alumni uuid, p_chapter uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  if not exists (select 1 from alu.chapters where id = p_chapter and institution_id = a.institution_id and active) then
    raise exception 'chapter not found' using errcode = 'P0002';
  end if;
  insert into alu.chapter_members (group_id, institution_id, chapter_id, alumni_id) values (a.group_id, a.institution_id, p_chapter, a.id)
  on conflict (chapter_id, alumni_id) do nothing;
end $$;

create or replace function portal.alumni_leave_chapter(p_alumni uuid, p_chapter uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform alu.assert_mine(p_alumni);
  delete from alu.chapter_members where chapter_id = p_chapter and alumni_id = p_alumni;
  if not found then
    raise exception 'you are not in this chapter' using errcode = '55000';
  end if;
end $$;

create or replace function portal.my_alumni() returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'version', a.version, 'institutionName', i.name, 'programmeLabel', pr.code || ' ' || v.version_label, 'programmeName', pr.name,
    'enrolmentNo', e.enrolment_no, 'graduationYear', a.graduation_year,
    'name', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
    'email', a.email, 'mobile', a.mobile, 'city', a.city, 'country', a.country, 'occupation', a.occupation, 'organisation', a.organisation,
    'designation', a.designation, 'linkedinUrl', a.linkedin_url, 'achievements', a.achievements,
    'contactConsent', a.contact_consent, 'directoryConsent', a.directory_consent, 'consentUpdatedAt', a.consent_updated_at,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ev.id, 'title', ev.title, 'description', ev.description, 'kind', ev.kind, 'startsAt', ev.starts_at, 'endsAt', ev.ends_at,
        'venue', ev.venue, 'onlineUrl', ev.online_url, 'registerUntil', ev.register_until, 'maxGuests', ev.max_guests, 'status', ev.status,
        'cancelReason', ev.cancel_reason,
        'placesLeft', case when ev.capacity is null then null else greatest(ev.capacity - alu.headcount(ev.id), 0) end,
        'canRegister', ev.status = 'published' and now() < ev.register_until,
        'registration', (select jsonb_build_object('status', r.status, 'guests', r.guests, 'registeredAt', r.registered_at)
                           from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id),
        'chapter', (select c.name from alu.chapters c where c.id = ev.chapter_id)
      ) order by ev.starts_at desc)
        from alu.events ev
       where ev.institution_id = a.institution_id and ev.status <> 'draft'
         and ((ev.status = 'published' and ev.ends_at > now() and alu.open_to(ev, a))
              or exists (select 1 from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id))), '[]'::jsonb),
    -- Active chapters of the institution, and any the alumnus still belongs to. Members are named
    -- only to fellow members, and only those listed in the directory.
    'chapters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'city', c.city, 'description', c.description, 'active', c.active,
        'members', (select count(*)::int from alu.chapter_members m where m.chapter_id = c.id),
        'joined', exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id),
        'fellows', case when exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id) then coalesce((
            select jsonb_agg(jsonb_build_object('name', concat_ws(' ', fs.first_name, fs.middle_name, fs.last_name), 'graduationYear', f.graduation_year,
                                                'organisation', f.organisation, 'designation', f.designation) order by fs.first_name, fs.last_name)
              from alu.chapter_members m join alu.alumni f on f.id = m.alumni_id join stu.students fs on fs.id = f.student_id
             where m.chapter_id = c.id and f.id <> a.id and f.directory_consent), '[]'::jsonb) end
      ) order by c.city, c.name)
        from alu.chapters c
       where c.institution_id = a.institution_id
         and (c.active or exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id))), '[]'::jsonb),
    'contributions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'kind', c.kind, 'purpose', c.purpose, 'amount', c.amount, 'description', c.description, 'status', c.status,
        'receivedOn', c.received_on, 'receiptNo', c.receipt_no, 'createdAt', c.created_at, 'pledgedBySelf', c.pledged_by_self
      ) order by c.created_at desc)
        from alu.contributions c where c.alumni_id = a.id), '[]'::jsonb)
  ) order by a.graduation_year desc), '[]'::jsonb)
    from alu.alumni a
    join stu.enrolments e on e.id = a.enrolment_id
    join stu.students s on s.id = a.student_id
    join org.institutions i on i.id = a.institution_id
    join acad.programme_versions v on v.id = e.programme_version_id
    join acad.programmes pr on pr.id = v.programme_id
   where a.id in (select alu.my_ids())
$$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
