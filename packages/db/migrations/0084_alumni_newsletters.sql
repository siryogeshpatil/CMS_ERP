-- ALU-01: email newsletters to alumni. The office writes a newsletter for all its alumni, some
-- graduation years or one chapter, and sends it. DPDP: it goes only to alumni who agreed to be
-- contacted and have an email; consent is checked again just before each email leaves. Every
-- email carries a link that withdraws that consent, without signing in. The log keeps masked
-- addresses only.

create type alu.newsletter_status as enum ('draft', 'sent');
create type alu.newsletter_mail_status as enum ('queued', 'sent', 'failed', 'skipped');

create table alu.newsletters (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  subject text not null check (length(subject) between 3 and 200),
  body text not null check (length(body) between 10 and 20000),
  -- Graduation years it is for; null means every year.
  years int[] check (years is null or cardinality(years) between 1 and 60),
  chapter_id uuid references alu.chapters (id),
  status alu.newsletter_status not null default 'draft',
  sent_at timestamptz,
  sent_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check ((status = 'sent') = (sent_at is not null))
);
create index newsletters_inst on alu.newsletters (institution_id, created_at desc);

create or replace function alu.check_newsletter() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'a newsletter that was sent cannot be deleted' using errcode = '55000';
    end if;
    return old;
  end if;
  if new.chapter_id is not null and not exists (select 1 from alu.chapters c where c.id = new.chapter_id and c.institution_id = new.institution_id) then
    raise exception 'chapter not found' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new newsletter starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a newsletter stays with its institution' using errcode = '55000';
  end if;
  if old.status = 'sent' then
    raise exception 'a newsletter that was sent cannot be changed' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_newsletter before insert or update or delete on alu.newsletters for each row execute function alu.check_newsletter();
create trigger touch before update on alu.newsletters for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.newsletters for each row execute function ops.audit_row('body');
alter table alu.newsletters enable row level security;
create policy rw on alu.newsletters for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on alu.newsletters to ucmaqs_app;
grant update (subject, body, years, chapter_id, updated_by) on alu.newsletters to ucmaqs_app;

create table alu.newsletter_mails (
  id uuid primary key default app.uuid_v7(),
  newsletter_id uuid not null references alu.newsletters (id),
  group_id uuid not null,
  institution_id uuid not null,
  alumni_id uuid not null,
  to_masked text not null,
  status alu.newsletter_mail_status not null default 'queued',
  skip_reason text,
  attempts int not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  provider_ref text,
  sent_at timestamptz,
  -- sha256 of the unsubscribe token in the email; the token itself is never stored.
  unsubscribe_hash text unique,
  unsubscribed_at timestamptz,
  unique (newsletter_id, alumni_id),
  foreign key (alumni_id, institution_id) references alu.alumni (id, institution_id),
  check ((status = 'skipped') = (skip_reason is not null))
);
create index newsletter_mails_due on alu.newsletter_mails (next_attempt_at) where status = 'queued';
alter table alu.newsletter_mails enable row level security;
create policy read on alu.newsletter_mails for select using (app.can_see(group_id, institution_id));
grant select (id, newsletter_id, group_id, institution_id, alumni_id, to_masked, status, skip_reason, attempts, last_error, sent_at, unsubscribed_at)
  on alu.newsletter_mails to ucmaqs_app;

-- The alumni a newsletter is for: its years and chapter, whatever their consent.
create or replace function alu.newsletter_audience(p_newsletter uuid)
returns table (alumni_id uuid, email text, contact_consent boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id, nullif(btrim(a.email::text), ''), a.contact_consent
    from alu.newsletters n join alu.alumni a on a.institution_id = n.institution_id
   where n.id = p_newsletter
     and (n.years is null or a.graduation_year = any (n.years))
     and (n.chapter_id is null or exists (select 1 from alu.chapter_members m where m.chapter_id = n.chapter_id and m.alumni_id = a.id))
$$;
revoke execute on function alu.newsletter_audience(uuid) from public;

-- How many it would reach, and how many it would not and why.
create or replace function alu.newsletter_counts(p_newsletter uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from alu.newsletters n where n.id = p_newsletter and app.can_see(n.group_id, n.institution_id)) then
    raise exception 'newsletter not found' using errcode = 'P0002';
  end if;
  return (select jsonb_build_object(
    'reach', count(*) filter (where contact_consent and email is not null),
    'noConsent', count(*) filter (where not contact_consent),
    'noEmail', count(*) filter (where contact_consent and email is null))
    from alu.newsletter_audience(p_newsletter));
end $$;
revoke execute on function alu.newsletter_counts(uuid) from public;
grant execute on function alu.newsletter_counts(uuid) to ucmaqs_app;

-- Sends a draft: one queued email for each alumnus it reaches.
create or replace function alu.send_newsletter(p_newsletter uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  n alu.newsletters;
  v_count int;
begin
  select * into n from alu.newsletters where id = p_newsletter for update;
  if not found or not app.can_see(n.group_id, n.institution_id) then
    raise exception 'newsletter not found' using errcode = 'P0002';
  end if;
  if n.status <> 'draft' then
    raise exception 'this newsletter was already sent' using errcode = '55000';
  end if;
  insert into alu.newsletter_mails (newsletter_id, group_id, institution_id, alumni_id, to_masked, next_attempt_at)
  select n.id, n.group_id, n.institution_id, x.alumni_id, ntf.mask('email', x.email), now()
    from alu.newsletter_audience(n.id) x where x.contact_consent and x.email is not null;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'no alumni it is for have agreed to be contacted and have an email' using errcode = '55000';
  end if;
  update alu.newsletters set status = 'sent', sent_at = now(), sent_by = app.current_user_id() where id = n.id;
  return v_count;
end $$;
revoke execute on function alu.send_newsletter(uuid) from public;
grant execute on function alu.send_newsletter(uuid) to ucmaqs_app;

-- The background sender: takes due emails, checks consent once more, and gives each a fresh
-- unsubscribe token (returned once, stored only as its hash).
create or replace function alu.claim_newsletter_mails(p_limit int)
returns table (id uuid, to_address text, subject text, body text, name text, institution text, token text)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update alu.newsletter_mails m set status = 'skipped', next_attempt_at = null,
         skip_reason = case when not a.contact_consent then 'no longer agrees to be contacted' else 'no email on the record any more' end
    from alu.alumni a
   where a.id = m.alumni_id and m.status = 'queued' and m.next_attempt_at <= now()
     and (not a.contact_consent or nullif(btrim(a.email::text), '') is null);
  return query
  with due as (
    select m.id, encode(public.gen_random_bytes(24), 'hex') as token from alu.newsletter_mails m
     where m.status = 'queued' and m.next_attempt_at <= now()
     order by m.next_attempt_at
     limit p_limit
       for update skip locked
  ), took as (
    update alu.newsletter_mails m set attempts = m.attempts + 1, next_attempt_at = now() + interval '10 minutes',
           unsubscribe_hash = encode(public.digest(due.token, 'sha256'), 'hex')
      from due where m.id = due.id
    returning m.*, due.token
  )
  select took.id, btrim(a.email::text), n.subject, n.body, concat_ws(' ', s.first_name, s.middle_name, s.last_name), i.name, took.token
    from took
    join alu.newsletters n on n.id = took.newsletter_id
    join alu.alumni a on a.id = took.alumni_id
    join stu.students s on s.id = a.student_id
    join org.institutions i on i.id = took.institution_id;
end $$;
revoke execute on function alu.claim_newsletter_mails(int) from public;
grant execute on function alu.claim_newsletter_mails(int) to ucmaqs_app;

-- Three tries, ten minutes apart, then failed.
create or replace function alu.finish_newsletter_mail(p_id uuid, p_ok boolean, p_ref text, p_error text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update alu.newsletter_mails set
    status = case when p_ok then 'sent' when attempts >= 3 then 'failed' else 'queued' end::alu.newsletter_mail_status,
    sent_at = case when p_ok then now() end,
    provider_ref = nullif(p_ref, ''),
    last_error = case when p_ok then null else left(p_error, 500) end,
    next_attempt_at = case when p_ok or attempts >= 3 then null else now() + interval '10 minutes' end
  where id = p_id;
end $$;
revoke execute on function alu.finish_newsletter_mail(uuid, boolean, text, text) from public;
grant execute on function alu.finish_newsletter_mail(uuid, boolean, text, text) to ucmaqs_app;

-- The link in the email: withdraws the alumnus's consent to be contacted. Anyone holding the link
-- may do it, which is what DPDP asks (withdrawing as easy as giving); it never gives consent.
create or replace function alu.unsubscribe(p_hash text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  m alu.newsletter_mails;
begin
  select * into m from alu.newsletter_mails where unsubscribe_hash = p_hash;
  if not found then
    raise exception 'this link is not valid' using errcode = 'P0002';
  end if;
  update alu.alumni set contact_consent = false where id = m.alumni_id and contact_consent;
  update alu.newsletter_mails set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = m.id;
  return (select name from org.institutions where id = m.institution_id);
end $$;
revoke execute on function alu.unsubscribe(text) from public;
grant execute on function alu.unsubscribe(text) to ucmaqs_app;
