-- NTF: account emails in the delivery log. Invites (the link to set a first password) and
-- password-reset links are sent at once by the API rather than through the queue, so they were
-- missing from the delivery log an institution checks when someone says "I never got the email".
-- Each one is now recorded, sent or failed, at every institution where the person holds a role.
-- The link itself is a secret and is never stored; the address is masked like other deliveries.
-- These rows cannot be sent again from the log: a new invite or reset link is the way to resend.

create or replace function ntf.log_account_email(p_user uuid, p_kind text, p_sent boolean, p_error text) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_to text;
  n int;
begin
  if p_kind not in ('account.invite', 'account.password_reset') then
    raise exception 'unknown account email %', p_kind using errcode = '22023';
  end if;
  select email::text into v_to from iam.users where id = p_user;
  if v_to is null then
    return 0;
  end if;
  insert into ntf.deliveries (user_id, group_id, institution_id, kind, channel, to_masked, status, attempts, last_error, sent_at)
  select distinct on (a.institution_id) p_user, a.group_id, a.institution_id, p_kind, 'email', ntf.mask('email', v_to),
         case when p_sent then 'sent' else 'failed' end::ntf.delivery_status, 1, case when not p_sent then left(p_error, 500) end,
         case when p_sent then now() end
    from iam.user_role_assignments a
   where a.user_id = p_user and a.institution_id is not null and a.revoked_at is null
     and (a.valid_to is null or a.valid_to > now());
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function ntf.log_account_email(uuid, text, boolean, text) from public;
grant execute on function ntf.log_account_email(uuid, text, boolean, text) to ucmaqs_app;

-- An account email is not requeued: the queue has no template to render it from, and the old link
-- may have been used or have expired.
create or replace function ntf.retry_delivery(p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d ntf.deliveries;
begin
  select * into d from ntf.deliveries where id = p_id;
  if not found or not app.can_see(d.group_id, d.institution_id) then
    raise exception 'delivery not found' using errcode = 'P0002';
  end if;
  if d.kind like 'account.%' then
    raise exception 'an account email cannot be sent again from the log; send a new invite or password reset link' using errcode = '55000';
  end if;
  if d.status <> 'failed' then
    raise exception 'only a failed message can be sent again' using errcode = '55000';
  end if;
  update ntf.deliveries set status = 'queued', attempts = 0, next_attempt_at = now() where id = p_id;
  perform ops.log_event('ntf.delivery_retry', 'ntf.deliveries', p_id, jsonb_build_object('channel', d.channel, 'kind', d.kind), null);
end $$;
