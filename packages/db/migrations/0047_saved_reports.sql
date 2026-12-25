-- RPT: saved reports and scheduled reports by email.
--
-- A user saves a report with its filters under a name, to run again in one click. A saved report
-- may also run on a schedule (daily, weekly or monthly, at an hour in the user's time zone) and
-- arrive at the user's own email address as Excel, CSV or PDF. A scheduled run uses the owner's
-- access at the time it runs, so it never shows more than the owner could see on screen; if the
-- owner's account is no longer active or they lost the report's permission, nothing is sent and
-- the run is recorded as failed. Dates can be relative (the last 7 days, last month) so a
-- schedule reports on the period just ended. Saved reports are private to their owner.

create schema rpt;
grant usage on schema rpt to ucmaqs_app;

create table rpt.saved_reports (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references iam.users (id),
  report_key text not null check (report_key ~ '^[a-z][a-z0-9_-]{1,40}$'),
  name text not null check (length(name) between 2 and 100),
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object'),
  date_range text not null default 'fixed' check (date_range in ('fixed', 'last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_year')),
  format text not null default 'xlsx' check (format in ('xlsx', 'csv', 'pdf')),
  frequency text not null default 'none' check (frequency in ('none', 'daily', 'weekly', 'monthly')),
  weekday int check (weekday between 1 and 7),
  month_day int check (month_day between 1 and 28),
  send_hour int not null default 7 check (send_hour between 0 and 23),
  timezone text not null default 'Asia/Kolkata',
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text check (last_status in ('sent', 'failed')),
  last_error text,
  last_rows int,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (frequency <> 'weekly' or weekday is not null),
  check (frequency <> 'monthly' or month_day is not null),
  unique (user_id, name)
);
create index saved_reports_due on rpt.saved_reports (next_run_at) where next_run_at is not null;

-- The next time a schedule fires after p_after, or null for none.
create or replace function rpt.next_run(p_frequency text, p_weekday int, p_month_day int, p_hour int, p_tz text, p_after timestamptz)
returns timestamptz
language plpgsql immutable set search_path = pg_catalog, pg_temp as $$
declare
  v_local timestamp := p_after at time zone p_tz;
  v_day date := v_local::date;
  v_at timestamp;
begin
  if p_frequency = 'none' then
    return null;
  end if;
  for i in 0..62 loop
    v_at := (v_day + i) + make_interval(hours => p_hour);
    if v_at > v_local and (
         p_frequency = 'daily'
      or (p_frequency = 'weekly' and extract(isodow from v_day + i)::int = p_weekday)
      or (p_frequency = 'monthly' and extract(day from v_day + i)::int = p_month_day)) then
      return v_at at time zone p_tz;
    end if;
  end loop;
  return null;
end $$;

create or replace function rpt.check_saved() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'unknown time zone %', new.timezone using errcode = '22023';
  end if;
  if tg_op = 'INSERT' or (new.frequency, new.weekday, new.month_day, new.send_hour, new.timezone)
                       is distinct from (old.frequency, old.weekday, old.month_day, old.send_hour, old.timezone) then
    new.next_run_at := rpt.next_run(new.frequency, new.weekday, new.month_day, new.send_hour, new.timezone, now());
  end if;
  if new.frequency = 'none' then
    new.next_run_at := null;
  end if;
  return new;
end $$;
create trigger check_row before insert or update on rpt.saved_reports for each row execute function rpt.check_saved();
create trigger touch before update on rpt.saved_reports for each row execute function app.touch_row();
create trigger audit after insert or update or delete on rpt.saved_reports for each row execute function ops.audit_row();
alter table rpt.saved_reports enable row level security;
create policy own on rpt.saved_reports for all using (user_id = app.current_user_id()) with check (user_id = app.current_user_id());
grant select, insert (user_id, report_key, name, filters, date_range, format, frequency, weekday, month_day, send_hour, timezone, created_by, updated_by),
      update (name, filters, date_range, format, frequency, weekday, month_day, send_hour, timezone, updated_by), delete on rpt.saved_reports to ucmaqs_app;

-- The scheduler: takes the runs that are due and moves each one's next run on, so that a run is
-- taken once even with several API servers. A run missed while the server was down runs once.
create or replace function rpt.claim_due(p_limit int)
returns table (id uuid, user_id uuid, email text, display_name text, mfa_enabled boolean, user_active boolean,
               report_key text, name text, filters jsonb, date_range text, format text, timezone text, due_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  return query
  with due as (
    select s.id, s.next_run_at as due_at from rpt.saved_reports s
     where s.next_run_at is not null and s.next_run_at <= now()
     order by s.next_run_at
     limit p_limit
     for update skip locked
  ), moved as (
    update rpt.saved_reports s
       set next_run_at = rpt.next_run(s.frequency, s.weekday, s.month_day, s.send_hour, s.timezone, now())
      from due where s.id = due.id
    returning s.*, due.due_at as was_due
  )
  select m.id, m.user_id, u.email::text, u.display_name, u.mfa_enabled,
         (u.status = 'active' and (u.valid_until is null or u.valid_until > now())),
         m.report_key, m.name, m.filters, m.date_range, m.format, m.timezone, m.was_due
    from moved m join iam.users u on u.id = m.user_id;
end $$;

create or replace function rpt.finish_run(p_id uuid, p_ok boolean, p_error text, p_rows int) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  update rpt.saved_reports set last_run_at = now(), last_status = case when p_ok then 'sent' else 'failed' end,
         last_error = case when p_ok then null else left(p_error, 500) end, last_rows = p_rows
   where id = p_id
$$;
revoke execute on function rpt.claim_due(int), rpt.finish_run(uuid, boolean, text, int) from public;
grant execute on function rpt.claim_due(int), rpt.finish_run(uuid, boolean, text, int) to ucmaqs_app;
