-- Library: journal subscriptions and serials control. A subscription is a catalogued journal or
-- magazine taken from a vendor for a period at a cost, with how often it comes out. The issues
-- expected in the period are laid out from the frequency; each is checked in when it arrives.
-- An issue not received some days (the grace) after it was due is claimed from the vendor,
-- and the claims list gathers those by vendor. Special issues can be added by hand.

create table lib.subscriptions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title_id uuid not null references lib.titles (id),
  vendor text not null check (length(vendor) between 2 and 200),
  order_ref text check (order_ref is null or length(order_ref) between 1 and 100),
  starts_on date not null,
  ends_on date not null,
  frequency text not null check (frequency in ('weekly', 'fortnightly', 'monthly', 'bimonthly', 'quarterly', 'half_yearly', 'yearly')),
  first_issue_on date not null,
  copies int not null default 1 check (copies between 1 and 50),
  cost numeric(12, 2) not null default 0 check (cost >= 0),
  -- Days after an issue was due before it is claimed from the vendor.
  grace_days int not null default 30 check (grace_days between 0 and 365),
  status text not null default 'active' check (status in ('active', 'cancelled')),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 3 and 500),
  note text not null default '' check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  check (ends_on > starts_on and ends_on <= starts_on + interval '5 years'),
  check (first_issue_on between starts_on and ends_on),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index subscriptions_inst_idx on lib.subscriptions (institution_id, ends_on);

create table lib.serial_issues (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  subscription_id uuid not null,
  expected_on date not null,
  -- As printed, for example "Vol. 12, No. 3"; until received, "Issue 3".
  label text not null check (length(label) between 1 and 100),
  special boolean not null default false,
  status text not null default 'expected' check (status in ('expected', 'received', 'claimed')),
  received_on date,
  claims int not null default 0 check (claims between 0 and 20),
  last_claimed_on date,
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((status = 'received') = (received_on is not null)),
  check ((claims > 0) = (last_claimed_on is not null)),
  foreign key (subscription_id, institution_id) references lib.subscriptions (id, institution_id) on delete cascade
);
create index serial_issues_sub_idx on lib.serial_issues (subscription_id, expected_on);
create index serial_issues_open_idx on lib.serial_issues (institution_id, expected_on) where status <> 'received';

create or replace function lib.check_subscription() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from lib.serial_issues where subscription_id = old.id and status = 'received') then
      raise exception 'issues of this subscription have been received; cancel it instead' using errcode = '55000';
    end if;
    return old;
  end if;
  if not exists (select 1 from lib.titles t where t.id = new.title_id and t.institution_id = new.institution_id and t.material in ('journal', 'magazine')) then
    raise exception 'choose a journal or magazine from this library''s catalogue' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'cancelled' then
      raise exception 'the subscription is cancelled' using errcode = '55000';
    end if;
    if (new.title_id, new.starts_on, new.ends_on, new.frequency, new.first_issue_on) is distinct from (old.title_id, old.starts_on, old.ends_on, old.frequency, old.first_issue_on) then
      raise exception 'the journal, period and frequency are fixed once the issues are laid out' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;

create or replace function lib.check_serial_issue() returns trigger
language plpgsql as $$
declare
  s lib.subscriptions;
begin
  select * into s from lib.subscriptions where id = case when tg_op = 'DELETE' then old.subscription_id else new.subscription_id end;
  if s.id is null then
    return case when tg_op = 'DELETE' then old else new end;  -- the subscription itself is being deleted
  end if;
  if tg_op = 'DELETE' then
    if old.status = 'received' then
      raise exception 'a received issue is kept' using errcode = '55000';
    end if;
    return old;
  end if;
  if s.status = 'cancelled' and (tg_op = 'INSERT' or new.status is distinct from old.status and new.status <> 'received') then
    raise exception 'the subscription is cancelled' using errcode = '55000';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  if new.expected_on not between s.starts_on and s.ends_on + 90 then
    raise exception 'the issue must be due within the subscription (% to %)', s.starts_on, s.ends_on using errcode = '55000';
  end if;
  if new.received_on is not null and new.received_on > current_date then
    raise exception 'the receiving date is in the future' using errcode = '55000';
  end if;
  return new;
end $$;

-- Lays out the issues expected in the period from the frequency, once.
create or replace function lib.lay_out_issues(p_sub uuid) returns int
language plpgsql as $$
declare
  s lib.subscriptions;
  step interval;
  d date;
  n int := 0;
begin
  select * into s from lib.subscriptions where id = p_sub;
  if s.id is null then
    raise exception 'subscription not found' using errcode = 'P0002';
  end if;
  step := case s.frequency when 'weekly' then interval '7 days' when 'fortnightly' then interval '14 days' when 'monthly' then interval '1 month'
            when 'bimonthly' then interval '2 months' when 'quarterly' then interval '3 months' when 'half_yearly' then interval '6 months' else interval '1 year' end;
  loop
    d := (s.first_issue_on + step * n)::date;
    exit when d > s.ends_on or n >= 300;
    n := n + 1;
    insert into lib.serial_issues (group_id, institution_id, subscription_id, expected_on, label, created_by, updated_by)
    values (s.group_id, s.institution_id, s.id, d, 'Issue ' || n, app.current_user_id(), app.current_user_id());
  end loop;
  return n;
end $$;

create trigger check_subscription before insert or update or delete on lib.subscriptions for each row execute function lib.check_subscription();
create trigger check_issue before insert or update or delete on lib.serial_issues for each row execute function lib.check_serial_issue();
create trigger touch before update on lib.subscriptions for each row execute function app.touch_row();
create trigger touch before update on lib.serial_issues for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.subscriptions for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on lib.serial_issues for each row execute function ops.audit_row();
alter table lib.subscriptions enable row level security;
alter table lib.serial_issues enable row level security;
create policy rw on lib.subscriptions for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on lib.serial_issues for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update, delete on lib.subscriptions, lib.serial_issues to ucmaqs_app;
grant execute on function lib.lay_out_issues(uuid) to ucmaqs_app;
