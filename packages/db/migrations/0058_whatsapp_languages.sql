-- WhatsApp messages and templates in several languages.
--
-- WhatsApp Business only delivers templates the institution has had approved; a template here
-- names the approved template and its language, and its body (with the usual placeholders) is
-- the approved text, whose placeholders are sent in order as the template's parameters.
-- WhatsApp needs each person's opt-in, so it is off for everyone until they turn it on.
--
-- Each template has a language. A person gets the template in their preferred language, or else
-- in the institution's default language; with neither, nothing goes out on that channel.

alter table org.institutions add column default_language text not null default 'en' check (default_language ~ '^[a-z]{2,3}$');
alter table iam.users add column preferred_language text check (preferred_language is null or preferred_language ~ '^[a-z]{2,3}$');

alter table ntf.templates add column language text not null default 'en' check (language ~ '^[a-z]{2,3}$');
alter table ntf.templates add column wa_template_name text check (wa_template_name is null or (wa_template_name ~ '^[a-z0-9_]+$' and length(wa_template_name) <= 512));
alter table ntf.templates drop constraint templates_institution_id_kind_channel_key;
alter table ntf.templates add constraint templates_one_per_language unique (institution_id, kind, channel, language);
-- Re-state the channel rules with WhatsApp: no subject, an approved template name, at most 1,024 characters.
alter table ntf.templates drop constraint templates_check;
alter table ntf.templates drop constraint templates_check1;
alter table ntf.templates drop constraint templates_check2;
alter table ntf.templates drop constraint templates_check3;
alter table ntf.templates add constraint templates_channel_rules check (
  (channel = 'email') = (subject is not null)
  and (channel <> 'sms' or (dlt_template_id is not null and length(body) <= 500))
  and (channel = 'sms' or dlt_template_id is null)
  and (channel = 'whatsapp') = (wa_template_name is not null)
  and (channel <> 'whatsapp' or length(body) <= 1024)
);

alter table ntf.deliveries add column language text;

create or replace function ntf.mask(p_channel ntf.channel, p_to text) returns text
language sql immutable as $$
  select case when p_to is null then ''
              when p_channel in ('sms', 'whatsapp') then repeat('*', greatest(length(p_to) - 4, 0)) || right(p_to, 4)
              else left(split_part(p_to, '@', 1), 1) || '***@' || split_part(p_to, '@', 2) end
$$;

-- Queues one message per channel that has a template for the kind, in the person's language.
create or replace function ntf.enqueue() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t record;
  u record;
  v_default text;
  v_to text;
  v_reason text;
begin
  if new.institution_id is null then
    return null;
  end if;
  select email::text as email, mobile, status, preferred_language into u from iam.users where id = new.user_id;
  select default_language into v_default from org.institutions where id = new.institution_id;
  for t in
    select distinct on (x.channel) x.* from ntf.templates x
     where x.institution_id = new.institution_id and x.kind = new.kind and x.active and x.language in (coalesce(u.preferred_language, v_default), v_default)
     order by x.channel, (x.language = coalesce(u.preferred_language, v_default)) desc
  loop
    v_to := case t.channel when 'email' then u.email else u.mobile end;
    v_reason := case
      when u.status <> 'active' then 'the account is not active'
      when v_to is null then 'no mobile number on the account'
      when t.channel = 'whatsapp' and not exists (select 1 from ntf.preferences p where p.user_id = new.user_id and p.kind = new.kind and p.channel = 'whatsapp' and p.enabled)
        then 'not turned on for WhatsApp by the user'
      when exists (select 1 from ntf.preferences p where p.user_id = new.user_id and p.kind = new.kind and p.channel = t.channel and not p.enabled)
        then 'turned off by the user'
    end;
    insert into ntf.deliveries (notification_id, user_id, group_id, institution_id, kind, channel, template_id, language, to_masked, status, skip_reason, next_attempt_at)
    values (new.id, new.user_id, t.group_id, t.institution_id, new.kind, t.channel, t.id, t.language, ntf.mask(t.channel, v_to),
            case when v_reason is null then 'queued' else 'skipped' end::ntf.delivery_status, v_reason,
            case when v_reason is null then now() end);
  end loop;
  return null;
end $$;

-- WhatsApp can be turned on for any kind (it needs opt-in), and off like the other channels.
create or replace function ntf.check_preference() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not new.enabled and new.channel <> 'whatsapp' and not (select can_opt_out from ntf.event_types where kind = new.kind) then
    raise exception 'these messages cannot be turned off' using errcode = '55000';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop function ntf.claim_deliveries(int, ntf.channel[]);
create function ntf.claim_deliveries(p_limit int, p_channels ntf.channel[])
returns table (id uuid, channel ntf.channel, to_address text, subject text, body text, dlt_template_id text, wa_template_name text, language text, vals jsonb)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update ntf.deliveries d set status = 'skipped', skip_reason = 'the message or its template is no longer available', next_attempt_at = null
   where d.status = 'queued' and d.next_attempt_at <= now()
     and (d.notification_id is null
          or not exists (select 1 from ntf.templates t where t.id = d.template_id and t.active)
          or not exists (select 1 from iam.users u where u.id = d.user_id and u.status = 'active'));
  update ntf.deliveries d set status = 'skipped', next_attempt_at = null,
         skip_reason = case d.channel when 'sms' then 'SMS is not set up on this server' when 'whatsapp' then 'WhatsApp is not set up on this server'
                                      else 'email is not set up on this server' end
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
         t.subject, t.body, t.dlt_template_id, t.wa_template_name, t.language,
         jsonb_build_object('name', u.display_name, 'title', n.title, 'body', n.body, 'link', coalesce(n.link, ''), 'institution', i.name)
    from took
    join iam.users u on u.id = took.user_id
    join ntf.templates t on t.id = took.template_id
    join ntf.notifications n on n.id = took.notification_id
    join org.institutions i on i.id = took.institution_id;
end $$;
revoke execute on function ntf.claim_deliveries(int, ntf.channel[]) from public;
grant execute on function ntf.claim_deliveries(int, ntf.channel[]) to ucmaqs_app;
