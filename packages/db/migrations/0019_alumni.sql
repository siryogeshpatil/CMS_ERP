-- Phase 6 module 4: alumni (SRS ALU-01): conversion on completion, alumni records, events and
-- contributions.
--
-- A completed enrolment is converted into an alumni record (the enrolment moves to 'alumni').
-- If the graduate already has an account, they get the alumni role with the 'self' scope at the
-- same time, so they can keep their own record up to date from the portal. Staff can also invite
-- an alumnus who has no account yet.
--
-- DPDP: an alumnus decides for themselves whether they may be contacted about events and
-- contributions, and whether fellow alumni may find them in the directory. Staff can take a
-- consent away (on request) but never give one. Invitations go only to alumni who allow contact.
-- Contributions get a receipt number when received, and a received contribution is final.

create schema alu;
grant usage on schema alu to ucmaqs_app;

create type alu.occupation as enum ('employed', 'self_employed', 'higher_studies', 'preparing', 'not_working', 'other');
create type alu.event_kind as enum ('reunion', 'talk', 'networking', 'mentoring', 'fundraiser', 'other');
create type alu.event_status as enum ('draft', 'published', 'cancelled', 'completed');
create type alu.registration_status as enum ('registered', 'cancelled', 'attended');
create type alu.contribution_kind as enum ('monetary', 'in_kind', 'service');
create type alu.contribution_status as enum ('pledged', 'received', 'cancelled');

-- ---------------------------------------------------------------------------
-- Alumni records

create table alu.alumni (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null unique references stu.enrolments (id),
  student_id uuid not null,
  graduation_year int not null check (graduation_year between 1950 and 2200),
  email citext check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  mobile text check (mobile is null or mobile ~ '^\+?[0-9]{10,15}$'),
  city text check (city is null or length(city) between 2 and 100),
  country text check (country is null or length(country) between 2 and 100),
  occupation alu.occupation,
  organisation text check (organisation is null or length(organisation) between 2 and 200),
  designation text check (designation is null or length(designation) between 2 and 200),
  linkedin_url text check (linkedin_url is null or (linkedin_url ~ '^https://[^\s]+$' and length(linkedin_url) <= 500)),
  achievements text check (achievements is null or length(achievements) <= 2000),
  -- Given only by the alumnus: may the institution contact them, and may fellow alumni find them.
  contact_consent boolean not null default false,
  directory_consent boolean not null default false,
  consent_updated_at timestamptz,
  self_updated_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (student_id, group_id) references stu.students (id, group_id)
);
create index alumni_inst_year_idx on alu.alumni (institution_id, graduation_year);
create index alumni_student_idx on alu.alumni (student_id);

create or replace function alu.check_alumni() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  v_user uuid;
begin
  if tg_op = 'INSERT' then
    select * into e from stu.enrolments where id = new.enrolment_id;
    if e.status is distinct from 'alumni' then
      raise exception 'only a completed enrolment can be converted to an alumni record' using errcode = '55000';
    end if;
    new.group_id := e.group_id;
    new.institution_id := e.institution_id;
    new.student_id := e.student_id;
    if new.contact_consent or new.directory_consent then
      raise exception 'only the alumnus can give consent, from their alumni portal' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.group_id, new.institution_id, new.enrolment_id, new.student_id)
     is distinct from (old.group_id, old.institution_id, old.enrolment_id, old.student_id) then
    raise exception 'an alumni record stays with its enrolment' using errcode = '55000';
  end if;
  if (new.contact_consent and not old.contact_consent) or (new.directory_consent and not old.directory_consent) then
    select user_id into v_user from stu.students where id = new.student_id;
    if v_user is null or v_user is distinct from app.current_user_id() then
      raise exception 'only the alumnus can give consent, from their alumni portal' using errcode = '55000';
    end if;
  end if;
  if (new.contact_consent, new.directory_consent) is distinct from (old.contact_consent, old.directory_consent) then
    new.consent_updated_at := now();
  end if;
  return new;
end $$;
create trigger check_alumni before insert or update on alu.alumni for each row execute function alu.check_alumni();
create trigger touch before update on alu.alumni for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.alumni for each row execute function ops.audit_row();
alter table alu.alumni enable row level security;
create policy rw on alu.alumni for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert on alu.alumni to ucmaqs_app;
grant update (graduation_year, email, mobile, city, country, occupation, organisation, designation, linkedin_url, achievements,
              contact_consent, directory_consent, updated_by) on alu.alumni to ucmaqs_app;

-- Alumni records of the signed-in user, while they hold an active alumni assignment in the group.
create or replace function alu.my_ids() returns setof uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id
    from alu.alumni a
    join stu.students s on s.id = a.student_id
    join iam.users u on u.id = s.user_id and u.status = 'active'
   where s.user_id = app.current_user_id()
     and exists (
       select 1 from iam.user_role_assignments x join iam.roles r on r.id = x.role_id
        where x.user_id = s.user_id and r.code = 'alumni' and x.scope_type = 'self'
          and x.group_id = a.group_id and x.revoked_at is null
          and (x.valid_from is null or x.valid_from <= now()) and (x.valid_to is null or x.valid_to > now())
     )
$$;
revoke execute on function alu.my_ids() from public;

create or replace function alu.assert_mine(p_alumni uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_alumni is null or p_alumni not in (select alu.my_ids()) then
    raise exception 'alumni record not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function alu.assert_mine(uuid) from public;

-- The account of an alumnus, if any, while it is active.
create or replace function alu.user_of(p_alumni uuid) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.user_id from alu.alumni a join stu.students s on s.id = a.student_id join iam.users u on u.id = s.user_id and u.status = 'active'
   where a.id = p_alumni
$$;
revoke execute on function alu.user_of(uuid) from public;

-- ---------------------------------------------------------------------------
-- Events

create table alu.events (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title text not null check (length(title) between 2 and 200),
  description text not null default '' check (length(description) <= 5000),
  kind alu.event_kind not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  venue text check (venue is null or length(venue) between 2 and 300),
  online_url text check (online_url is null or (online_url ~ '^https://[^\s]+$' and length(online_url) <= 500)),
  -- People in all (alumni plus their guests); null means no limit.
  capacity int check (capacity is null or capacity between 1 and 100000),
  max_guests int not null default 0 check (max_guests between 0 and 10),
  register_until timestamptz not null,
  -- Open to alumni who graduated in these years; null on a side means no limit.
  year_from int check (year_from is null or year_from between 1950 and 2200),
  year_to int check (year_to is null or year_to between 1950 and 2200),
  status alu.event_status not null default 'draft',
  published_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (ends_at > starts_at),
  check (register_until <= ends_at),
  check (venue is not null or online_url is not null),
  check (year_from is null or year_to is null or year_to >= year_from),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index events_inst_idx on alu.events (institution_id, starts_at desc);

create or replace function alu.check_event() returns trigger
language plpgsql as $$
begin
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
  if old.status <> 'draft' and (new.kind, new.year_from, new.year_to, new.max_guests)
       is distinct from (old.kind, old.year_from, old.year_to, old.max_guests) then
    raise exception 'who a published event is open to, and its guest limit, are fixed; cancel it and create another' using errcode = '55000';
  end if;
  if new.status = 'published' and old.status = 'draft' then
    new.published_at := now();
  end if;
  return new;
end $$;
create trigger check_event before insert or update on alu.events for each row execute function alu.check_event();
create trigger touch before update on alu.events for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.events for each row execute function ops.audit_row();
alter table alu.events enable row level security;
create policy rw on alu.events for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on alu.events to ucmaqs_app;
grant update (title, description, kind, starts_at, ends_at, venue, online_url, capacity, max_guests, register_until, year_from, year_to,
              status, updated_by) on alu.events to ucmaqs_app;

create or replace function alu.forbid_delete_published() returns trigger
language plpgsql as $$
begin
  if old.status <> 'draft' then
    raise exception 'only a draft event can be deleted' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger forbid_delete before delete on alu.events for each row execute function alu.forbid_delete_published();

create table alu.registrations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  event_id uuid not null references alu.events (id),
  alumni_id uuid not null,
  guests int not null default 0 check (guests between 0 and 10),
  status alu.registration_status not null default 'registered',
  registered_at timestamptz not null default now(),
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (event_id, alumni_id),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id)
);
create trigger touch before update on alu.registrations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.registrations for each row execute function ops.audit_row();
alter table alu.registrations enable row level security;
create policy read on alu.registrations for select using (app.can_see(group_id, institution_id));
grant select on alu.registrations to ucmaqs_app;

-- Is this alumnus within the event's graduation years?
create or replace function alu.open_to(e alu.events, p_year int) returns boolean
language sql immutable as $$
  select (e.year_from is null or p_year >= e.year_from) and (e.year_to is null or p_year <= e.year_to)
$$;

-- People (alumni plus guests) registered for an event.
create or replace function alu.headcount(p_event uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(sum(1 + guests), 0)::int from alu.registrations where event_id = p_event and status <> 'cancelled'
$$;
revoke execute on function alu.headcount(uuid) from public;
grant execute on function alu.headcount(uuid) to ucmaqs_app;

create or replace function alu.tell(p_users uuid[], p_group uuid, p_inst uuid, p_kind text, p_title text, p_body text, p_source uuid) returns int
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(p_users, p_group, p_inst, p_kind, p_title, p_body, '/portal/alumni', p_source)
$$;
revoke execute on function alu.tell(uuid[], uuid, uuid, text, text, text, uuid) from public;

-- Publish an event: every alumnus it is open to, who allows contact and has an account, is told.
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
                          where a.institution_id = e.institution_id and a.contact_consent and alu.open_to(e, a.graduation_year)),
                  e.group_id, e.institution_id, 'alumni.event', e.title,
                  'On ' || to_char(e.starts_at at time zone tz, 'DD Mon YYYY HH24:MI') || '. Register by '
                    || to_char(e.register_until at time zone tz, 'DD Mon YYYY HH24:MI') || '.', e.id);
end $$;
revoke execute on function alu.publish_event(uuid, int) from public;
grant execute on function alu.publish_event(uuid, int) to ucmaqs_app;

-- Cancel a published event with a reason; everyone registered is told.
create or replace function alu.cancel_event(p_event uuid, p_version int, p_reason text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e alu.events;
begin
  select * into e from alu.events where id = p_event for update;
  if e.id is null or not app.can_see(e.group_id, e.institution_id) then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if e.version <> p_version then
    return false;
  end if;
  if e.status <> 'published' then
    raise exception 'only a published event can be cancelled; delete a draft instead' using errcode = '55000';
  end if;
  update alu.events set status = 'cancelled', cancel_reason = btrim(p_reason), updated_by = app.current_user_id() where id = e.id;
  perform alu.tell(array(select alu.user_of(r.alumni_id) from alu.registrations r where r.event_id = e.id and r.status = 'registered'),
                   e.group_id, e.institution_id, 'alumni.event_cancelled', 'Event cancelled: ' || e.title, btrim(p_reason), e.id);
  return true;
end $$;
revoke execute on function alu.cancel_event(uuid, int, text) from public;
grant execute on function alu.cancel_event(uuid, int, text) to ucmaqs_app;

-- Record who attended, once the event has started: the listed registrations become 'attended'
-- and any other attended one goes back to 'registered'.
create or replace function alu.mark_attendance(p_event uuid, p_alumni uuid[]) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e alu.events;
  n int;
begin
  select * into e from alu.events where id = p_event for update;
  if e.id is null or not app.can_see(e.group_id, e.institution_id) then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if e.status not in ('published', 'completed') or e.starts_at > now() then
    raise exception 'attendance can be recorded only once the event has started' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(p_alumni) x where not exists (
               select 1 from alu.registrations r where r.event_id = e.id and r.alumni_id = x and r.status <> 'cancelled')) then
    raise exception 'everyone marked present must be registered for this event' using errcode = '55000';
  end if;
  update alu.registrations set status = 'registered', updated_by = app.current_user_id()
   where event_id = e.id and status = 'attended' and alumni_id <> all (p_alumni);
  update alu.registrations set status = 'attended', updated_by = app.current_user_id()
   where event_id = e.id and status = 'registered' and alumni_id = any (p_alumni);
  select count(*) into n from alu.registrations where event_id = e.id and status = 'attended';
  return n;
end $$;
revoke execute on function alu.mark_attendance(uuid, uuid[]) from public;
grant execute on function alu.mark_attendance(uuid, uuid[]) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Contributions

create table alu.receipt_series (
  institution_id uuid not null references org.institutions (id),
  year int not null,
  next_value int not null default 1 check (next_value > 0),
  primary key (institution_id, year)
);
alter table alu.receipt_series enable row level security;

create table alu.contributions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  alumni_id uuid not null,
  kind alu.contribution_kind not null,
  purpose text not null check (length(purpose) between 2 and 200),
  -- Rupees, for money only.
  amount numeric(14, 2) check (amount is null or amount > 0),
  description text check (description is null or length(description) <= 2000),
  status alu.contribution_status not null default 'pledged',
  pledged_by_self boolean not null default false,
  received_on date,
  payment_mode text check (payment_mode is null or length(payment_mode) between 2 and 40),
  payment_ref text check (payment_ref is null or length(payment_ref) between 2 and 100),
  receipt_no text,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((kind = 'monetary') = (amount is not null)),
  check (kind = 'monetary' or description is not null),
  check ((status = 'received') = (received_on is not null)),
  check ((status = 'received') = (receipt_no is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  unique (institution_id, receipt_no),
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id)
);
create index contributions_alumni_idx on alu.contributions (alumni_id);

create or replace function alu.check_contribution() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.group_id := (select group_id from alu.alumni where id = new.alumni_id);
    if new.status <> 'pledged' then
      raise exception 'a new contribution starts as pledged' using errcode = '55000';
    end if;
    return new;
  end if;
  if old.status <> 'pledged' then
    raise exception 'this contribution is %; it can no longer change', old.status using errcode = '55000';
  end if;
  if (new.group_id, new.institution_id, new.alumni_id, new.pledged_by_self) is distinct from (old.group_id, old.institution_id, old.alumni_id, old.pledged_by_self) then
    raise exception 'a contribution stays with its alumnus' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_contribution before insert or update on alu.contributions for each row execute function alu.check_contribution();
create trigger touch before update on alu.contributions for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.contributions for each row execute function ops.audit_row();
alter table alu.contributions enable row level security;
create policy rw on alu.contributions for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert on alu.contributions to ucmaqs_app;
grant update (kind, purpose, amount, description, status, cancel_reason, updated_by) on alu.contributions to ucmaqs_app;

-- Mark a pledge received: it gets the next receipt number of the institution for that year, and
-- the alumnus is told.
create or replace function alu.receive_contribution(p_id uuid, p_version int, p_on date, p_mode text, p_ref text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c alu.contributions;
  v_code text;
  v_n int;
  v_no text;
  v_year int := extract(year from p_on)::int;
begin
  select * into c from alu.contributions where id = p_id for update;
  if c.id is null or not app.can_see(c.group_id, c.institution_id) then
    raise exception 'contribution not found' using errcode = 'P0002';
  end if;
  if c.version <> p_version then
    return null;
  end if;
  if c.status <> 'pledged' then
    raise exception 'this contribution is already %', c.status using errcode = '55000';
  end if;
  if p_on > (now() at time zone (select coalesce(timezone, 'Asia/Kolkata') from org.institutions where id = c.institution_id))::date then
    raise exception 'a contribution cannot be received on a future date' using errcode = '55000';
  end if;
  insert into alu.receipt_series (institution_id, year) values (c.institution_id, v_year) on conflict do nothing;
  update alu.receipt_series set next_value = next_value + 1 where institution_id = c.institution_id and year = v_year
  returning next_value - 1 into v_n;
  select upper(code::text) into v_code from org.institutions where id = c.institution_id;
  v_no := v_code || '-ALU-' || v_year || '-' || lpad(v_n::text, 5, '0');
  -- The column grant leaves these out, so only this function can set them.
  update alu.contributions set status = 'received', received_on = p_on, payment_mode = nullif(btrim(p_mode), ''),
         payment_ref = nullif(btrim(p_ref), ''), receipt_no = v_no, updated_by = app.current_user_id()
   where id = c.id;
  perform alu.tell(array[alu.user_of(c.alumni_id)], c.group_id, c.institution_id, 'alumni.receipt', 'Thank you for your contribution',
                   'Receipt ' || v_no || ' for ' || c.purpose
                     || coalesce(' (Rs ' || to_char(c.amount, 'FM99,99,99,99,990.00') || ')', '') || '.', c.id);
  return v_no;
end $$;
revoke execute on function alu.receive_contribution(uuid, int, date, text, text) from public;
grant execute on function alu.receive_contribution(uuid, int, date, text, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The alumnus's own records (alumni portal)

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
                           from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id)
      ) order by ev.starts_at desc)
        from alu.events ev
       where ev.institution_id = a.institution_id and ev.status <> 'draft'
         and ((ev.status = 'published' and ev.ends_at > now() and alu.open_to(ev, a.graduation_year))
              or exists (select 1 from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id))), '[]'::jsonb),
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

create or replace function portal.alumni_update(p_alumni uuid, p_version int, p jsonb) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  n int;
begin
  perform alu.assert_mine(p_alumni);
  update alu.alumni set
    email = nullif(btrim(p ->> 'email'), ''), mobile = nullif(btrim(p ->> 'mobile'), ''), city = nullif(btrim(p ->> 'city'), ''),
    country = nullif(btrim(p ->> 'country'), ''), occupation = (p ->> 'occupation')::alu.occupation,
    organisation = nullif(btrim(p ->> 'organisation'), ''), designation = nullif(btrim(p ->> 'designation'), ''),
    linkedin_url = nullif(btrim(p ->> 'linkedinUrl'), ''), achievements = nullif(btrim(p ->> 'achievements'), ''),
    contact_consent = (p ->> 'contactConsent')::boolean, directory_consent = (p ->> 'directoryConsent')::boolean,
    self_updated_at = now(), updated_by = app.current_user_id()
   where id = p_alumni and version = p_version;
  get diagnostics n = row_count;
  return n = 1;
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
  if e.id is null or not (alu.open_to(e, a.graduation_year) or exists (select 1 from alu.registrations where event_id = e.id and alumni_id = a.id)) then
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

create or replace function portal.alumni_unregister(p_alumni uuid, p_event uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r alu.registrations;
  e alu.events;
begin
  perform alu.assert_mine(p_alumni);
  select * into r from alu.registrations where event_id = p_event and alumni_id = p_alumni for update;
  if r.id is null or r.status = 'cancelled' then
    raise exception 'you are not registered for this event' using errcode = '55000';
  end if;
  select * into e from alu.events where id = p_event;
  if r.status = 'attended' or now() >= e.starts_at then
    raise exception 'the event has started; registration can no longer be cancelled' using errcode = '55000';
  end if;
  update alu.registrations set status = 'cancelled', cancelled_at = now(), updated_by = app.current_user_id() where id = r.id;
end $$;

create or replace function portal.alumni_pledge(p_alumni uuid, p_kind alu.contribution_kind, p_purpose text, p_amount numeric, p_description text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
  v_id uuid;
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  insert into alu.contributions (group_id, institution_id, alumni_id, kind, purpose, amount, description, pledged_by_self, created_by, updated_by)
  values (a.group_id, a.institution_id, a.id, p_kind, btrim(p_purpose), p_amount, nullif(btrim(p_description), ''), true,
          app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

create or replace function portal.alumni_withdraw_pledge(p_alumni uuid, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c alu.contributions;
begin
  perform alu.assert_mine(p_alumni);
  select * into c from alu.contributions where id = p_id and alumni_id = p_alumni for update;
  if c.id is null then
    raise exception 'contribution not found' using errcode = 'P0002';
  end if;
  if c.status <> 'pledged' then
    raise exception 'this contribution is already %', c.status using errcode = '55000';
  end if;
  update alu.contributions set status = 'cancelled', cancel_reason = 'Withdrawn by the alumnus', updated_by = app.current_user_id() where id = c.id;
end $$;

-- Fellow alumni of the same institution who chose to be listed. Only someone listed can search.
create or replace function portal.alumni_directory(p_alumni uuid, p_query text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
  q text := nullif(btrim(p_query), '');
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  if not a.directory_consent then
    raise exception 'list yourself in the directory to search it' using errcode = '55000';
  end if;
  return coalesce((
    select jsonb_agg(x order by x ->> 'name')
      from (
        select jsonb_build_object('name', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'programme', pr.name,
                                  'graduationYear', o.graduation_year, 'occupation', o.occupation, 'organisation', o.organisation,
                                  'designation', o.designation, 'city', o.city, 'linkedinUrl', o.linkedin_url) as x
          from alu.alumni o
          join stu.students s on s.id = o.student_id
          join stu.enrolments e on e.id = o.enrolment_id
          join acad.programme_versions v on v.id = e.programme_version_id
          join acad.programmes pr on pr.id = v.programme_id
         where o.institution_id = a.institution_id and o.directory_consent and o.id <> a.id
           and (q is null or concat_ws(' ', s.first_name, s.middle_name, s.last_name, o.organisation, o.city, pr.name, o.graduation_year::text)
                             ilike '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
         limit 100) t), '[]'::jsonb);
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('alu.alumni.view', 'alu', 'See alumni records, events, contributions and alumni statistics', false),
  ('alu.alumni.manage', 'alu', 'Convert graduates to alumni, edit alumni records and give alumni portal access', false),
  ('alu.event.manage', 'alu', 'Create, publish and cancel alumni events and record attendance', false),
  ('alu.contribution.manage', 'alu', 'Record alumni contributions and issue receipts', false),
  ('alu.self.view', 'alu', 'Use the alumni portal to keep your own alumni record', false);

with grants (role_code, perms) as (values
  ('super_admin', array['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage']),
  ('group_admin', array['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage']),
  ('institution_admin', array['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage']),
  ('principal', array['alu.alumni.view', 'alu.event.manage']),
  ('vice_principal', array['alu.alumni.view']),
  ('placement_officer', array['alu.alumni.view', 'alu.event.manage']),
  ('accounts_officer', array['alu.alumni.view', 'alu.contribution.manage']),
  ('iqac_coordinator', array['alu.alumni.view']),
  ('accreditation_coordinator', array['alu.alumni.view']),
  ('group_management', array['alu.alumni.view']),
  ('auditor', array['alu.alumni.view']),
  ('alumni', array['alu.self.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
