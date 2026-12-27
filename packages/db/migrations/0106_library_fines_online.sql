-- LIB-01 with FIN: a student pays a library fine online from the portal, through the same gateway
-- and the same college switch as online fees. When the gateway confirms it, the fine is paid
-- exactly once with a library receipt number; a fine that changed meanwhile (paid at the counter
-- or waived) is kept for the accounts office to refund, never applied blindly.

alter table fin.online_payments add column fine_id uuid references lib.fines (id);
alter table fin.online_payments drop constraint online_payments_for_one;
alter table fin.online_payments add constraint online_payments_for_one check (
  (invoice_id is not null and enrolment_id is not null and contribution_id is null and fine_id is null)
  or (invoice_id is null and enrolment_id is null and contribution_id is not null and fine_id is null)
  or (invoice_id is null and enrolment_id is not null and contribution_id is null and fine_id is not null));
-- Only a fee has a fee receipt; a gift or a fine is receipted on its own record.
alter table fin.online_payments drop constraint online_payments_paid;
alter table fin.online_payments add constraint online_payments_paid check (
  case when invoice_id is not null then (status = 'paid') = (payment_id is not null) else payment_id is null end);
create index online_payments_fine_idx on fin.online_payments (fine_id) where fine_id is not null;

alter table lib.fines drop constraint fines_paid_mode_check;
alter table lib.fines add constraint fines_paid_mode_check check (paid_mode in ('cash', 'upi', 'card', 'bank_transfer', 'cheque', 'online'));

-- Paying a fine that the gateway confirmed: the receipt number and the notice. Callers check the rest.
create or replace function lib.record_online_fine(p_id uuid, p_reference text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines;
  v_no text;
begin
  select * into f from lib.fines where id = p_id for update;
  if f.status <> 'due' then
    raise exception 'the fine was % meanwhile', case f.status::text when 'paid' then 'paid at the counter' else f.status::text end using errcode = '55000';
  end if;
  v_no := lib.next_number(f.institution_id, 'receipt');
  update lib.fines set status = 'paid', receipt_no = v_no, paid_mode = 'online', paid_reference = p_reference,
         settled_at = now(), settled_by = null, updated_by = null
   where id = f.id;
  perform lib.tell(lib.borrower_user(f.borrower_kind, f.enrolment_id, f.user_id), f.group_id, f.institution_id, 'library.fine_paid',
                   'Library fine paid: receipt ' || v_no, 'Received ₹' || to_char(f.amount, 'FM999999990.00') || ' online', f.borrower_kind, f.id);
  return v_no;
end $$;
revoke execute on function lib.record_online_fine(uuid, text) from public;

-- The student starts a payment for one of their own fines, in full. An open link is reused.
create or replace function portal.library_start_online_payment(p_enrolment uuid, p_fine uuid, p_gateway text, p_minutes int) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  f lib.fines;
  v_on boolean;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into f from lib.fines where id = p_fine and enrolment_id = p_enrolment for update;
  if f.id is null then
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
  insert into fin.online_payments (group_id, institution_id, enrolment_id, fine_id, amount, gateway, expires_at, created_by, updated_by)
  values (f.group_id, f.institution_id, p_enrolment, f.id, f.amount, p_gateway, now() + make_interval(mins => p_minutes), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function portal.library_start_online_payment(uuid, uuid, text, int) from public;
grant execute on function portal.library_start_online_payment(uuid, uuid, text, int) to ucmaqs_app;

-- One payment the signed-in person started: a fee, a gift or a library fine.
drop function portal.my_online_payment(uuid);
create function portal.my_online_payment(p_id uuid)
returns table (id uuid, enrolment_id uuid, amount numeric, status fin.online_status, invoice_number text, gateway_ref text, receipt_id uuid, receipt_no text,
               note text, expires_at timestamptz, pay_url text, contribution_id uuid, alumni_id uuid, purpose text, fine_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select o.id, o.enrolment_id, o.amount, o.status, i.number, o.gateway_ref, o.payment_id, coalesce(p.receipt_no, c.receipt_no, f.receipt_no), o.note, o.expires_at,
         o.pay_url, o.contribution_id, c.alumni_id, coalesce(c.purpose, case when f.id is not null then 'Library fine' || coalesce(': ' || t.title, '') end), o.fine_id
    from fin.online_payments o left join fin.invoices i on i.id = o.invoice_id left join fin.payments p on p.id = o.payment_id
    left join alu.contributions c on c.id = o.contribution_id
    left join lib.fines f on f.id = o.fine_id left join lib.loans l on l.id = f.loan_id left join lib.titles t on t.id = l.title_id
   where o.id = p_id and o.created_by = app.current_user_id()
$$;
revoke execute on function portal.my_online_payment(uuid) from public;
grant execute on function portal.my_online_payment(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Settling, now for library fines as well as fees and gifts.

create or replace function fin.settle_online_payment(p_gateway text, p_ref text, p_gateway_payment_id text, p_amount numeric, p_source text, p_kind text, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  o fin.online_payments;
  v_payment uuid;
  v_today date;
  v_outcome text;
begin
  select * into o from fin.online_payments where gateway = p_gateway and gateway_ref = p_ref for update;
  if o.id is null then
    insert into fin.gateway_events (gateway, source, kind, signature_ok, gateway_ref, outcome, payload)
    values (p_gateway, p_source, p_kind, true, p_ref, 'no payment started here has this reference', p_payload);
    return jsonb_build_object('outcome', 'unknown');
  end if;
  if o.status in ('paid', 'review') then
    insert into fin.gateway_events (gateway, source, kind, signature_ok, gateway_ref, online_payment_id, outcome, payload)
    values (p_gateway, p_source, p_kind, true, p_ref, o.id, 'already settled', p_payload);
    return jsonb_build_object('outcome', o.status::text, 'id', o.id);
  end if;
  select (now() at time zone timezone)::date into v_today from org.institutions where id = o.institution_id;
  if p_amount <> o.amount then
    v_outcome := 'the gateway reported ₹' || to_char(p_amount, 'FM99,99,99,990.00') || ' but ₹' || to_char(o.amount, 'FM99,99,99,990.00') || ' was asked for';
    update fin.online_payments set status = 'review', gateway_payment_id = p_gateway_payment_id, note = v_outcome, paid_at = now() where id = o.id;
  elsif o.contribution_id is not null then
    begin
      v_outcome := 'receipt ' || alu.record_received(o.contribution_id, v_today, 'online', p_gateway_payment_id) || ' issued';
      update fin.online_payments set status = 'paid', gateway_payment_id = p_gateway_payment_id, paid_at = now(), note = null where id = o.id;
    exception when sqlstate '55000' then
      v_outcome := 'paid online, but ' || sqlerrm || '; refund it or apply it by hand';
      update fin.online_payments set status = 'review', gateway_payment_id = p_gateway_payment_id, note = left(v_outcome, 500), paid_at = now() where id = o.id;
    end;
  elsif o.fine_id is not null then
    begin
      v_outcome := 'library receipt ' || lib.record_online_fine(o.fine_id, p_gateway_payment_id) || ' issued';
      update fin.online_payments set status = 'paid', gateway_payment_id = p_gateway_payment_id, paid_at = now(), note = null where id = o.id;
    exception when sqlstate '55000' then
      v_outcome := 'paid online, but ' || sqlerrm || '; refund it';
      update fin.online_payments set status = 'review', gateway_payment_id = p_gateway_payment_id, note = left(v_outcome, 500), paid_at = now() where id = o.id;
    end;
  else
    begin
      insert into fin.payments (group_id, institution_id, invoice_id, receipt_no, amount, mode, reference, paid_on, received_by, updated_by)
      values (o.group_id, o.institution_id, o.invoice_id, fin.issue_number(o.institution_id, 'receipt'), o.amount, 'online', p_gateway_payment_id, v_today, null, null)
      returning id into v_payment;
      update fin.online_payments set status = 'paid', gateway_payment_id = p_gateway_payment_id, payment_id = v_payment, paid_at = now(), note = null where id = o.id;
      v_outcome := 'receipt issued';
    exception when sqlstate '55000' then
      v_outcome := 'paid online, but ' || sqlerrm || '; refund it or apply it by hand';
      update fin.online_payments set status = 'review', gateway_payment_id = p_gateway_payment_id, note = left(v_outcome, 500), paid_at = now() where id = o.id;
    end;
  end if;
  insert into fin.gateway_events (gateway, source, kind, signature_ok, gateway_ref, online_payment_id, outcome, payload)
  values (p_gateway, p_source, p_kind, true, p_ref, o.id, left(v_outcome, 300), p_payload);
  select * into o from fin.online_payments where id = o.id;
  return jsonb_build_object('outcome', o.status::text, 'id', o.id, 'paymentId', o.payment_id);
end $$;
revoke execute on function fin.settle_online_payment(text, text, text, numeric, text, text, jsonb) from public;
grant execute on function fin.settle_online_payment(text, text, text, numeric, text, text, jsonb) to ucmaqs_app;
