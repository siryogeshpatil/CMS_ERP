-- NTF-01, second part: email and SMS alongside the in-app inbox, with templates, preferences and
-- delivery logs.
--
-- Every in-app notification may also go out by email and SMS. Whether it does is decided per
-- institution and per kind of news: the institution writes a template for that kind and channel.
-- With no template, nothing goes out on that channel. Each user can turn a channel off for a
-- kind, except where the kind cannot be refused (fee invoices and receipts). Every message that
-- is queued, sent, failed or skipped leaves a row in the delivery log; the log keeps a masked
-- address and never the message text.
--
-- Sending happens in the API: it claims queued rows, renders the template, hands the message to
-- the configured email or SMS provider and records the outcome, retrying with back-off.

create type ntf.channel as enum ('email', 'sms');
create type ntf.delivery_status as enum ('queued', 'sent', 'failed', 'skipped');

-- The kinds of news the system raises. These are fixed by the code that raises them.
create table ntf.event_types (
  kind text primary key check (kind ~ '^[a-z_.]{2,40}$'),
  label text not null,
  recipients text not null,
  can_opt_out boolean not null default true
);
insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('announcement', 'Announcements', 'Students and staff named in the announcement', true),
  ('exam.published', 'Online exam published', 'Students of the class', true),
  ('exam.results', 'Online exam results released', 'Students who took the exam', true),
  ('assignment.published', 'Assignment set', 'Students of the class', true),
  ('assignment.returned', 'Assignment marked and returned', 'The student', true),
  ('feedback.open', 'Feedback open', 'Students asked for feedback', true),
  ('results.published', 'Results published', 'Students in the result', true),
  ('fee.invoice', 'Fee invoice raised', 'The student', false),
  ('fee.receipt', 'Fee payment received', 'The student', false),
  ('grievance.update', 'Grievance update', 'The person who raised it', true),
  ('placement.drive', 'Placement drive open', 'Eligible students', true),
  ('placement.cancelled', 'Placement drive cancelled', 'Students who applied', true),
  ('ews.flag', 'Student flagged by early warning', 'The student''s mentor', true);
grant select on ntf.event_types to ucmaqs_app;

-- Templates may use only these placeholders.
create or replace function ntf.check_placeholders(p text) returns boolean
language sql immutable as $$
  select not exists (
    select 1 from regexp_matches(coalesce(p, ''), '\{\{([^}]*)\}\}', 'g') as m(x)
     where btrim(m.x[1]) not in ('name', 'title', 'body', 'link', 'institution'))
$$;

create table ntf.templates (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  kind text not null references ntf.event_types (kind),
  channel ntf.channel not null,
  subject text check (subject is null or length(subject) between 1 and 200),
  body text not null check (length(body) between 1 and 5000),
  -- India: every commercial SMS must use a template registered on the operator's DLT platform.
  dlt_template_id text check (dlt_template_id is null or dlt_template_id ~ '^[0-9]{12,25}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, kind, channel),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check ((channel = 'email') = (subject is not null)),
  check (channel = 'email' or dlt_template_id is not null),
  check (channel = 'email' or length(body) <= 500),
  check (channel = 'sms' or dlt_template_id is null),
  check (ntf.check_placeholders(subject) and ntf.check_placeholders(body))
);

-- A user's own choices; a missing row means the channel is on.
create table ntf.preferences (
  user_id uuid not null references iam.users (id),
  kind text not null references ntf.event_types (kind),
  channel ntf.channel not null,
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, channel)
);

create or replace function ntf.check_preference() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not new.enabled and not (select can_opt_out from ntf.event_types where kind = new.kind) then
    raise exception 'these messages cannot be turned off' using errcode = '55000';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger check_row before insert or update on ntf.preferences for each row execute function ntf.check_preference();

alter table ntf.preferences enable row level security;
create policy own on ntf.preferences for all using (user_id = app.current_user_id()) with check (user_id = app.current_user_id());
grant select, insert, update, delete on ntf.preferences to ucmaqs_app;

create table ntf.deliveries (
  id uuid primary key default app.uuid_v7(),
  notification_id uuid references ntf.notifications (id) on delete set null,
  user_id uuid not null references iam.users (id),
  group_id uuid not null,
  institution_id uuid not null,
  kind text not null,
  channel ntf.channel not null,
  template_id uuid references ntf.templates (id),
  -- Masked, such as r***@college.edu or ******3210.
  to_masked text not null default '',
  status ntf.delivery_status not null default 'queued',
  skip_reason text,
  attempts int not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  provider_ref text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check ((status = 'skipped') = (skip_reason is not null)),
  check (status <> 'sent' or sent_at is not null)
);
create index deliveries_due on ntf.deliveries (next_attempt_at) where status = 'queued';
create index deliveries_log on ntf.deliveries (institution_id, created_at desc);

alter table ntf.deliveries enable row level security;
create policy see on ntf.deliveries for select using (app.can_see(group_id, institution_id) or user_id = app.current_user_id());
grant select on ntf.deliveries to ucmaqs_app;

create or replace function ntf.mask(p_channel ntf.channel, p_to text) returns text
language sql immutable as $$
  select case when p_to is null then ''
              when p_channel = 'sms' then repeat('*', greatest(length(p_to) - 4, 0)) || right(p_to, 4)
              else left(split_part(p_to, '@', 1), 1) || '***@' || split_part(p_to, '@', 2) end
$$;

-- ---------------------------------------------------------------------------
-- Queueing: each new in-app notification is checked against the institution's templates.

create or replace function ntf.enqueue() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t record;
  u record;
  v_to text;
  v_reason text;
begin
  if new.institution_id is null then
    return null;
  end if;
  select email::text as email, mobile, status into u from iam.users where id = new.user_id;
  for t in select * from ntf.templates where institution_id = new.institution_id and kind = new.kind and active loop
    v_to := case t.channel when 'email' then u.email else u.mobile end;
    v_reason := case
      when u.status <> 'active' then 'the account is not active'
      when v_to is null then 'no mobile number on the account'
      when exists (select 1 from ntf.preferences p where p.user_id = new.user_id and p.kind = new.kind and p.channel = t.channel and not p.enabled)
        then 'turned off by the user'
    end;
    insert into ntf.deliveries (notification_id, user_id, group_id, institution_id, kind, channel, template_id, to_masked, status, skip_reason, next_attempt_at)
    values (new.id, new.user_id, t.group_id, t.institution_id, new.kind, t.channel, t.id, ntf.mask(t.channel, v_to),
            case when v_reason is null then 'queued' else 'skipped' end::ntf.delivery_status, v_reason,
            case when v_reason is null then now() end);
  end loop;
  return null;
end $$;
create trigger deliver after insert on ntf.notifications for each row execute function ntf.enqueue();

-- A notification taken back (a withdrawn announcement) is not sent any more.
create or replace function ntf.on_withdraw() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update ntf.deliveries set status = 'skipped', skip_reason = 'withdrawn before it was sent', next_attempt_at = null
   where notification_id = old.id and status = 'queued';
  return old;
end $$;
create trigger withdraw before delete on ntf.notifications for each row execute function ntf.on_withdraw();

-- ---------------------------------------------------------------------------
-- Sending (called by the API's dispatcher, which runs without a signed-in user)

-- Takes up to p_limit due messages, holding each for ten minutes while it is sent.
create or replace function ntf.claim_deliveries(p_limit int, p_channels ntf.channel[])
returns table (id uuid, channel ntf.channel, to_address text, subject text, body text, dlt_template_id text, vals jsonb)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  -- Rows whose news or template has gone, or whose user cannot receive any more, are skipped.
  update ntf.deliveries d set status = 'skipped', skip_reason = 'the message or its template is no longer available', next_attempt_at = null
   where d.status = 'queued' and d.next_attempt_at <= now()
     and (d.notification_id is null
          or not exists (select 1 from ntf.templates t where t.id = d.template_id and t.active)
          or not exists (select 1 from iam.users u where u.id = d.user_id and u.status = 'active'));
  update ntf.deliveries d set status = 'skipped', next_attempt_at = null,
         skip_reason = case d.channel when 'sms' then 'SMS is not set up on this server' else 'email is not set up on this server' end
   where d.status = 'queued' and d.next_attempt_at <= now() and not d.channel = any (p_channels);
  return query
  with due as (
    select d.id from ntf.deliveries d
     where d.status = 'queued' and d.next_attempt_at <= now() and d.channel = any (p_channels)
     order by d.next_attempt_at
     limit p_limit
       for update skip locked
  ), took as (
    update ntf.deliveries d set attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
      from due where d.id = due.id
    returning d.*
  )
  select took.id, took.channel,
         case took.channel when 'email' then u.email::text else u.mobile end,
         t.subject, t.body, t.dlt_template_id,
         jsonb_build_object('name', u.display_name, 'title', n.title, 'body', n.body, 'link', coalesce(n.link, ''), 'institution', i.name)
    from took
    join iam.users u on u.id = took.user_id
    join ntf.templates t on t.id = took.template_id
    join ntf.notifications n on n.id = took.notification_id
    join org.institutions i on i.id = took.institution_id;
end $$;
revoke execute on function ntf.claim_deliveries(int, ntf.channel[]) from public;
grant execute on function ntf.claim_deliveries(int, ntf.channel[]) to ucmaqs_app;

-- Records how a send went: sent, or retried after 1, 4, 16, 64 minutes, then failed.
create or replace function ntf.finish_delivery(p_id uuid, p_ok boolean, p_ref text, p_error text)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_ok then
    update ntf.deliveries set status = 'sent', sent_at = now(), provider_ref = left(p_ref, 200), next_attempt_at = null, last_error = null
     where id = p_id and status = 'queued';
  else
    update ntf.deliveries
       set status = case when attempts >= 5 then 'failed' else 'queued' end::ntf.delivery_status,
           next_attempt_at = case when attempts >= 5 then null else now() + make_interval(mins => power(4, attempts - 1)::int) end,
           last_error = left(p_error, 500)
     where id = p_id and status = 'queued';
  end if;
end $$;
revoke execute on function ntf.finish_delivery(uuid, boolean, text, text) from public;
grant execute on function ntf.finish_delivery(uuid, boolean, text, text) to ucmaqs_app;

-- Puts a failed message back in the queue (the API checks the caller's permission first).
create or replace function ntf.retry_delivery(p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d ntf.deliveries;
begin
  select * into d from ntf.deliveries where id = p_id;
  if not found or not app.can_see(d.group_id, d.institution_id) then
    raise exception 'delivery not found' using errcode = 'P0002';
  end if;
  if d.status <> 'failed' then
    raise exception 'only a failed message can be sent again' using errcode = '55000';
  end if;
  update ntf.deliveries set status = 'queued', attempts = 0, next_attempt_at = now() where id = p_id;
  perform ops.log_event('ntf.delivery_retry', 'ntf.deliveries', p_id, jsonb_build_object('channel', d.channel, 'kind', d.kind), null);
end $$;
revoke execute on function ntf.retry_delivery(uuid) from public;
grant execute on function ntf.retry_delivery(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Touch, audit, row-level security, grants

create trigger touch before update on ntf.templates for each row execute function app.touch_row();
create trigger audit after insert or update or delete on ntf.templates for each row execute function ops.audit_row();
alter table ntf.templates enable row level security;
create policy rw on ntf.templates for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on ntf.templates to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('ntf.template.manage', 'ntf', 'Write the email and SMS templates that decide what goes out', false),
  ('ntf.delivery.view', 'ntf', 'See the email and SMS delivery log in scope', false),
  ('ntf.delivery.manage', 'ntf', 'Send queued messages now and retry failed ones', false);

with grants (role_code, perms) as (values
  ('super_admin', array['ntf.template.manage', 'ntf.delivery.view', 'ntf.delivery.manage']),
  ('group_admin', array['ntf.template.manage', 'ntf.delivery.view', 'ntf.delivery.manage']),
  ('institution_admin', array['ntf.template.manage', 'ntf.delivery.view', 'ntf.delivery.manage']),
  ('principal', array['ntf.template.manage', 'ntf.delivery.view', 'ntf.delivery.manage']),
  ('vice_principal', array['ntf.delivery.view']),
  ('auditor', array['ntf.delivery.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
