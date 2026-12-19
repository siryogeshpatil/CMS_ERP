-- Module 14: library (SRS LIB-01): catalogue, copies, issue, return, renewal, reservation,
-- fines and digital resources.
--
-- Each institution sets its own lending rules per kind of borrower (students and staff):
-- how many items, for how many days, how many renewals, the fine per day late, grace days,
-- a fine cap, when unpaid fines or overdue items stop further issues, and how long a
-- reserved copy is held. Nothing is assumed: without rules for a kind of borrower, nothing
-- can be issued to them.
--
-- Circulation goes through the functions below, which lock the copy, check the rules and
-- write the loan, the fine and the reservation in one transaction. The application role
-- cannot change loans, fines, reservations or a copy's status directly.

create schema lib;
grant usage on schema lib to ucmaqs_app;

create type lib.material as enum ('book', 'journal', 'magazine', 'thesis', 'report', 'cd_dvd', 'map', 'ebook', 'ejournal', 'database', 'other');
create type lib.copy_status as enum ('available', 'on_loan', 'on_hold', 'damaged', 'lost', 'withdrawn');
create type lib.borrower_kind as enum ('student', 'staff');
create type lib.reservation_status as enum ('waiting', 'ready', 'fulfilled', 'cancelled', 'expired');
create type lib.fine_status as enum ('due', 'paid', 'waived');

-- Digital materials have a link instead of copies on a shelf.
create or replace function lib.is_digital(m lib.material) returns boolean
language sql immutable as $$ select m in ('ebook', 'ejournal', 'database') $$;

-- ---------------------------------------------------------------------------
-- Settings and lending rules

create table lib.settings (
  institution_id uuid primary key,
  group_id uuid not null,
  -- Days of the week the library is closed (0 = Sunday ... 6 = Saturday); a due date never falls on one,
  -- nor on an institution-wide holiday or vacation in the academic calendar.
  closed_weekdays smallint[] not null default '{}' check (closed_weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  -- Days before the due date that the borrower is reminded (0 = no reminder).
  remind_days_before int not null default 0 check (remind_days_before between 0 and 14),
  -- Charged for a lost item when its copy has no price on record.
  lost_default_charge numeric(12, 2) not null default 0 check (lost_default_charge >= 0),
  -- Added to the price of a lost item.
  lost_processing_fee numeric(12, 2) not null default 0 check (lost_processing_fee >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on lib.settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.settings for each row execute function ops.audit_row();
alter table lib.settings enable row level security;
create policy rw on lib.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on lib.settings to ucmaqs_app;

create table lib.policies (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  borrower_kind lib.borrower_kind not null,
  max_loans int not null check (max_loans between 1 and 100),
  loan_days int not null check (loan_days between 1 and 365),
  max_renewals int not null check (max_renewals between 0 and 20),
  max_reservations int not null check (max_reservations between 0 and 50),
  -- Days a returned copy waits on the hold shelf for the reader who reserved it.
  hold_days int not null check (hold_days between 1 and 30),
  fine_per_day numeric(10, 2) not null check (fine_per_day >= 0),
  -- Returned this many days late or less, no fine; beyond it the fine counts every day late.
  fine_grace_days int not null check (fine_grace_days between 0 and 60),
  fine_cap numeric(12, 2) check (fine_cap is null or fine_cap >= 0),
  -- Issues are refused while unpaid fines exceed this (null = never).
  block_fines_above numeric(12, 2) check (block_fines_above is null or block_fines_above >= 0),
  -- Issues are refused while the borrower has anything overdue.
  block_when_overdue boolean not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, borrower_kind),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on lib.policies for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.policies for each row execute function ops.audit_row();
alter table lib.policies enable row level security;
create policy rw on lib.policies for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on lib.policies to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Catalogue

create table lib.counters (
  institution_id uuid not null references org.institutions (id),
  kind text not null check (kind in ('accession', 'receipt')),
  year int not null,
  last int not null default 0,
  primary key (institution_id, kind, year)
);

-- ACC-000123 for accession numbers; <INST>/LIB/<year>/00001 for fine receipts.
create or replace function lib.next_number(p_inst uuid, p_kind text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_year int := case when p_kind = 'receipt' then
    extract(year from now() at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'))::int else 0 end;
  v_n int;
begin
  insert into lib.counters (institution_id, kind, year, last) values (p_inst, p_kind, v_year, 1)
  on conflict (institution_id, kind, year) do update set last = lib.counters.last + 1
  returning last into v_n;
  if p_kind = 'accession' then
    return 'ACC-' || lpad(v_n::text, 6, '0');
  end if;
  return (select code from org.institutions where id = p_inst) || '/LIB/' || v_year || '/' || lpad(v_n::text, 5, '0');
end $$;
revoke execute on function lib.next_number(uuid, text) from public;

create table lib.titles (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  material lib.material not null,
  title text not null check (length(title) between 1 and 500),
  subtitle text check (subtitle is null or length(subtitle) <= 500),
  authors text[] not null default '{}' check (cardinality(authors) <= 20),
  publisher text check (publisher is null or length(publisher) <= 200),
  edition text check (edition is null or length(edition) <= 50),
  pub_year int check (pub_year between 1000 and 2200),
  -- Digits only (ISBN-10 may end in X); checked by the API.
  isbn text check (isbn is null or isbn ~ '^([0-9]{9}[0-9X]|[0-9]{13})$'),
  issn text check (issn is null or issn ~ '^[0-9]{4}-[0-9]{3}[0-9X]$'),
  call_number text check (call_number is null or length(call_number) <= 50),
  subjects text[] not null default '{}' check (cardinality(subjects) <= 20),
  language text check (language is null or length(language) <= 40),
  description text not null default '' check (length(description) <= 4000),
  -- Digital resources: where to read it and how to get in (for example "on the campus network").
  url text check (url is null or (url ~ '^https://\S{4,}$' and length(url) <= 2000)),
  access_note text check (access_note is null or length(access_note) <= 500),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (not lib.is_digital(material) or url is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index titles_isbn_idx on lib.titles (institution_id, isbn) where isbn is not null;
create index titles_inst_idx on lib.titles (institution_id, title);

create or replace function lib.check_title() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
      raise exception 'a title cannot move to another institution' using errcode = '55000';
    end if;
    if lib.is_digital(new.material) <> lib.is_digital(old.material) then
      raise exception 'a printed title cannot become a digital resource, or the other way round; add a new title' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_title before insert or update on lib.titles for each row execute function lib.check_title();
create trigger touch before update on lib.titles for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.titles for each row execute function ops.audit_row();
alter table lib.titles enable row level security;
create policy rw on lib.titles for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on lib.titles to ucmaqs_app;

create table lib.copies (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title_id uuid not null references lib.titles (id),
  accession_no text not null check (accession_no ~ '^[A-Za-z0-9/_-]{1,30}$'),
  status lib.copy_status not null default 'available',
  shelf text check (shelf is null or length(shelf) <= 50),
  acquired_on date,
  source text check (source is null or length(source) <= 100),
  price numeric(12, 2) check (price is null or price >= 0),
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, accession_no),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index copies_title_idx on lib.copies (title_id, status);

create or replace function lib.check_copy() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t lib.titles;
begin
  select * into t from lib.titles where id = new.title_id;
  if t.institution_id is distinct from new.institution_id then
    raise exception 'the copy and its title must belong to the same institution' using errcode = '55000';
  end if;
  if lib.is_digital(t.material) then
    raise exception 'a digital resource has no copies to lend' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and new.title_id <> old.title_id then
    raise exception 'a copy cannot move to another title' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' and new.status <> 'available' then
    raise exception 'a new copy starts on the shelf' using errcode = '55000';
  end if;
  -- Without an accession number of its own, a new copy takes the next one.
  if tg_op = 'INSERT' and new.accession_no is null then
    new.accession_no := lib.next_number(new.institution_id, 'accession');
  end if;
  return new;
end $$;
create trigger check_copy before insert or update on lib.copies for each row execute function lib.check_copy();
create trigger touch before update on lib.copies for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.copies for each row execute function ops.audit_row();
alter table lib.copies enable row level security;
create policy rw on lib.copies for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
-- The status changes only through the circulation functions and lib.set_copy_status.
grant select, insert on lib.copies to ucmaqs_app;
grant update (shelf, acquired_on, source, price, note, updated_by) on lib.copies to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Loans, reservations and fines

create table lib.loans (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  copy_id uuid not null references lib.copies (id),
  title_id uuid not null references lib.titles (id),
  borrower_kind lib.borrower_kind not null,
  enrolment_id uuid references stu.enrolments (id),
  user_id uuid references iam.users (id),
  status text not null default 'on_loan' check (status in ('on_loan', 'returned', 'lost')),
  issued_at timestamptz not null default now(),
  issued_by uuid not null references iam.users (id),
  due_on date not null,
  renewals int not null default 0,
  closed_at timestamptz,
  closed_by uuid references iam.users (id),
  note text check (note is null or length(note) <= 500),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((borrower_kind = 'student') = (enrolment_id is not null) and (borrower_kind = 'staff') = (user_id is not null)),
  check ((status = 'on_loan') = (closed_at is null))
);
create unique index loans_open_copy_idx on lib.loans (copy_id) where status = 'on_loan';
create index loans_due_idx on lib.loans (due_on) where status = 'on_loan';
create index loans_enrolment_idx on lib.loans (enrolment_id) where enrolment_id is not null;
create index loans_user_idx on lib.loans (user_id) where user_id is not null;
create trigger touch before update on lib.loans for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.loans for each row execute function ops.audit_row();
alter table lib.loans enable row level security;
create policy read on lib.loans for select using (app.can_see(group_id, institution_id));
grant select on lib.loans to ucmaqs_app;

create table lib.reservations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title_id uuid not null references lib.titles (id),
  borrower_kind lib.borrower_kind not null,
  enrolment_id uuid references stu.enrolments (id),
  user_id uuid references iam.users (id),
  status lib.reservation_status not null default 'waiting',
  copy_id uuid references lib.copies (id),
  ready_at timestamptz,
  hold_until date,
  closed_at timestamptz,
  close_reason text check (close_reason is null or length(close_reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid references iam.users (id),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((borrower_kind = 'student') = (enrolment_id is not null) and (borrower_kind = 'staff') = (user_id is not null)),
  check ((status = 'ready') = (copy_id is not null and hold_until is not null) or status in ('fulfilled', 'expired', 'cancelled'))
);
create unique index reservations_open_idx on lib.reservations (title_id, coalesce(enrolment_id, user_id)) where status in ('waiting', 'ready');
create unique index reservations_copy_idx on lib.reservations (copy_id) where status = 'ready';
create index reservations_queue_idx on lib.reservations (title_id, created_at) where status = 'waiting';
create trigger touch before update on lib.reservations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.reservations for each row execute function ops.audit_row();
alter table lib.reservations enable row level security;
create policy read on lib.reservations for select using (app.can_see(group_id, institution_id));
grant select on lib.reservations to ucmaqs_app;

create table lib.fines (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  loan_id uuid references lib.loans (id),
  borrower_kind lib.borrower_kind not null,
  enrolment_id uuid references stu.enrolments (id),
  user_id uuid references iam.users (id),
  kind text not null check (kind in ('overdue', 'lost', 'damaged')),
  amount numeric(12, 2) not null check (amount > 0),
  days_late int check (days_late > 0),
  status lib.fine_status not null default 'due',
  receipt_no text,
  paid_mode text check (paid_mode in ('cash', 'upi', 'card', 'bank_transfer', 'cheque')),
  paid_reference text check (paid_reference is null or length(paid_reference) between 2 and 100),
  waive_reason text check (waive_reason is null or length(waive_reason) between 5 and 500),
  settled_at timestamptz,
  settled_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid references iam.users (id),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, receipt_no),
  check ((borrower_kind = 'student') = (enrolment_id is not null) and (borrower_kind = 'staff') = (user_id is not null)),
  check ((status = 'paid') = (receipt_no is not null and paid_mode is not null)),
  check ((status = 'waived') = (waive_reason is not null)),
  check ((status = 'due') = (settled_at is null)),
  check (paid_mode is null or paid_mode = 'cash' or paid_reference is not null),
  check ((kind = 'overdue') = (days_late is not null))
);
create index fines_due_idx on lib.fines (institution_id) where status = 'due';
create trigger touch before update on lib.fines for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.fines for each row execute function ops.audit_row();
alter table lib.fines enable row level security;
create policy read on lib.fines for select using (app.can_see(group_id, institution_id));
grant select on lib.fines to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Helpers (definer, not callable by the app)

-- Staff of an institution: an active role, other than student or alumni, at the institution
-- (or inside it) or across its group.
create or replace function lib.is_staff(p_inst uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from iam.user_role_assignments a
      join iam.roles r on r.id = a.role_id and r.deleted_at is null and r.code not in ('student', 'alumni')
      join iam.users u on u.id = a.user_id and u.status = 'active'
      join org.institutions i on i.id = p_inst
     where a.user_id = p_user and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
       and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = i.group_id)))
$$;
revoke execute on function lib.is_staff(uuid, uuid) from public;

create or replace function lib.today(p_inst uuid) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (now() at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'))::date
$$;
revoke execute on function lib.today(uuid) from public;

-- p_days after p_from, moved past days the library is closed and institution-wide holidays.
create or replace function lib.due_date(p_inst uuid, p_from date, p_days int) returns date
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  d date := p_from + p_days;
  v_closed smallint[] := coalesce((select closed_weekdays from lib.settings where institution_id = p_inst), '{}');
  i int := 0;
begin
  while i < 120 and (extract(dow from d)::smallint = any (v_closed) or exists (
          select 1 from acad.calendar_events ev
           where ev.institution_id = p_inst and ev.programme_version_id is null and ev.status = 'active'
             and ev.event_type in ('holiday', 'vacation') and d between ev.start_date and ev.end_date)) loop
    d := d + 1;
    i := i + 1;
  end loop;
  return d;
end $$;
revoke execute on function lib.due_date(uuid, date, int) from public;

-- Who a borrower is, for messages and screens; null when they are not a current borrower here.
create or replace function lib.borrower_user(p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when p_kind = 'student' then ntf.enrolment_user(p_enrolment) else p_user end
$$;
revoke execute on function lib.borrower_user(lib.borrower_kind, uuid, uuid) from public;

create or replace function lib.borrower_ok(p_inst uuid, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case
    when p_kind = 'student' then p_user is null and exists (
      select 1 from stu.enrolments e where e.id = p_enrolment and e.institution_id = p_inst and e.status in ('admitted', 'active'))
    else p_enrolment is null and p_user is not null and lib.is_staff(p_inst, p_user)
  end
$$;
revoke execute on function lib.borrower_ok(uuid, lib.borrower_kind, uuid, uuid) from public;

create or replace function lib.policy_for(p_inst uuid, p_kind lib.borrower_kind) returns lib.policies
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  p lib.policies;
begin
  select * into p from lib.policies where institution_id = p_inst and borrower_kind = p_kind;
  if p.id is null then
    raise exception 'set the library lending rules for % borrowers first', p_kind using errcode = '55000';
  end if;
  return p;
end $$;
revoke execute on function lib.policy_for(uuid, lib.borrower_kind) from public;

-- Rows of one borrower: matches a loan, reservation or fine row by its borrower columns.
create or replace function lib.same_borrower(a_enrolment uuid, a_user uuid, p_enrolment uuid, p_user uuid) returns boolean
language sql immutable as $$
  select (p_enrolment is not null and a_enrolment = p_enrolment) or (p_user is not null and a_user = p_user)
$$;

create or replace function lib.load_copy(p_copy uuid) returns lib.copies
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies;
begin
  select * into c from lib.copies where id = p_copy for update;
  if c.id is null or not app.can_see(c.group_id, c.institution_id) then
    raise exception 'copy not found' using errcode = 'P0002';
  end if;
  return c;
end $$;
revoke execute on function lib.load_copy(uuid) from public;

create or replace function lib.tell(p_user uuid, p_group uuid, p_inst uuid, p_kind text, p_title text, p_body text,
                                    p_borrower lib.borrower_kind, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[p_user], p_group, p_inst, p_kind, p_title, p_body,
                  case p_borrower when 'student' then '/portal/library' else '/my-library' end, p_source)
$$;
revoke execute on function lib.tell(uuid, uuid, uuid, text, text, text, lib.borrower_kind, uuid) from public;

-- A copy is back on the shelf (returned, released from a hold, repaired or newly added):
-- hold it for the next reader waiting for the title, if any, otherwise make it available.
create or replace function lib.release_copy(p_copy uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies;
  r lib.reservations;
  p lib.policies;
  t lib.titles;
begin
  select * into c from lib.copies where id = p_copy for update;
  select * into t from lib.titles where id = c.title_id;
  for r in select * from lib.reservations where title_id = c.title_id and status = 'waiting' order by created_at for update skip locked loop
    -- Readers who have left, or whose kind has no rules any more, lose their place.
    if not lib.borrower_ok(r.institution_id, r.borrower_kind, r.enrolment_id, r.user_id)
       or not exists (select 1 from lib.policies where institution_id = r.institution_id and borrower_kind = r.borrower_kind) then
      update lib.reservations set status = 'cancelled', closed_at = now(), close_reason = 'No longer a borrower here' where id = r.id;
      continue;
    end if;
    p := lib.policy_for(r.institution_id, r.borrower_kind);
    update lib.reservations set status = 'ready', copy_id = c.id, ready_at = now(),
           hold_until = lib.due_date(r.institution_id, lib.today(r.institution_id), p.hold_days)
     where id = r.id returning * into r;
    update lib.copies set status = 'on_hold' where id = c.id;
    perform lib.tell(lib.borrower_user(r.borrower_kind, r.enrolment_id, r.user_id), r.group_id, r.institution_id, 'library.ready',
                     'Ready to collect: ' || t.title, 'Collect it from the library by ' || to_char(r.hold_until, 'DD Mon YYYY'),
                     r.borrower_kind, r.id);
    return r.id;
  end loop;
  update lib.copies set status = 'available' where id = c.id;
  return null;
end $$;
revoke execute on function lib.release_copy(uuid) from public;

-- The overdue fine for a loan closed today (null when none is due).
create or replace function lib.overdue_fine(l lib.loans) returns lib.fines
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  p lib.policies := lib.policy_for(l.institution_id, l.borrower_kind);
  v_late int := lib.today(l.institution_id) - l.due_on;
  v_amount numeric;
  f lib.fines;
begin
  if v_late <= p.fine_grace_days or p.fine_per_day = 0 then
    return null;
  end if;
  v_amount := v_late * p.fine_per_day;
  if p.fine_cap is not null then
    v_amount := least(v_amount, p.fine_cap);
  end if;
  if v_amount <= 0 then
    return null;
  end if;
  insert into lib.fines (group_id, institution_id, loan_id, borrower_kind, enrolment_id, user_id, kind, amount, days_late, created_by)
  values (l.group_id, l.institution_id, l.id, l.borrower_kind, l.enrolment_id, l.user_id, 'overdue', v_amount, v_late, app.current_user_id())
  returning * into f;
  return f;
end $$;
revoke execute on function lib.overdue_fine(lib.loans) from public;

-- ---------------------------------------------------------------------------
-- Circulation (staff). The API checks the permission first; these check scope and the rules.

create or replace function lib.issue(p_copy uuid, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies := lib.load_copy(p_copy);
  t lib.titles;
  p lib.policies;
  r lib.reservations;
  l lib.loans;
  v_unpaid numeric;
begin
  select * into t from lib.titles where id = c.title_id;
  if not lib.borrower_ok(c.institution_id, p_kind, p_enrolment, p_user) then
    raise exception 'the borrower is not a current student or staff member of this institution' using errcode = '55000';
  end if;
  p := lib.policy_for(c.institution_id, p_kind);
  if not t.active then
    raise exception 'this title is withdrawn from lending' using errcode = '55000';
  end if;
  if c.status = 'on_hold' then
    select * into r from lib.reservations where copy_id = c.id and status = 'ready';
    if not lib.same_borrower(r.enrolment_id, r.user_id, p_enrolment, p_user) then
      raise exception 'this copy is held for another reader who reserved it' using errcode = '55000';
    end if;
  elsif c.status <> 'available' then
    raise exception 'this copy is not on the shelf (%)', replace(c.status::text, '_', ' ') using errcode = '55000';
  end if;
  if (select count(*) from lib.loans where institution_id = c.institution_id and status = 'on_loan'
        and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user)) >= p.max_loans then
    raise exception 'the borrower already has % items, the most allowed', p.max_loans using errcode = '55000';
  end if;
  if p.block_when_overdue and exists (select 1 from lib.loans where institution_id = c.institution_id and status = 'on_loan'
        and due_on < lib.today(c.institution_id) and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user)) then
    raise exception 'the borrower has overdue items; they must be returned first' using errcode = '55000';
  end if;
  select coalesce(sum(amount), 0) into v_unpaid from lib.fines where institution_id = c.institution_id and status = 'due'
     and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user);
  if p.block_fines_above is not null and v_unpaid > p.block_fines_above then
    raise exception 'the borrower has unpaid library fines of %', v_unpaid using errcode = '55000';
  end if;
  insert into lib.loans (group_id, institution_id, copy_id, title_id, borrower_kind, enrolment_id, user_id, issued_by, due_on, updated_by)
  values (c.group_id, c.institution_id, c.id, c.title_id, p_kind, p_enrolment, p_user, app.current_user_id(),
          lib.due_date(c.institution_id, lib.today(c.institution_id), p.loan_days), app.current_user_id())
  returning * into l;
  update lib.copies set status = 'on_loan', updated_by = app.current_user_id() where id = c.id;
  -- Whatever the borrower had reserved for this title is now fulfilled; a different copy held
  -- for them goes to the next reader.
  for r in select * from lib.reservations where title_id = c.title_id and status in ('waiting', 'ready')
             and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user) for update loop
    update lib.reservations set status = 'fulfilled', closed_at = now(), updated_by = app.current_user_id() where id = r.id;
    if r.status = 'ready' and r.copy_id <> c.id then
      perform lib.release_copy(r.copy_id);
    end if;
  end loop;
  return l.id;
end $$;
revoke execute on function lib.issue(uuid, lib.borrower_kind, uuid, uuid) from public;
grant execute on function lib.issue(uuid, lib.borrower_kind, uuid, uuid) to ucmaqs_app;

create or replace function lib.load_loan(p_loan uuid) returns lib.loans
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l lib.loans;
begin
  select * into l from lib.loans where id = p_loan for update;
  if l.id is null or not app.can_see(l.group_id, l.institution_id) then
    raise exception 'loan not found' using errcode = 'P0002';
  end if;
  if l.status <> 'on_loan' then
    raise exception 'this item has already been returned or reported lost' using errcode = '55000';
  end if;
  return l;
end $$;
revoke execute on function lib.load_loan(uuid) from public;

-- Renewal: not when overdue (return it and settle the fine), not past the renewal limit,
-- and not while another reader is waiting for the title.
create or replace function lib.renew_loan(l lib.loans) returns date
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  p lib.policies := lib.policy_for(l.institution_id, l.borrower_kind);
  v_due date;
begin
  if l.due_on < lib.today(l.institution_id) then
    raise exception 'an overdue item cannot be renewed; return it first' using errcode = '55000';
  end if;
  if l.renewals >= p.max_renewals then
    raise exception 'this item has been renewed the most times allowed (%)', p.max_renewals using errcode = '55000';
  end if;
  if exists (select 1 from lib.reservations where title_id = l.title_id and status = 'waiting') then
    raise exception 'another reader has reserved this title, so it cannot be renewed' using errcode = '55000';
  end if;
  v_due := lib.due_date(l.institution_id, lib.today(l.institution_id), p.loan_days);
  if v_due <= l.due_on then
    raise exception 'renewing now would not extend the due date' using errcode = '55000';
  end if;
  update lib.loans set due_on = v_due, renewals = renewals + 1, updated_by = app.current_user_id() where id = l.id;
  return v_due;
end $$;
revoke execute on function lib.renew_loan(lib.loans) from public;

create or replace function lib.renew(p_loan uuid) returns date
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  return lib.renew_loan(lib.load_loan(p_loan));
end $$;
revoke execute on function lib.renew(uuid) from public;
grant execute on function lib.renew(uuid) to ucmaqs_app;

-- Check a copy back in. p_damage_charge > 0 records the copy as damaged and charges it.
create or replace function lib.return_copy(p_copy uuid, p_damage_charge numeric, p_note text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies := lib.load_copy(p_copy);
  l lib.loans;
  f lib.fines;
  v_damage uuid;
  v_held uuid;
begin
  select * into l from lib.loans where copy_id = c.id and status = 'on_loan' for update;
  if l.id is null then
    raise exception 'this copy is not on loan' using errcode = '55000';
  end if;
  update lib.loans set status = 'returned', closed_at = now(), closed_by = app.current_user_id(), updated_by = app.current_user_id(),
         note = nullif(btrim(coalesce(p_note, '')), '')
   where id = l.id returning * into l;
  f := lib.overdue_fine(l);
  if coalesce(p_damage_charge, 0) > 0 then
    insert into lib.fines (group_id, institution_id, loan_id, borrower_kind, enrolment_id, user_id, kind, amount, created_by)
    values (l.group_id, l.institution_id, l.id, l.borrower_kind, l.enrolment_id, l.user_id, 'damaged', p_damage_charge, app.current_user_id())
    returning id into v_damage;
    update lib.copies set status = 'damaged', updated_by = app.current_user_id(),
           note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note) where id = c.id;
  else
    v_held := lib.release_copy(c.id);
  end if;
  return jsonb_build_object('loanId', l.id, 'daysLate', greatest(0, lib.today(l.institution_id) - l.due_on),
                            'fineId', f.id, 'fine', coalesce(f.amount, 0), 'damageFineId', v_damage, 'heldForReservation', v_held);
end $$;
revoke execute on function lib.return_copy(uuid, numeric, text) from public;
grant execute on function lib.return_copy(uuid, numeric, text) to ucmaqs_app;

-- The borrower lost it: the loan closes, the copy is marked lost, and they are charged the
-- copy's price (or the default charge) plus the processing fee, and any overdue fine to date.
create or replace function lib.mark_lost(p_loan uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l lib.loans := lib.load_loan(p_loan);
  c lib.copies;
  s lib.settings;
  f lib.fines;
  v_charge numeric;
  v_lost uuid;
begin
  select * into c from lib.copies where id = l.copy_id for update;
  select * into s from lib.settings where institution_id = l.institution_id;
  update lib.loans set status = 'lost', closed_at = now(), closed_by = app.current_user_id(), updated_by = app.current_user_id(),
         note = nullif(btrim(coalesce(p_note, '')), '')
   where id = l.id returning * into l;
  f := lib.overdue_fine(l);
  v_charge := coalesce(c.price, s.lost_default_charge, 0) + coalesce(s.lost_processing_fee, 0);
  if v_charge > 0 then
    insert into lib.fines (group_id, institution_id, loan_id, borrower_kind, enrolment_id, user_id, kind, amount, created_by)
    values (l.group_id, l.institution_id, l.id, l.borrower_kind, l.enrolment_id, l.user_id, 'lost', v_charge, app.current_user_id())
    returning id into v_lost;
  end if;
  update lib.copies set status = 'lost', updated_by = app.current_user_id() where id = c.id;
  return jsonb_build_object('loanId', l.id, 'lostCharge', v_charge, 'lostFineId', v_lost, 'overdueFine', coalesce(f.amount, 0));
end $$;
revoke execute on function lib.mark_lost(uuid, text) from public;
grant execute on function lib.mark_lost(uuid, text) to ucmaqs_app;

-- Take a copy off or back onto the shelf by hand: damaged, withdrawn, lost (found missing in
-- stock-taking) or available again. Copies on loan or on hold change only through circulation.
create or replace function lib.set_copy_status(p_copy uuid, p_version int, p_status lib.copy_status, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies := lib.load_copy(p_copy);
begin
  if c.version <> p_version then
    return false;
  end if;
  if c.status in ('on_loan', 'on_hold') then
    raise exception 'this copy is %; return it or cancel the reservation first', replace(c.status::text, '_', ' ') using errcode = '55000';
  end if;
  if p_status in ('on_loan', 'on_hold') then
    raise exception 'issue the copy or let a reservation hold it instead' using errcode = '22023';
  end if;
  if p_status = c.status then
    return true;
  end if;
  update lib.copies set status = p_status, updated_by = app.current_user_id(),
         note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note) where id = c.id;
  if p_status = 'available' then
    perform lib.release_copy(c.id);
  end if;
  return true;
end $$;
revoke execute on function lib.set_copy_status(uuid, int, lib.copy_status, text) from public;
grant execute on function lib.set_copy_status(uuid, int, lib.copy_status, text) to ucmaqs_app;

-- A new copy may satisfy someone already waiting.
create or replace function lib.copy_added(p_copy uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies := lib.load_copy(p_copy);
begin
  if c.status = 'available' then
    perform lib.release_copy(c.id);
  end if;
end $$;
revoke execute on function lib.copy_added(uuid) from public;
grant execute on function lib.copy_added(uuid) to ucmaqs_app;

-- Reserve a title for a borrower. Only when no copy is on the shelf; the queue is first come, first served.
create or replace function lib.reserve_title(p_title uuid, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t lib.titles;
  p lib.policies;
  v_id uuid;
begin
  select * into t from lib.titles where id = p_title for update;
  if t.id is null then
    raise exception 'title not found' using errcode = 'P0002';
  end if;
  if not lib.borrower_ok(t.institution_id, p_kind, p_enrolment, p_user) then
    raise exception 'the borrower is not a current student or staff member of this institution' using errcode = '55000';
  end if;
  p := lib.policy_for(t.institution_id, p_kind);
  if lib.is_digital(t.material) or not t.active then
    raise exception 'this title cannot be reserved' using errcode = '55000';
  end if;
  if exists (select 1 from lib.copies where title_id = t.id and status = 'available') then
    raise exception 'a copy is on the shelf now; borrow it at the counter instead' using errcode = '55000';
  end if;
  if not exists (select 1 from lib.copies where title_id = t.id and status in ('on_loan', 'on_hold')) then
    raise exception 'no copy of this title is in circulation' using errcode = '55000';
  end if;
  if exists (select 1 from lib.loans where title_id = t.id and status = 'on_loan' and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user)) then
    raise exception 'the borrower already has this title' using errcode = '55000';
  end if;
  if exists (select 1 from lib.reservations where title_id = t.id and status in ('waiting', 'ready')
               and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user)) then
    raise exception 'the borrower has already reserved this title' using errcode = '55000';
  end if;
  if (select count(*) from lib.reservations where institution_id = t.institution_id and status in ('waiting', 'ready')
        and lib.same_borrower(enrolment_id, user_id, p_enrolment, p_user)) >= p.max_reservations then
    raise exception 'the borrower already has % reservations, the most allowed', p.max_reservations using errcode = '55000';
  end if;
  insert into lib.reservations (group_id, institution_id, title_id, borrower_kind, enrolment_id, user_id, created_by, updated_by)
  values (t.group_id, t.institution_id, t.id, p_kind, p_enrolment, p_user, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function lib.reserve_title(uuid, lib.borrower_kind, uuid, uuid) from public;

create or replace function lib.reserve(p_title uuid, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from lib.titles where id = p_title and app.can_see(group_id, institution_id)) then
    raise exception 'title not found' using errcode = 'P0002';
  end if;
  return lib.reserve_title(p_title, p_kind, p_enrolment, p_user);
end $$;
revoke execute on function lib.reserve(uuid, lib.borrower_kind, uuid, uuid) from public;
grant execute on function lib.reserve(uuid, lib.borrower_kind, uuid, uuid) to ucmaqs_app;

create or replace function lib.close_reservation(r lib.reservations, p_status lib.reservation_status, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if r.status not in ('waiting', 'ready') then
    raise exception 'this reservation is already closed' using errcode = '55000';
  end if;
  update lib.reservations set status = p_status, closed_at = now(), close_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         updated_by = app.current_user_id()
   where id = r.id;
  if r.status = 'ready' then
    perform lib.release_copy(r.copy_id);
  end if;
end $$;
revoke execute on function lib.close_reservation(lib.reservations, lib.reservation_status, text) from public;

create or replace function lib.cancel_reservation(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r lib.reservations;
begin
  select * into r from lib.reservations where id = p_id for update;
  if r.id is null or not app.can_see(r.group_id, r.institution_id) then
    raise exception 'reservation not found' using errcode = 'P0002';
  end if;
  perform lib.close_reservation(r, 'cancelled', p_reason);
end $$;
revoke execute on function lib.cancel_reservation(uuid, text) from public;
grant execute on function lib.cancel_reservation(uuid, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Fines

create or replace function lib.load_fine(p_id uuid, p_version int) returns lib.fines
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines;
begin
  select * into f from lib.fines where id = p_id for update;
  if f.id is null or not app.can_see(f.group_id, f.institution_id) then
    raise exception 'fine not found' using errcode = 'P0002';
  end if;
  if f.version <> p_version then
    return null;
  end if;
  if f.status <> 'due' then
    raise exception 'this fine is already settled' using errcode = '55000';
  end if;
  return f;
end $$;
revoke execute on function lib.load_fine(uuid, int) from public;

-- Collect a fine in full at the counter; returns the receipt number (null if the version is stale).
create or replace function lib.pay_fine(p_id uuid, p_version int, p_mode text, p_reference text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines := lib.load_fine(p_id, p_version);
  v_no text;
begin
  if f.id is null then
    return null;
  end if;
  v_no := lib.next_number(f.institution_id, 'receipt');
  update lib.fines set status = 'paid', receipt_no = v_no, paid_mode = p_mode, paid_reference = nullif(btrim(coalesce(p_reference, '')), ''),
         settled_at = now(), settled_by = app.current_user_id(), updated_by = app.current_user_id()
   where id = f.id;
  perform lib.tell(lib.borrower_user(f.borrower_kind, f.enrolment_id, f.user_id), f.group_id, f.institution_id, 'library.fine_paid',
                   'Library fine paid: receipt ' || v_no, 'Received ₹' || to_char(f.amount, 'FM999999990.00'), f.borrower_kind, f.id);
  return v_no;
end $$;
revoke execute on function lib.pay_fine(uuid, int, text, text) from public;
grant execute on function lib.pay_fine(uuid, int, text, text) to ucmaqs_app;

create or replace function lib.waive_fine(p_id uuid, p_version int, p_reason text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines := lib.load_fine(p_id, p_version);
begin
  if f.id is null then
    return false;
  end if;
  update lib.fines set status = 'waived', waive_reason = btrim(p_reason), settled_at = now(), settled_by = app.current_user_id(),
         updated_by = app.current_user_id()
   where id = f.id;
  return true;
end $$;
revoke execute on function lib.waive_fine(uuid, int, text) from public;
grant execute on function lib.waive_fine(uuid, int, text) to ucmaqs_app;

-- What a printed fine receipt shows.
create or replace function lib.receipt(p_fine uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'id', f.id, 'receiptNo', f.receipt_no, 'amount', f.amount, 'kind', f.kind, 'daysLate', f.days_late, 'mode', f.paid_mode,
    'reference', f.paid_reference, 'paidAt', f.settled_at, 'receivedBy', su.display_name, 'institutionName', i.name,
    'title', t.title, 'accessionNo', c.accession_no,
    'borrowerName', case when f.borrower_kind = 'student' then concat_ws(' ', st.first_name, st.middle_name, st.last_name) else u.display_name::text end,
    'borrowerCode', case when f.borrower_kind = 'student' then e.enrolment_no else u.email::text end)
    from lib.fines f join org.institutions i on i.id = f.institution_id
    left join lib.loans l on l.id = f.loan_id left join lib.titles t on t.id = l.title_id left join lib.copies c on c.id = l.copy_id
    left join stu.enrolments e on e.id = f.enrolment_id left join stu.students st on st.id = e.student_id
    left join iam.users u on u.id = f.user_id left join iam.users su on su.id = f.settled_by
   where f.id = p_fine and f.status = 'paid'
$$;
revoke execute on function lib.receipt(uuid) from public;

create or replace function lib.staff_receipt(p_fine uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select lib.receipt(f.id) from lib.fines f where f.id = p_fine and app.can_see(f.group_id, f.institution_id)
$$;
revoke execute on function lib.staff_receipt(uuid) from public;
grant execute on function lib.staff_receipt(uuid) to ucmaqs_app;

-- Find borrowers at the counter: students by enrolment number or name, staff by name or email.
create or replace function lib.find_borrowers(p_inst uuid, p_q text) returns table (
  kind lib.borrower_kind, enrolment_id uuid, user_id uuid, name text, code text, detail text, open_loans int, unpaid numeric
)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with i as (select * from org.institutions where id = p_inst and app.can_see(group_id, id)),
  q as (select '%' || btrim(p_q) || '%' as pat where length(btrim(coalesce(p_q, ''))) >= 2),
  b as (
    select 'student'::lib.borrower_kind as kind, e.id as enrolment_id, null::uuid as user_id,
           concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name, e.enrolment_no::text as code, coalesce(bt.code, '') as detail
      from i join stu.enrolments e on e.institution_id = i.id join stu.students s on s.id = e.student_id
      left join acad.batches bt on bt.id = e.batch_id, q
     where e.status in ('admitted', 'active')
       and (e.enrolment_no ilike q.pat or concat_ws(' ', s.first_name, s.middle_name, s.last_name) ilike q.pat)
    union all
    select 'staff', null, u.id, u.display_name::text, u.email::text, 'Staff'
      from i, q, iam.users u
     where (u.display_name ilike q.pat or u.email::text ilike q.pat) and lib.is_staff(i.id, u.id)
  )
  select b.kind, b.enrolment_id, b.user_id, b.name, b.code, b.detail,
         (select count(*)::int from lib.loans l where l.institution_id = p_inst and l.status = 'on_loan'
             and lib.same_borrower(l.enrolment_id, l.user_id, b.enrolment_id, b.user_id)),
         (select coalesce(sum(f.amount), 0) from lib.fines f where f.institution_id = p_inst and f.status = 'due'
             and lib.same_borrower(f.enrolment_id, f.user_id, b.enrolment_id, b.user_id))
    from b order by b.kind, b.name limit 25
$$;
revoke execute on function lib.find_borrowers(uuid, text) from public;
grant execute on function lib.find_borrowers(uuid, text) to ucmaqs_app;

-- Names of borrowers on staff screens, inside the caller's scope.
create or replace function lib.borrower_name(p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when p_kind = 'student' then
           (select concat_ws(' ', s.first_name, s.middle_name, s.last_name) from stu.enrolments e join stu.students s on s.id = e.student_id
             where e.id = p_enrolment and app.can_see(e.group_id, e.institution_id))
         else (select display_name::text from iam.users where id = p_user) end
$$;
revoke execute on function lib.borrower_name(lib.borrower_kind, uuid, uuid) from public;
grant execute on function lib.borrower_name(lib.borrower_kind, uuid, uuid) to ucmaqs_app;

create or replace function lib.borrower_code(p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when p_kind = 'student' then
           (select e.enrolment_no::text from stu.enrolments e where e.id = p_enrolment and app.can_see(e.group_id, e.institution_id))
         else (select email::text from iam.users where id = p_user) end
$$;
revoke execute on function lib.borrower_code(lib.borrower_kind, uuid, uuid) from public;
grant execute on function lib.borrower_code(lib.borrower_kind, uuid, uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The daily sweep: expire holds not collected in time (passing the copy to the next reader),
-- remind borrowers before the due date and tell them once an item is overdue.

create or replace function lib.sweep() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r lib.reservations;
  l record;
  n int := 0;
begin
  for r in select * from lib.reservations where status = 'ready' and hold_until < lib.today(institution_id) for update skip locked loop
    update lib.reservations set status = 'expired', closed_at = now(), close_reason = 'Not collected by ' || to_char(r.hold_until, 'DD Mon YYYY')
     where id = r.id;
    perform lib.release_copy(r.copy_id);
    n := n + 1;
  end loop;
  -- One message per loan and due date, so a renewed loan is reminded again.
  for l in
    select lo.*, t.title, s.remind_days_before from lib.loans lo join lib.titles t on t.id = lo.title_id
      join lib.settings s on s.institution_id = lo.institution_id
     where lo.status = 'on_loan' and s.remind_days_before > 0
       and lo.due_on between lib.today(lo.institution_id) and lib.today(lo.institution_id) + s.remind_days_before
  loop
    n := n + lib.tell_once(l.id, l.due_on, l.borrower_kind, l.enrolment_id, l.user_id, l.group_id, l.institution_id, 'library.due',
                           'Due ' || to_char(l.due_on, 'DD Mon') || ': ' || l.title, 'Return or renew it by ' || to_char(l.due_on, 'DD Mon YYYY'));
  end loop;
  for l in
    select lo.*, t.title from lib.loans lo join lib.titles t on t.id = lo.title_id
     where lo.status = 'on_loan' and lo.due_on < lib.today(lo.institution_id)
  loop
    n := n + lib.tell_once(l.id, l.due_on, l.borrower_kind, l.enrolment_id, l.user_id, l.group_id, l.institution_id, 'library.overdue',
                           'Overdue: ' || l.title, 'It was due on ' || to_char(l.due_on, 'DD Mon YYYY') || '; a fine may apply when it is returned');
  end loop;
  return n;
end $$;

create or replace function lib.tell_once(p_loan uuid, p_due date, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid, p_group uuid,
                                         p_inst uuid, p_ntf text, p_title text, p_body text) returns int
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[lib.borrower_user(p_kind, p_enrolment, p_user)], p_group, p_inst, p_ntf, p_title, p_body,
                  case p_kind when 'student' then '/portal/library' else '/my-library' end, md5(p_loan::text || p_due::text)::uuid)
$$;
revoke execute on function lib.tell_once(uuid, date, lib.borrower_kind, uuid, uuid, uuid, uuid, text, text, text) from public;
revoke execute on function lib.sweep() from public;
grant execute on function lib.sweep() to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Borrowers' own view: students through the portal, staff through "My library".

create or replace function lib.mine_json(p_inst uuid, p_enrolment uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'loans', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'title', t.title, 'authors', t.authors, 'accessionNo', c.accession_no, 'issuedAt', l.issued_at, 'dueOn', l.due_on,
        'renewals', l.renewals, 'maxRenewals', p.max_renewals, 'overdue', l.due_on < lib.today(l.institution_id),
        'reservedByOthers', exists (select 1 from lib.reservations r where r.title_id = l.title_id and r.status = 'waiting')) order by l.due_on)
      from lib.loans l join lib.titles t on t.id = l.title_id join lib.copies c on c.id = l.copy_id
      left join lib.policies p on p.institution_id = l.institution_id and p.borrower_kind = l.borrower_kind
     where l.institution_id = p_inst and l.status = 'on_loan' and lib.same_borrower(l.enrolment_id, l.user_id, p_enrolment, p_user)), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(x.j order by x.at desc) from (
      select jsonb_build_object('id', l.id, 'title', t.title, 'issuedAt', l.issued_at, 'closedAt', l.closed_at, 'status', l.status) as j, l.closed_at as at
        from lib.loans l join lib.titles t on t.id = l.title_id
       where l.institution_id = p_inst and l.status <> 'on_loan' and lib.same_borrower(l.enrolment_id, l.user_id, p_enrolment, p_user)
       order by l.closed_at desc limit 50) x), '[]'::jsonb),
    'reservations', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'titleId', r.title_id, 'title', t.title, 'status', r.status, 'holdUntil', r.hold_until, 'createdAt', r.created_at,
        'position', case when r.status = 'waiting' then (select count(*)::int from lib.reservations q where q.title_id = r.title_id and q.status = 'waiting' and q.created_at <= r.created_at) end
      ) order by r.created_at)
      from lib.reservations r join lib.titles t on t.id = r.title_id
     where r.institution_id = p_inst and r.status in ('waiting', 'ready') and lib.same_borrower(r.enrolment_id, r.user_id, p_enrolment, p_user)), '[]'::jsonb),
    'fines', coalesce((select jsonb_agg(jsonb_build_object(
        'id', f.id, 'kind', f.kind, 'amount', f.amount, 'daysLate', f.days_late, 'status', f.status, 'title', t.title,
        'receiptNo', f.receipt_no, 'createdAt', f.created_at, 'settledAt', f.settled_at, 'waiveReason', f.waive_reason) order by f.created_at desc)
      from lib.fines f left join lib.loans l on l.id = f.loan_id left join lib.titles t on t.id = l.title_id
     where f.institution_id = p_inst and lib.same_borrower(f.enrolment_id, f.user_id, p_enrolment, p_user)), '[]'::jsonb),
    'rules', (select jsonb_build_object('maxLoans', p.max_loans, 'loanDays', p.loan_days, 'maxRenewals', p.max_renewals,
                                        'finePerDay', p.fine_per_day, 'fineGraceDays', p.fine_grace_days, 'holdDays', p.hold_days,
                                        'maxReservations', p.max_reservations)
                from lib.policies p where p.institution_id = p_inst
                 and p.borrower_kind = case when p_enrolment is not null then 'student'::lib.borrower_kind else 'staff' end))
$$;
revoke execute on function lib.mine_json(uuid, uuid, uuid) from public;

create or replace function lib.search_json(p_inst uuid, p_q text, p_material lib.material) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(x.j order by x.title), '[]'::jsonb) from (
    select t.title, jsonb_build_object(
      'id', t.id, 'material', t.material, 'title', t.title, 'subtitle', t.subtitle, 'authors', t.authors, 'publisher', t.publisher,
      'edition', t.edition, 'year', t.pub_year, 'isbn', t.isbn, 'callNumber', t.call_number, 'subjects', t.subjects,
      'digital', lib.is_digital(t.material),
      'url', case when lib.is_digital(t.material) then t.url end, 'accessNote', t.access_note,
      'available', (select count(*)::int from lib.copies c where c.title_id = t.id and c.status = 'available'),
      'inCirculation', (select count(*)::int from lib.copies c where c.title_id = t.id and c.status in ('available', 'on_loan', 'on_hold')),
      'waiting', (select count(*)::int from lib.reservations r where r.title_id = t.id and r.status = 'waiting')) as j
      from lib.titles t
     where t.institution_id = p_inst and t.active and (p_material is null or t.material = p_material)
       and (coalesce(btrim(p_q), '') = '' or t.title ilike '%' || btrim(p_q) || '%' or coalesce(t.subtitle, '') ilike '%' || btrim(p_q) || '%'
            or array_to_string(t.authors, ' ') ilike '%' || btrim(p_q) || '%' or array_to_string(t.subjects, ' ') ilike '%' || btrim(p_q) || '%'
            or t.isbn = regexp_replace(btrim(p_q), '[^0-9X]', '', 'g') or coalesce(t.publisher, '') ilike '%' || btrim(p_q) || '%')
     order by t.title limit 100) x
$$;
revoke execute on function lib.search_json(uuid, text, lib.material) from public;

create or replace function portal.my_library(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return lib.mine_json((select institution_id from stu.enrolments where id = p_enrolment), p_enrolment, null);
end $$;

create or replace function portal.library_search(p_enrolment uuid, p_q text, p_material text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return lib.search_json((select institution_id from stu.enrolments where id = p_enrolment), p_q, nullif(p_material, '')::lib.material);
end $$;

create or replace function portal.library_reserve(p_enrolment uuid, p_title uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  if not exists (select 1 from lib.titles t join stu.enrolments e on e.institution_id = t.institution_id where t.id = p_title and e.id = p_enrolment) then
    raise exception 'title not found' using errcode = 'P0002';
  end if;
  return lib.reserve_title(p_title, 'student', p_enrolment, null);
end $$;

create or replace function portal.library_cancel(p_enrolment uuid, p_reservation uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r lib.reservations;
begin
  perform portal.assert_mine(p_enrolment);
  select * into r from lib.reservations where id = p_reservation and enrolment_id = p_enrolment for update;
  if r.id is null then
    raise exception 'reservation not found' using errcode = 'P0002';
  end if;
  perform lib.close_reservation(r, 'cancelled', 'Cancelled by the student');
end $$;

create or replace function portal.library_renew(p_enrolment uuid, p_loan uuid) returns date
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l lib.loans;
begin
  perform portal.assert_mine(p_enrolment);
  select * into l from lib.loans where id = p_loan and enrolment_id = p_enrolment and status = 'on_loan' for update;
  if l.id is null then
    raise exception 'loan not found' using errcode = 'P0002';
  end if;
  return lib.renew_loan(l);
end $$;

create or replace function portal.library_receipt(p_enrolment uuid, p_fine uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v jsonb;
begin
  perform portal.assert_mine(p_enrolment);
  select lib.receipt(f.id) into v from lib.fines f where f.id = p_fine and f.enrolment_id = p_enrolment;
  if v is null then
    raise exception 'receipt not found' using errcode = 'P0002';
  end if;
  return v;
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;

-- Staff borrowers: their own loans at each institution where they work.
create or replace function lib.my_staff_library() returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('institutionId', i.id, 'institutionName', i.name)
                            || lib.mine_json(i.id, null, app.current_user_id()) order by i.name), '[]'::jsonb)
    from org.institutions i
   where lib.is_staff(i.id, app.current_user_id())
     and (exists (select 1 from lib.policies p where p.institution_id = i.id and p.borrower_kind = 'staff')
          or exists (select 1 from lib.loans l where l.institution_id = i.id and l.user_id = app.current_user_id())
          or exists (select 1 from lib.fines f where f.institution_id = i.id and f.user_id = app.current_user_id()))
$$;
revoke execute on function lib.my_staff_library() from public;
grant execute on function lib.my_staff_library() to ucmaqs_app;

create or replace function lib.my_staff_renew(p_loan uuid) returns date
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l lib.loans;
begin
  select * into l from lib.loans where id = p_loan and user_id = app.current_user_id() and status = 'on_loan' for update;
  if l.id is null then
    raise exception 'loan not found' using errcode = 'P0002';
  end if;
  return lib.renew_loan(l);
end $$;
revoke execute on function lib.my_staff_renew(uuid) from public;
grant execute on function lib.my_staff_renew(uuid) to ucmaqs_app;

create or replace function lib.my_staff_receipt(p_fine uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select lib.receipt(f.id) from lib.fines f where f.id = p_fine and f.user_id = app.current_user_id()
$$;
revoke execute on function lib.my_staff_receipt(uuid) from public;
grant execute on function lib.my_staff_receipt(uuid) to ucmaqs_app;

-- A borrower's loans, reservations and fines for the circulation desk, inside the caller's scope.
create or replace function lib.borrower(p_inst uuid, p_kind lib.borrower_kind, p_enrolment uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('kind', p_kind, 'enrolmentId', p_enrolment, 'userId', p_user,
                            'name', lib.borrower_name(p_kind, p_enrolment, p_user), 'code', lib.borrower_code(p_kind, p_enrolment, p_user),
                            'current', lib.borrower_ok(p_inst, p_kind, p_enrolment, p_user))
         || lib.mine_json(p_inst, p_enrolment, p_user)
    from org.institutions i
   where i.id = p_inst and app.can_see(i.group_id, i.id)
     and ((p_kind = 'student' and p_user is null and exists (select 1 from stu.enrolments e where e.id = p_enrolment and e.institution_id = p_inst))
          or (p_kind = 'staff' and p_enrolment is null and p_user is not null
              and (lib.is_staff(p_inst, p_user) or exists (select 1 from lib.loans l where l.institution_id = p_inst and l.user_id = p_user))))
$$;
revoke execute on function lib.borrower(uuid, lib.borrower_kind, uuid, uuid) from public;
grant execute on function lib.borrower(uuid, lib.borrower_kind, uuid, uuid) to ucmaqs_app;

-- Staff searching the catalogue (any staff with lib.catalogue.view) use the same search, in scope.
create or replace function lib.search(p_inst uuid, p_q text, p_material text) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select lib.search_json(i.id, p_q, nullif(p_material, '')::lib.material) from org.institutions i where i.id = p_inst and app.can_see(i.group_id, i.id)
$$;
revoke execute on function lib.search(uuid, text, text) from public;
grant execute on function lib.search(uuid, text, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('lib.catalogue.view', 'lib', 'Search the library catalogue and see copies', false),
  ('lib.catalogue.manage', 'lib', 'Add and edit titles, digital resources and copies; withdraw or write off copies', false),
  ('lib.circulation.manage', 'lib', 'Issue, return and renew items, take reservations and record lost items', false),
  ('lib.config.manage', 'lib', 'Library lending rules, fines and opening days', true),
  ('lib.fine.collect', 'lib', 'Collect library fines and issue receipts', true),
  ('lib.fine.waive', 'lib', 'Waive library fines with a reason', true),
  ('lib.report.view', 'lib', 'Library circulation, overdue and fine reports', false);

with grants (role_code, perms) as (values
  ('super_admin', array['lib.catalogue.view', 'lib.catalogue.manage', 'lib.circulation.manage', 'lib.config.manage', 'lib.fine.collect', 'lib.fine.waive', 'lib.report.view']),
  ('group_admin', array['lib.catalogue.view', 'lib.catalogue.manage', 'lib.circulation.manage', 'lib.config.manage', 'lib.fine.collect', 'lib.fine.waive', 'lib.report.view']),
  ('institution_admin', array['lib.catalogue.view', 'lib.catalogue.manage', 'lib.circulation.manage', 'lib.config.manage', 'lib.fine.collect', 'lib.fine.waive', 'lib.report.view']),
  ('librarian', array['lib.catalogue.view', 'lib.catalogue.manage', 'lib.circulation.manage', 'lib.config.manage', 'lib.fine.collect', 'lib.fine.waive', 'lib.report.view']),
  ('principal', array['lib.catalogue.view', 'lib.fine.waive', 'lib.report.view']),
  ('vice_principal', array['lib.catalogue.view', 'lib.report.view']),
  ('hod', array['lib.catalogue.view']),
  ('faculty', array['lib.catalogue.view']),
  ('iqac_coordinator', array['lib.catalogue.view', 'lib.report.view']),
  ('accreditation_coordinator', array['lib.report.view']),
  ('group_management', array['lib.report.view']),
  ('auditor', array['lib.catalogue.view', 'lib.report.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
