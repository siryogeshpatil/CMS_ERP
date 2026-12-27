-- RPT: scheduled reports for colleagues. The owner of a saved report may also have it sent to up
-- to 20 colleagues. A report is never sent with the owner's access to someone else: each recipient
-- must have an active account and the report's own permission, and gets the report run with their
-- own access, so it holds only what they could see on screen. A recipient who loses the account or
-- the permission is skipped, and the run says so. A recipient can stop receiving it at any time.

create table rpt.saved_report_recipients (
  id uuid primary key default app.uuid_v7(),
  saved_report_id uuid not null references rpt.saved_reports (id) on delete cascade,
  user_id uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (saved_report_id, user_id)
);
create index saved_report_recipients_user on rpt.saved_report_recipients (user_id);
create trigger audit after insert or delete on rpt.saved_report_recipients for each row execute function ops.audit_row();
alter table rpt.saved_report_recipients enable row level security;
-- The owner manages the list; a recipient sees and can remove only their own row.
create policy owner on rpt.saved_report_recipients for all
  using (exists (select 1 from rpt.saved_reports s where s.id = saved_report_id and s.user_id = app.current_user_id()))
  with check (exists (select 1 from rpt.saved_reports s where s.id = saved_report_id and s.user_id = app.current_user_id()));
create policy recipient on rpt.saved_report_recipients for select using (user_id = app.current_user_id());
create policy recipient_leaves on rpt.saved_report_recipients for delete using (user_id = app.current_user_id());
grant select, insert (saved_report_id, user_id, created_by), delete on rpt.saved_report_recipients to ucmaqs_app;

-- An active account by email, for adding a recipient; the API then checks its permission.
create or replace function rpt.find_recipient(p_email text) returns table (id uuid, email text, display_name text, mfa_enabled boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select u.id, u.email::text, u.display_name, u.mfa_enabled from iam.users u
   where lower(u.email::text) = lower(btrim(p_email)) and u.status = 'active' and (u.valid_until is null or u.valid_until > now())
$$;

-- The recipients of a saved report, for the scheduler and the owner's view.
create or replace function rpt.recipients_of(p_saved uuid)
returns table (user_id uuid, email text, display_name text, mfa_enabled boolean, user_active boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select u.id, u.email::text, u.display_name, u.mfa_enabled, (u.status = 'active' and (u.valid_until is null or u.valid_until > now()))
    from rpt.saved_report_recipients r join iam.users u on u.id = r.user_id
   where r.saved_report_id = p_saved
   order by u.display_name
$$;

-- The saved reports someone else sends to the caller.
create or replace function rpt.received() returns table (id uuid, name text, report_key text, owner_name text, frequency text, weekday int, month_day int,
                                                       send_hour int, timezone text, format text, next_run_at timestamptz)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.id, s.name, s.report_key, u.display_name, s.frequency, s.weekday, s.month_day, s.send_hour, s.timezone, s.format, s.next_run_at
    from rpt.saved_report_recipients r join rpt.saved_reports s on s.id = r.saved_report_id join iam.users u on u.id = s.user_id
   where r.user_id = app.current_user_id()
   order by s.name
$$;

-- A run that was sent may still carry a note (recipients who were skipped).
create or replace function rpt.finish_run(p_id uuid, p_ok boolean, p_error text, p_rows int) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  update rpt.saved_reports set last_run_at = now(), last_status = case when p_ok then 'sent' else 'failed' end,
         last_error = left(p_error, 500), last_rows = p_rows
   where id = p_id
$$;

revoke execute on function rpt.find_recipient(text), rpt.recipients_of(uuid), rpt.received() from public;
grant execute on function rpt.find_recipient(text), rpt.recipients_of(uuid), rpt.received() to ucmaqs_app;
