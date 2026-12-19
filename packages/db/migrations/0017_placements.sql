-- Module 15: placements and internships (SRS PLC-01): employers, drives with eligibility
-- rules, applications, selection rounds, offers, internships and statistics.
--
-- A drive belongs to one institution and is open to chosen batches. Its eligibility rules
-- (minimum CGPA, most active backlogs, minimum Class 10 and Class 12 percentages) are data,
-- checked against the student's latest published result and previous education when the
-- student applies. Applying is the student's consent to share the listed details with the
-- employer (DPDP); the placement office sees only placement fields (no date of birth,
-- Aadhaar, category, guardians or fees).
--
-- Applications, round results and offers change only through the functions below, which
-- keep the selection order (round by round) and the institution's offer policy.

create schema plc;
grant usage on schema plc to ucmaqs_app;

create type plc.drive_kind as enum ('placement', 'internship');
create type plc.drive_status as enum ('draft', 'open', 'closed', 'completed', 'cancelled');
create type plc.application_status as enum ('applied', 'in_process', 'selected', 'rejected', 'withdrawn');
create type plc.offer_status as enum ('offered', 'accepted', 'declined', 'revoked');
create type plc.internship_status as enum ('ongoing', 'completed', 'dropped');

-- ---------------------------------------------------------------------------
-- Settings and employers

create table plc.settings (
  institution_id uuid primary key,
  group_id uuid not null,
  -- Most placement offers a student may accept (null = no limit). Drives marked
  -- "open to placed students" are open to them anyway, and accepting one is allowed.
  -- Internships do not count.
  max_accepted_offers int check (max_accepted_offers between 1 and 10),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on plc.settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.settings for each row execute function ops.audit_row();
alter table plc.settings enable row level security;
create policy rw on plc.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on plc.settings to ucmaqs_app;

create table plc.employers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  name text not null check (length(name) between 2 and 200),
  sector text check (sector is null or length(sector) <= 100),
  website text check (website is null or (website ~ '^https?://\S+$' and length(website) <= 500)),
  contact_name text check (contact_name is null or length(contact_name) <= 120),
  contact_email citext check (contact_email is null or contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone text check (contact_phone is null or contact_phone ~ '^\+?[0-9 -]{8,20}$'),
  notes text not null default '' check (length(notes) <= 2000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index employers_name_idx on plc.employers (institution_id, lower(name));
create trigger touch before update on plc.employers for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.employers for each row execute function ops.audit_row();
alter table plc.employers enable row level security;
create policy rw on plc.employers for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on plc.employers to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Drives

create table plc.drives (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  employer_id uuid not null references plc.employers (id),
  kind plc.drive_kind not null,
  title text not null check (length(title) between 2 and 200),
  description text not null default '' check (length(description) <= 5000),
  location text check (location is null or length(location) <= 200),
  -- Placement: cost to company in rupees a year. Internship: stipend in rupees a month.
  pay_min numeric(14, 2) check (pay_min is null or pay_min >= 0),
  pay_max numeric(14, 2) check (pay_max is null or pay_max >= 0),
  apply_from timestamptz not null,
  apply_until timestamptz not null,
  -- Selection rounds in order, for example {Aptitude test, Technical interview, HR interview}.
  rounds text[] not null check (cardinality(rounds) between 1 and 10),
  -- Eligibility
  batch_ids uuid[] not null check (cardinality(batch_ids) between 1 and 50),
  min_cgpa numeric(5, 2) check (min_cgpa is null or min_cgpa between 0 and 10),
  max_backlogs int check (max_backlogs is null or max_backlogs between 0 and 50),
  min_secondary_pct numeric(5, 2) check (min_secondary_pct is null or min_secondary_pct between 0 and 100),
  min_higher_secondary_pct numeric(5, 2) check (min_higher_secondary_pct is null or min_higher_secondary_pct between 0 and 100),
  open_to_placed boolean not null default false,
  status plc.drive_status not null default 'draft',
  opened_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (apply_until > apply_from),
  check (pay_min is null or pay_max is null or pay_max >= pay_min),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  check (array_position(rounds, null) is null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index drives_inst_idx on plc.drives (institution_id, apply_until desc);

create or replace function plc.check_drive() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if (select institution_id from plc.employers where id = new.employer_id) is distinct from new.institution_id then
    raise exception 'the employer belongs to another institution' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.batch_ids) b left join acad.batches x on x.id = b where x.institution_id is distinct from new.institution_id) then
    raise exception 'every batch must belong to the drive''s institution' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.rounds) r where length(btrim(r)) not between 2 and 80) then
    raise exception 'round names must be 2 to 80 characters' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new drive starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a drive cannot move to another institution' using errcode = '55000';
  end if;
  -- Status moves: draft -> open -> closed -> completed; anything not completed may be cancelled.
  if new.status <> old.status and not (
       (old.status = 'draft' and new.status in ('open', 'cancelled'))
    or (old.status = 'open' and new.status in ('closed', 'cancelled'))
    or (old.status = 'closed' and new.status in ('open', 'completed', 'cancelled'))) then
    raise exception 'a % drive cannot become %', old.status, new.status using errcode = '55000';
  end if;
  if old.status in ('completed', 'cancelled') then
    raise exception 'this drive is %; it can no longer change', old.status using errcode = '55000';
  end if;
  -- Once students can see it, the rules they applied under stay fixed.
  if old.status <> 'draft' and (new.employer_id, new.kind, new.rounds, new.batch_ids, new.min_cgpa, new.max_backlogs, new.min_secondary_pct,
       new.min_higher_secondary_pct, new.open_to_placed, new.apply_from)
       is distinct from (old.employer_id, old.kind, old.rounds, old.batch_ids, old.min_cgpa, old.max_backlogs, old.min_secondary_pct,
       old.min_higher_secondary_pct, old.open_to_placed, old.apply_from) then
    raise exception 'the eligibility, rounds and opening time of a published drive are fixed; cancel it and create another' using errcode = '55000';
  end if;
  if new.status = 'open' and old.status = 'draft' then
    new.opened_at := now();
  end if;
  return new;
end $$;
create trigger check_drive before insert or update on plc.drives for each row execute function plc.check_drive();
create trigger touch before update on plc.drives for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.drives for each row execute function ops.audit_row();
alter table plc.drives enable row level security;
create policy rw on plc.drives for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on plc.drives to ucmaqs_app;
grant update (title, description, location, pay_min, pay_max, apply_from, apply_until, rounds, batch_ids, min_cgpa, max_backlogs,
              min_secondary_pct, min_higher_secondary_pct, open_to_placed, employer_id, kind, status, cancel_reason, updated_by)
  on plc.drives to ucmaqs_app;

create or replace function plc.forbid_delete_published() returns trigger
language plpgsql as $$
begin
  if old.status <> 'draft' then
    raise exception 'only a draft drive can be deleted' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger forbid_delete before delete on plc.drives for each row execute function plc.forbid_delete_published();

-- ---------------------------------------------------------------------------
-- Applications, round results and offers

create table plc.applications (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  drive_id uuid not null references plc.drives (id),
  enrolment_id uuid not null references stu.enrolments (id),
  status plc.application_status not null default 'applied',
  cleared_rounds int not null default 0,
  -- What the student had when applying (eligibility evidence), and their consent to share it.
  cgpa numeric(5, 3),
  backlogs int,
  secondary_pct numeric(5, 2),
  higher_secondary_pct numeric(5, 2),
  consent_text text not null,
  applied_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (drive_id, enrolment_id)
);
create index applications_enrolment_idx on plc.applications (enrolment_id);
create trigger touch before update on plc.applications for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.applications for each row execute function ops.audit_row();
alter table plc.applications enable row level security;
create policy read on plc.applications for select using (app.can_see(group_id, institution_id));
grant select on plc.applications to ucmaqs_app;

create table plc.round_results (
  id uuid primary key default app.uuid_v7(),
  application_id uuid not null references plc.applications (id),
  group_id uuid not null,
  institution_id uuid not null,
  round_no int not null check (round_no between 1 and 10),
  outcome text not null check (outcome in ('cleared', 'not_cleared', 'absent')),
  note text check (note is null or length(note) <= 500),
  recorded_at timestamptz not null default now(),
  recorded_by uuid references iam.users (id),
  unique (application_id, round_no)
);
create or replace function plc.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'round results are final; they cannot be changed or deleted' using errcode = '42501';
end $$;
create trigger append_only before update or delete on plc.round_results for each row execute function plc.forbid_change();
create trigger audit after insert on plc.round_results for each row execute function ops.audit_row();
alter table plc.round_results enable row level security;
create policy read on plc.round_results for select using (app.can_see(group_id, institution_id));
grant select on plc.round_results to ucmaqs_app;

create table plc.offers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  application_id uuid not null unique references plc.applications (id),
  role text not null check (length(role) between 2 and 200),
  -- Placement: cost to company a year. Internship: stipend a month (0 for unpaid).
  pay numeric(14, 2) not null check (pay >= 0),
  location text check (location is null or length(location) <= 200),
  joining_date date,
  end_date date,
  offer_ref text check (offer_ref is null or length(offer_ref) <= 100),
  status plc.offer_status not null default 'offered',
  respond_by date,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid references iam.users (id),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_date is null or joining_date is null or end_date > joining_date)
);
create trigger touch before update on plc.offers for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.offers for each row execute function ops.audit_row();
alter table plc.offers enable row level security;
create policy read on plc.offers for select using (app.can_see(group_id, institution_id));
grant select on plc.offers to ucmaqs_app;

create table plc.internships (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  -- From an accepted internship offer, or recorded by the office (internships students found themselves).
  offer_id uuid unique references plc.offers (id),
  employer_id uuid references plc.employers (id),
  organisation text not null check (length(organisation) between 2 and 200),
  role text not null check (length(role) between 2 and 200),
  start_date date not null,
  end_date date not null,
  stipend numeric(12, 2) not null default 0 check (stipend >= 0),
  mentor_name text check (mentor_name is null or length(mentor_name) <= 120),
  status plc.internship_status not null default 'ongoing',
  outcome_note text check (outcome_note is null or length(outcome_note) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (end_date >= start_date),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index internships_enrolment_idx on plc.internships (enrolment_id);

create or replace function plc.check_internship() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if (select institution_id from stu.enrolments where id = new.enrolment_id) is distinct from new.institution_id then
    raise exception 'the student is not enrolled at this institution' using errcode = '55000';
  end if;
  if new.employer_id is not null and (select institution_id from plc.employers where id = new.employer_id) is distinct from new.institution_id then
    raise exception 'the employer belongs to another institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.enrolment_id, new.institution_id, new.offer_id) is distinct from (old.enrolment_id, old.institution_id, old.offer_id) then
    raise exception 'an internship cannot move to another student' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_internship before insert or update on plc.internships for each row execute function plc.check_internship();
create trigger touch before update on plc.internships for each row execute function app.touch_row();
create trigger audit after insert or update or delete on plc.internships for each row execute function ops.audit_row();
alter table plc.internships enable row level security;
create policy rw on plc.internships for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert on plc.internships to ucmaqs_app;
grant update (organisation, role, start_date, end_date, stipend, mentor_name, status, outcome_note, employer_id, updated_by) on plc.internships to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Eligibility

-- The student's latest published result (CGPA and backlogs) and best Class 10 and Class 12 percentages.
create or replace function plc.academics(p_enrolment uuid) returns table (cgpa numeric, backlogs int, secondary_pct numeric, higher_secondary_pct numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (select r.cgpa from exm.results r join exm.result_runs rr on rr.id = r.run_id
           where r.enrolment_id = p_enrolment and rr.status = 'published' order by rr.period_seq desc, rr.revision desc limit 1),
         (select r.backlogs from exm.results r join exm.result_runs rr on rr.id = r.run_id
           where r.enrolment_id = p_enrolment and rr.status = 'published' order by rr.period_seq desc, rr.revision desc limit 1),
         (select max(h.percentage) from stu.education_history h join stu.enrolments e on e.student_id = h.student_id
           where e.id = p_enrolment and h.level = 'secondary'),
         (select max(h.percentage) from stu.education_history h join stu.enrolments e on e.student_id = h.student_id
           where e.id = p_enrolment and h.level = 'higher_secondary')
$$;
revoke execute on function plc.academics(uuid) from public;

-- Placement offers a student has accepted at their institution.
create or replace function plc.accepted_offers(p_enrolment uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select count(*)::int from plc.offers o join plc.applications a on a.id = o.application_id join plc.drives d on d.id = a.drive_id
   where a.enrolment_id = p_enrolment and o.status = 'accepted' and d.kind = 'placement'
$$;
revoke execute on function plc.accepted_offers(uuid) from public;

-- Whether a student may apply to a drive, with every reason they may not.
create or replace function plc.eligibility(p_drive uuid, p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  e stu.enrolments;
  a record;
  v_reasons text[] := '{}';
  v_max int;
begin
  select * into d from plc.drives where id = p_drive;
  select * into e from stu.enrolments where id = p_enrolment;
  select * into a from plc.academics(p_enrolment);
  if e.status not in ('admitted', 'active') then
    v_reasons := array_append(v_reasons, 'Your enrolment is not current');
  end if;
  if not e.batch_id = any (d.batch_ids) then
    v_reasons := array_append(v_reasons, 'The drive is not open to your batch');
  end if;
  if d.min_cgpa is not null then
    if a.cgpa is null then
      v_reasons := array_append(v_reasons, ('Needs a CGPA of ' || d.min_cgpa || '; you have no published result yet'));
    elsif a.cgpa < d.min_cgpa then
      v_reasons := array_append(v_reasons, ('Needs a CGPA of ' || d.min_cgpa || '; yours is ' || round(a.cgpa, 2)));
    end if;
  end if;
  if d.max_backlogs is not null and coalesce(a.backlogs, 0) > d.max_backlogs then
    v_reasons := array_append(v_reasons, ('Allows at most ' || d.max_backlogs || ' backlogs; you have ' || a.backlogs));
  end if;
  if d.min_secondary_pct is not null and (a.secondary_pct is null or a.secondary_pct < d.min_secondary_pct) then
    v_reasons := array_append(v_reasons, ('Needs ' || d.min_secondary_pct || '% in Class 10' || coalesce('; yours is ' || a.secondary_pct || '%', '; not on record')));
  end if;
  if d.min_higher_secondary_pct is not null and (a.higher_secondary_pct is null or a.higher_secondary_pct < d.min_higher_secondary_pct) then
    v_reasons := array_append(v_reasons, ('Needs ' || d.min_higher_secondary_pct || '% in Class 12' || coalesce('; yours is ' || a.higher_secondary_pct || '%', '; not on record')));
  end if;
  select max_accepted_offers into v_max from plc.settings where institution_id = d.institution_id;
  if d.kind = 'placement' and v_max is not null and not d.open_to_placed and plc.accepted_offers(p_enrolment) >= v_max then
    v_reasons := array_append(v_reasons, 'You have already accepted a placement offer; this drive is not open to placed students');
  end if;
  return jsonb_build_object('eligible', cardinality(v_reasons) = 0, 'reasons', to_jsonb(v_reasons), 'cgpa', a.cgpa, 'backlogs', a.backlogs,
                            'secondaryPct', a.secondary_pct, 'higherSecondaryPct', a.higher_secondary_pct);
end $$;
revoke execute on function plc.eligibility(uuid, uuid) from public;

-- Current students of a drive's batches who meet its rules (for staff, inside their scope).
create or replace function plc.eligible_students(p_drive uuid) returns table (enrolment_id uuid, eligible boolean, reasons jsonb)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select e.id, (x.j ->> 'eligible')::boolean, x.j -> 'reasons'
    from plc.drives d join stu.enrolments e on e.batch_id = any (d.batch_ids) and e.status in ('admitted', 'active'),
         lateral (select plc.eligibility(d.id, e.id) as j) x
   where d.id = p_drive and app.can_see(d.group_id, d.institution_id)
$$;
revoke execute on function plc.eligible_students(uuid) from public;
grant execute on function plc.eligible_students(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Staff actions

create or replace function plc.tell(p_enrolment uuid, p_group uuid, p_inst uuid, p_kind text, p_title text, p_body text, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[ntf.enrolment_user(p_enrolment)], p_group, p_inst, p_kind, p_title, p_body, '/portal/placements', p_source)
$$;
revoke execute on function plc.tell(uuid, uuid, uuid, text, text, text, uuid) from public;

-- Publish a drive: it opens, and every eligible student is told.
create or replace function plc.open_drive(p_drive uuid, p_version int) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  emp text;
  n int;
begin
  select * into d from plc.drives where id = p_drive for update;
  if d.id is null or not app.can_see(d.group_id, d.institution_id) then
    raise exception 'drive not found' using errcode = 'P0002';
  end if;
  if d.version <> p_version then
    return null;
  end if;
  if d.status <> 'draft' then
    raise exception 'only a draft drive can be published' using errcode = '55000';
  end if;
  if d.apply_until <= now() then
    raise exception 'the application window has already ended' using errcode = '55000';
  end if;
  update plc.drives set status = 'open', updated_by = app.current_user_id() where id = d.id;
  select name into emp from plc.employers where id = d.employer_id;
  select ntf.send(coalesce(array_agg(ntf.enrolment_user(s.enrolment_id)), '{}'), d.group_id, d.institution_id, 'placement.drive',
                  emp || ': ' || d.title, 'Apply by ' || to_char(d.apply_until at time zone coalesce(i.timezone, 'Asia/Kolkata'), 'DD Mon YYYY HH24:MI'),
                  '/portal/placements', d.id)
    into n
    from plc.eligible_students(d.id) s, org.institutions i
   where s.eligible and i.id = d.institution_id
   group by i.timezone;
  return coalesce(n, 0);
end $$;
revoke execute on function plc.open_drive(uuid, int) from public;
grant execute on function plc.open_drive(uuid, int) to ucmaqs_app;

-- Cancel a drive with a reason: undecided applications close and applicants are told.
create or replace function plc.cancel_drive(p_drive uuid, p_version int, p_reason text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
begin
  select * into d from plc.drives where id = p_drive for update;
  if d.id is null or not app.can_see(d.group_id, d.institution_id) then
    raise exception 'drive not found' using errcode = 'P0002';
  end if;
  if d.version <> p_version then
    return false;
  end if;
  update plc.drives set status = 'cancelled', cancel_reason = btrim(p_reason), updated_by = app.current_user_id() where id = d.id;
  perform ntf.send(array(select ntf.enrolment_user(a.enrolment_id) from plc.applications a where a.drive_id = d.id and a.status <> 'withdrawn'),
                   d.group_id, d.institution_id, 'placement.cancelled', 'Drive cancelled: ' || d.title, btrim(p_reason), '/portal/placements', d.id);
  update plc.applications set status = 'rejected', updated_by = app.current_user_id() where drive_id = d.id and status in ('applied', 'in_process');
  return true;
end $$;
revoke execute on function plc.cancel_drive(uuid, int, text) from public;
grant execute on function plc.cancel_drive(uuid, int, text) to ucmaqs_app;

-- Record one round for several applicants: [{applicationId, outcome, note}]. Each must have
-- cleared every earlier round. Clearing the last round selects them.
create or replace function plc.record_round(p_drive uuid, p_round int, p_results jsonb) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  a plc.applications;
  r jsonb;
  v_outcome text;
  v_last boolean;
  v_rr uuid;
  n int := 0;
begin
  select * into d from plc.drives where id = p_drive for update;
  if d.id is null or not app.can_see(d.group_id, d.institution_id) then
    raise exception 'drive not found' using errcode = 'P0002';
  end if;
  if d.status <> 'closed' then
    raise exception 'close applications before recording round results' using errcode = '55000';
  end if;
  if p_round < 1 or p_round > cardinality(d.rounds) then
    raise exception 'this drive has % rounds', cardinality(d.rounds) using errcode = '22023';
  end if;
  v_last := p_round = cardinality(d.rounds);
  for r in select * from jsonb_array_elements(p_results) loop
    v_outcome := r ->> 'outcome';
    if v_outcome not in ('cleared', 'not_cleared', 'absent') then
      raise exception 'outcome must be cleared, not_cleared or absent' using errcode = '22023';
    end if;
    select * into a from plc.applications where id = (r ->> 'applicationId')::uuid and drive_id = d.id for update;
    if a.id is null then
      raise exception 'application not found in this drive' using errcode = '22023';
    end if;
    if a.status not in ('applied', 'in_process') or a.cleared_rounds <> p_round - 1 then
      raise exception 'an applicant is not waiting for round %', p_round using errcode = '55000';
    end if;
    insert into plc.round_results (application_id, group_id, institution_id, round_no, outcome, note, recorded_by)
    values (a.id, a.group_id, a.institution_id, p_round, v_outcome, nullif(btrim(coalesce(r ->> 'note', '')), ''), app.current_user_id())
    returning id into v_rr;
    update plc.applications
       set cleared_rounds = cleared_rounds + case when v_outcome = 'cleared' then 1 else 0 end,
           status = case when v_outcome <> 'cleared' then 'rejected'::plc.application_status
                         when v_last then 'selected' else 'in_process' end,
           updated_by = app.current_user_id()
     where id = a.id;
    perform plc.tell(a.enrolment_id, a.group_id, a.institution_id, 'placement.round',
                     d.title || ': ' || d.rounds[p_round],
                     case when v_outcome = 'cleared' and v_last then 'You have been selected'
                          when v_outcome = 'cleared' then 'You cleared this round; next: ' || d.rounds[p_round + 1]
                          when v_outcome = 'absent' then 'You were marked absent; your application has closed'
                          else 'You did not clear this round; your application has closed' end,
                     v_rr);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function plc.record_round(uuid, int, jsonb) from public;
grant execute on function plc.record_round(uuid, int, jsonb) to ucmaqs_app;

create or replace function plc.make_offer(p_application uuid, p_role text, p_pay numeric, p_location text, p_joining date, p_end date,
                                          p_ref text, p_respond_by date) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a plc.applications;
  d plc.drives;
  v_id uuid;
begin
  select * into a from plc.applications where id = p_application for update;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  if a.status <> 'selected' then
    raise exception 'only a selected applicant can be made an offer' using errcode = '55000';
  end if;
  select * into d from plc.drives where id = a.drive_id;
  if d.kind = 'internship' and (p_joining is null or p_end is null) then
    raise exception 'an internship offer needs its start and end dates' using errcode = '22023';
  end if;
  insert into plc.offers (group_id, institution_id, application_id, role, pay, location, joining_date, end_date, offer_ref, respond_by, created_by, updated_by)
  values (a.group_id, a.institution_id, a.id, btrim(p_role), p_pay, nullif(btrim(coalesce(p_location, '')), ''), p_joining, p_end,
          nullif(btrim(coalesce(p_ref, '')), ''), p_respond_by, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  perform plc.tell(a.enrolment_id, a.group_id, a.institution_id, 'placement.offer', 'Offer: ' || btrim(p_role),
                   (select name from plc.employers where id = d.employer_id) || coalesce('. Respond by ' || to_char(p_respond_by, 'DD Mon YYYY'), ''), v_id);
  return v_id;
end $$;
revoke execute on function plc.make_offer(uuid, text, numeric, text, date, date, text, date) from public;
grant execute on function plc.make_offer(uuid, text, numeric, text, date, date, text, date) to ucmaqs_app;

-- Accept or decline an offer (the student, or the office on their written word), or revoke it (the office).
create or replace function plc.decide_offer(o plc.offers, p_to plc.offer_status, p_note text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a plc.applications;
  d plc.drives;
  v_max int;
begin
  if o.status <> 'offered' and not (o.status = 'accepted' and p_to = 'revoked') then
    raise exception 'this offer has already been %', o.status using errcode = '55000';
  end if;
  select * into a from plc.applications where id = o.application_id;
  select * into d from plc.drives where id = a.drive_id;
  if p_to = 'accepted' and d.kind = 'placement' and not d.open_to_placed then
    select max_accepted_offers into v_max from plc.settings where institution_id = o.institution_id;
    if v_max is not null and plc.accepted_offers(a.enrolment_id) >= v_max then
      raise exception 'the institution allows accepting at most % placement offers', v_max using errcode = '55000';
    end if;
  end if;
  update plc.offers set status = p_to, decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), ''), updated_by = app.current_user_id()
   where id = o.id;
  if p_to = 'accepted' and d.kind = 'internship' then
    insert into plc.internships (group_id, institution_id, enrolment_id, offer_id, employer_id, organisation, role, start_date, end_date, stipend, created_by, updated_by)
    values (o.group_id, o.institution_id, a.enrolment_id, o.id, d.employer_id, (select name from plc.employers where id = d.employer_id), o.role,
            o.joining_date, o.end_date, o.pay, app.current_user_id(), app.current_user_id());
  end if;
  if p_to = 'revoked' then
    update plc.internships set status = 'dropped', outcome_note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Offer revoked') where offer_id = o.id;
    perform plc.tell(a.enrolment_id, a.group_id, a.institution_id, 'placement.offer_revoked', 'Offer revoked: ' || o.role, coalesce(p_note, ''), o.id);
  end if;
end $$;
revoke execute on function plc.decide_offer(plc.offers, plc.offer_status, text) from public;

create or replace function plc.staff_decide_offer(p_offer uuid, p_version int, p_to plc.offer_status, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  o plc.offers;
begin
  select * into o from plc.offers where id = p_offer for update;
  if o.id is null or not app.can_see(o.group_id, o.institution_id) then
    raise exception 'offer not found' using errcode = 'P0002';
  end if;
  if o.version <> p_version then
    return false;
  end if;
  if p_to in ('accepted', 'declined', 'revoked') and length(btrim(coalesce(p_note, ''))) < 5 then
    raise exception 'say why (at least 5 characters), for example how the student confirmed' using errcode = '22023';
  end if;
  perform plc.decide_offer(o, p_to, p_note);
  return true;
end $$;
revoke execute on function plc.staff_decide_offer(uuid, int, plc.offer_status, text) from public;
grant execute on function plc.staff_decide_offer(uuid, int, plc.offer_status, text) to ucmaqs_app;

-- Applicants of a drive as the office sees them: placement fields only.
create or replace function plc.applicants(p_drive uuid) returns table (
  application_id uuid, version int, enrolment_id uuid, enrolment_no text, student_name text, email text, mobile text, programme text, batch_code text,
  status plc.application_status, cleared_rounds int, cgpa numeric, backlogs int, secondary_pct numeric, higher_secondary_pct numeric, applied_at timestamptz,
  offer_id uuid, offer_status plc.offer_status, offer_pay numeric, offer_version int
)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id, a.version, a.enrolment_id, e.enrolment_no::text, concat_ws(' ', s.first_name, s.middle_name, s.last_name),
         s.email::text, s.mobile, p.code || ' ' || v.version_label, b.code, a.status, a.cleared_rounds, a.cgpa, a.backlogs,
         a.secondary_pct, a.higher_secondary_pct, a.applied_at, o.id, o.status, o.pay, o.version
    from plc.applications a join plc.drives d on d.id = a.drive_id
    join stu.enrolments e on e.id = a.enrolment_id join stu.students s on s.id = e.student_id
    join acad.batches b on b.id = e.batch_id join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id
    left join plc.offers o on o.application_id = a.id
   where a.drive_id = p_drive and app.can_see(d.group_id, d.institution_id)
   order by e.enrolment_no
$$;
revoke execute on function plc.applicants(uuid) from public;
grant execute on function plc.applicants(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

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

create or replace function portal.placement_apply(p_enrolment uuid, p_drive uuid, p_consent boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  e stu.enrolments;
  v jsonb;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into d from plc.drives where id = p_drive and institution_id = e.institution_id and status <> 'draft' for share;
  if d.id is null then
    raise exception 'drive not found' using errcode = 'P0002';
  end if;
  if d.status <> 'open' or now() not between d.apply_from and d.apply_until then
    raise exception 'applications for this drive are not open' using errcode = '55000';
  end if;
  if not coalesce(p_consent, false) then
    raise exception 'agree to share your details with the employer to apply' using errcode = '22023';
  end if;
  v := plc.eligibility(d.id, p_enrolment);
  if not (v ->> 'eligible')::boolean then
    raise exception 'you are not eligible: %', (select string_agg(x, '; ') from jsonb_array_elements_text(v -> 'reasons') x) using errcode = '55000';
  end if;
  insert into plc.applications (group_id, institution_id, drive_id, enrolment_id, cgpa, backlogs, secondary_pct, higher_secondary_pct, consent_text, updated_by)
  values (d.group_id, d.institution_id, d.id, p_enrolment, (v ->> 'cgpa')::numeric, (v ->> 'backlogs')::int, (v ->> 'secondaryPct')::numeric,
          (v ->> 'higherSecondaryPct')::numeric,
          'I agree that the placement office may share my name, enrolment number, programme, email, mobile, CGPA, backlogs and Class 10 and 12 percentages with '
            || (select name from plc.employers where id = d.employer_id) || ' for this drive.',
          app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

create or replace function portal.placement_withdraw(p_enrolment uuid, p_application uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a plc.applications;
begin
  perform portal.assert_mine(p_enrolment);
  select * into a from plc.applications where id = p_application and enrolment_id = p_enrolment for update;
  if a.id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  if a.status <> 'applied' or exists (select 1 from plc.round_results where application_id = a.id) then
    raise exception 'you can withdraw only before the first round' using errcode = '55000';
  end if;
  update plc.applications set status = 'withdrawn', withdrawn_at = now(), updated_by = app.current_user_id() where id = a.id;
end $$;

create or replace function portal.placement_offer_respond(p_enrolment uuid, p_offer uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  o plc.offers;
begin
  perform portal.assert_mine(p_enrolment);
  select o2.* into o from plc.offers o2 join plc.applications a on a.id = o2.application_id
   where o2.id = p_offer and a.enrolment_id = p_enrolment for update of o2;
  if o.id is null then
    raise exception 'offer not found' using errcode = 'P0002';
  end if;
  if o.status <> 'offered' then
    raise exception 'this offer has already been %', o.status using errcode = '55000';
  end if;
  perform plc.decide_offer(o, case when p_accept then 'accepted'::plc.offer_status else 'declined' end, 'By the student in the portal');
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('plc.drive.view', 'plc', 'See employers, drives, applicants, offers, internships and placement statistics', false),
  ('plc.drive.manage', 'plc', 'Add employers; create, publish, close and cancel drives; placement settings', false),
  ('plc.selection.manage', 'plc', 'Record round results, make offers, record students'' answers and internships', false),
  ('plc.report.view', 'plc', 'Placement statistics', false);

with grants (role_code, perms) as (values
  ('super_admin', array['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage', 'plc.report.view']),
  ('group_admin', array['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage', 'plc.report.view']),
  ('institution_admin', array['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage', 'plc.report.view']),
  -- A drive is open to batches, so the placement office needs to see the programme structure.
  ('placement_officer', array['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage', 'plc.report.view', 'acad.programme.view']),
  ('principal', array['plc.drive.view', 'plc.report.view']),
  ('vice_principal', array['plc.drive.view', 'plc.report.view']),
  ('hod', array['plc.report.view']),
  ('iqac_coordinator', array['plc.report.view']),
  ('accreditation_coordinator', array['plc.report.view']),
  ('group_management', array['plc.report.view']),
  ('auditor', array['plc.drive.view', 'plc.report.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
