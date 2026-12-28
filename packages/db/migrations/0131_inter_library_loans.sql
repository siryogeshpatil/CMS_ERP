-- Library: inter-library loans. Borrowing: the library gets an item it does not hold from a
-- partner library for one of its readers (a student or staff member), and sends it back by the
-- partner's due date. Lending: a partner library borrows one of this library's copies, which is
-- out of circulation (status "inter_library") from when it is sent until it comes back.

alter type lib.copy_status add value if not exists 'inter_library';

create table lib.ill_requests (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  direction text not null check (direction in ('borrowing', 'lending')),
  partner text not null check (length(partner) between 2 and 200),
  partner_ref text check (partner_ref is null or length(partner_ref) between 1 and 100),
  -- Borrowing: the item asked for. Lending: filled from the copy.
  item_title text not null check (length(item_title) between 1 and 500),
  item_details text not null default '' check (length(item_details) <= 1000),
  copy_id uuid references lib.copies (id),
  -- Borrowing: the reader it is for.
  borrower_kind lib.borrower_kind,
  enrolment_id uuid references stu.enrolments (id),
  user_id uuid references iam.users (id),
  status text not null default 'requested' check (status in ('requested', 'in_hand', 'returned', 'cancelled')),
  requested_on date not null,
  -- Borrowing: when it arrived here. Lending: when it was sent.
  in_hand_on date,
  due_back_on date,
  returned_on date,
  charges numeric(10, 2) not null default 0 check (charges >= 0),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 3 and 500),
  note text not null default '' check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((direction = 'lending') = (copy_id is not null)),
  check ((direction = 'borrowing') = (borrower_kind is not null)),
  check (borrower_kind is null or ((borrower_kind = 'student') = (enrolment_id is not null) and (borrower_kind = 'staff') = (user_id is not null))),
  check ((status in ('in_hand', 'returned')) = (in_hand_on is not null and due_back_on is not null)),
  check ((status = 'returned') = (returned_on is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  check (in_hand_on is null or in_hand_on >= requested_on),
  check (due_back_on is null or due_back_on >= in_hand_on),
  check (returned_on is null or returned_on >= in_hand_on),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index ill_requests_inst_idx on lib.ill_requests (institution_id, status, requested_on desc);
create unique index ill_requests_open_copy_idx on lib.ill_requests (copy_id) where status in ('requested', 'in_hand');

-- Checks each step, and takes a lent copy out of circulation and back. Runs as the owner,
-- because a copy's status is otherwise changed only by the library's own functions.
create or replace function lib.check_ill_request() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not app.can_see(new.group_id, new.institution_id) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  if tg_op = 'UPDATE' then
    if old.status in ('returned', 'cancelled') then
      raise exception 'this request is %', old.status using errcode = '55000';
    end if;
    if (new.direction, new.copy_id, new.borrower_kind, new.enrolment_id, new.user_id, new.institution_id)
       is distinct from (old.direction, old.copy_id, old.borrower_kind, old.enrolment_id, old.user_id, old.institution_id) then
      raise exception 'the kind of request, the copy and the reader cannot change' using errcode = '55000';
    end if;
    if old.status = 'requested' and new.status = 'returned' or old.status = 'in_hand' and new.status = 'requested' then
      raise exception 'the item must be in hand first' using errcode = '55000';
    end if;
  end if;
  if new.requested_on > today or new.in_hand_on > today or new.returned_on > today then
    raise exception 'a date is in the future' using errcode = '55000';
  end if;
  if new.direction = 'lending' then
    select * into c from lib.copies where id = new.copy_id for update;
    if c.id is null or c.institution_id <> new.institution_id then
      raise exception 'copy not found' using errcode = '55000';
    end if;
    if tg_op = 'INSERT' then
      select t.title into new.item_title from lib.titles t where t.id = c.title_id;
      new.item_details := 'Accession ' || c.accession_no;
    end if;
    if new.status = 'in_hand' and (tg_op = 'INSERT' or old.status <> 'in_hand') then
      if c.status <> 'available' then
        raise exception 'the copy is %, not on the shelf', replace(c.status::text, '_', ' ') using errcode = '55000';
      end if;
      update lib.copies set status = 'inter_library', updated_by = app.current_user_id() where id = c.id;
    elsif tg_op = 'UPDATE' and old.status = 'in_hand' and new.status = 'returned' then
      update lib.copies set status = 'available', updated_by = app.current_user_id() where id = c.id;
      perform lib.release_copy(c.id);
    end if;
  elsif tg_op = 'INSERT' then
    if new.enrolment_id is not null and not exists (select 1 from stu.enrolments e where e.id = new.enrolment_id and e.institution_id = new.institution_id) then
      raise exception 'reader not found' using errcode = '55000';
    end if;
    if new.user_id is not null and not lib.is_staff(new.institution_id, new.user_id) then
      raise exception 'reader not found' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_ill before insert or update on lib.ill_requests for each row execute function lib.check_ill_request();
create trigger touch before update on lib.ill_requests for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.ill_requests for each row execute function ops.audit_row();
alter table lib.ill_requests enable row level security;
create policy rw on lib.ill_requests for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on lib.ill_requests to ucmaqs_app;

-- A copy out on an inter-library loan is not changed by hand either.
create or replace function lib.set_copy_status(p_copy uuid, p_version int, p_status lib.copy_status, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c lib.copies := lib.load_copy(p_copy);
begin
  if c.version <> p_version then
    return false;
  end if;
  if c.status::text in ('on_loan', 'on_hold', 'inter_library') then
    raise exception 'this copy is %; return it or cancel the reservation first', replace(c.status::text, '_', ' ') using errcode = '55000';
  end if;
  if p_status::text in ('on_loan', 'on_hold', 'inter_library') then
    raise exception 'issue the copy, lend it to a library, or let a reservation hold it instead' using errcode = '22023';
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
