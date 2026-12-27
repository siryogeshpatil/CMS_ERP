-- LIB-01 with FIN: staff pay their own library fines online from My library, as students do from
-- the portal. A staff fine's online payment has no enrolment; it is tied to the fine, whose
-- borrower is the signed-in user.

alter table fin.online_payments drop constraint online_payments_for_one;
alter table fin.online_payments add constraint online_payments_for_one check (
  (invoice_id is not null and enrolment_id is not null and contribution_id is null and fine_id is null)
  or (invoice_id is null and enrolment_id is null and contribution_id is not null and fine_id is null)
  or (invoice_id is null and contribution_id is null and fine_id is not null));

-- The member of staff starts a payment for one of their own fines, in full. An open link is reused.
create or replace function lib.my_staff_start_online_payment(p_fine uuid, p_gateway text, p_minutes int) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines;
  v_on boolean;
  v_id uuid;
begin
  select * into f from lib.fines where id = p_fine and user_id = app.current_user_id() for update;
  if f.id is null or not lib.is_staff(f.institution_id, app.current_user_id()) then
    raise exception 'fine not found' using errcode = 'P0002';
  end if;
  select online_payments into v_on from fin.settings where institution_id = f.institution_id;
  if not coalesce(v_on, false) then
    raise exception 'your college does not take payments online yet' using errcode = '55000';
  end if;
  if f.status <> 'due' then
    raise exception 'this fine is already %', f.status using errcode = '55000';
  end if;
  select o.id into v_id from fin.online_payments o
   where o.fine_id = f.id and o.status = 'created' and o.pay_url is not null and o.expires_at > now() + interval '5 minutes'
     and o.created_by = app.current_user_id()
   order by o.created_at desc limit 1;
  if v_id is not null then
    return v_id;
  end if;
  insert into fin.online_payments (group_id, institution_id, fine_id, amount, gateway, expires_at, created_by, updated_by)
  values (f.group_id, f.institution_id, f.id, f.amount, p_gateway, now() + make_interval(mins => p_minutes), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function lib.my_staff_start_online_payment(uuid, text, int) from public;
grant execute on function lib.my_staff_start_online_payment(uuid, text, int) to ucmaqs_app;

-- My library now says, per institution, whether its fines can be paid online.
create or replace function lib.my_staff_library() returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('institutionId', i.id, 'institutionName', i.name,
                                               'payOnline', coalesce((select s.online_payments from fin.settings s where s.institution_id = i.id), false))
                            || lib.mine_json(i.id, null, app.current_user_id()) order by i.name), '[]'::jsonb)
    from org.institutions i
   where lib.is_staff(i.id, app.current_user_id())
     and (exists (select 1 from lib.policies p where p.institution_id = i.id and p.borrower_kind = 'staff')
          or exists (select 1 from lib.loans l where l.institution_id = i.id and l.user_id = app.current_user_id())
          or exists (select 1 from lib.fines f where f.institution_id = i.id and f.user_id = app.current_user_id()))
$$;
revoke execute on function lib.my_staff_library() from public;
grant execute on function lib.my_staff_library() to ucmaqs_app;
