-- ALU-01 with FIN: alumni pay a pledged gift of money online, through the same gateway and the same
-- college switch as online fees. An online payment is now for an invoice or for a contribution.
-- When the gateway confirms it, the contribution is received exactly once with the alumni receipt
-- number; a gift that changed meanwhile (received at the office, or withdrawn) is kept for the
-- office to refund or apply, never applied blindly.

alter table fin.online_payments alter column invoice_id drop not null;
alter table fin.online_payments alter column enrolment_id drop not null;
alter table fin.online_payments add column contribution_id uuid references alu.contributions (id);
alter table fin.online_payments add constraint online_payments_for_one check (
  (invoice_id is not null and enrolment_id is not null and contribution_id is null)
  or (invoice_id is null and enrolment_id is null and contribution_id is not null));
alter table fin.online_payments drop constraint online_payments_check;
-- A paid fee has its fee receipt; a paid gift is received on the contribution itself.
alter table fin.online_payments add constraint online_payments_paid check (
  case when contribution_id is null then (status = 'paid') = (payment_id is not null) else payment_id is null end);
create index online_payments_contribution_idx on fin.online_payments (contribution_id) where contribution_id is not null;

-- Receiving a contribution: the receipt number and the notice. Callers check who may do it.
create or replace function alu.record_received(p_id uuid, p_on date, p_mode text, p_ref text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c alu.contributions;
  v_code text;
  v_n int;
  v_no text;
  v_year int := extract(year from p_on)::int;
begin
  select * into c from alu.contributions where id = p_id for update;
  if c.status <> 'pledged' then
    raise exception 'this contribution is already %', c.status using errcode = '55000';
  end if;
  insert into alu.receipt_series (institution_id, year) values (c.institution_id, v_year) on conflict do nothing;
  update alu.receipt_series set next_value = next_value + 1 where institution_id = c.institution_id and year = v_year
  returning next_value - 1 into v_n;
  select upper(code::text) into v_code from org.institutions where id = c.institution_id;
  v_no := v_code || '-ALU-' || v_year || '-' || lpad(v_n::text, 5, '0');
  -- The column grant leaves these out, so only this function can set them.
  update alu.contributions set status = 'received', received_on = p_on, payment_mode = nullif(btrim(p_mode), ''),
         payment_ref = nullif(btrim(p_ref), ''), receipt_no = v_no, updated_by = app.current_user_id()
   where id = c.id;
  perform alu.tell(array[alu.user_of(c.alumni_id)], c.group_id, c.institution_id, 'alumni.receipt', 'Thank you for your contribution',
                   'Receipt ' || v_no || ' for ' || c.purpose
                     || coalesce(' (Rs ' || to_char(c.amount, 'FM99,99,99,99,990.00') || ')', '') || '.', c.id);
  return v_no;
end $$;
revoke execute on function alu.record_received(uuid, date, text, text) from public;

create or replace function alu.receive_contribution(p_id uuid, p_version int, p_on date, p_mode text, p_ref text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c alu.contributions;
begin
  select * into c from alu.contributions where id = p_id for update;
  if c.id is null or not app.can_see(c.group_id, c.institution_id) then
    raise exception 'contribution not found' using errcode = 'P0002';
  end if;
  if c.version <> p_version then
    return null;
  end if;
  if c.status <> 'pledged' then
    raise exception 'this contribution is already %', c.status using errcode = '55000';
  end if;
  if p_on > (now() at time zone (select coalesce(timezone, 'Asia/Kolkata') from org.institutions where id = c.institution_id))::date then
    raise exception 'a contribution cannot be received on a future date' using errcode = '55000';
  end if;
  return alu.record_received(p_id, p_on, p_mode, p_ref);
end $$;
revoke execute on function alu.receive_contribution(uuid, int, date, text, text) from public;
grant execute on function alu.receive_contribution(uuid, int, date, text, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- The alumnus starts a payment for their own pledged gift of money. An open link is reused.

create or replace function portal.alumni_start_online_payment(p_alumni uuid, p_contribution uuid, p_gateway text, p_minutes int) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c alu.contributions;
  v_on boolean;
  v_id uuid;
begin
  perform alu.assert_mine(p_alumni);
  select * into c from alu.contributions where id = p_contribution and alumni_id = p_alumni for update;
  if c.id is null then
    raise exception 'contribution not found' using errcode = 'P0002';
  end if;
  select online_payments into v_on from fin.settings where institution_id = c.institution_id;
  if not coalesce(v_on, false) then
    raise exception 'your college does not take payments online yet' using errcode = '55000';
  end if;
  if c.kind <> 'monetary' then
    raise exception 'only a gift of money can be paid online' using errcode = '55000';
  end if;
  if c.status <> 'pledged' then
    raise exception 'this contribution is already %', c.status using errcode = '55000';
  end if;
  select o.id into v_id from fin.online_payments o
   where o.contribution_id = c.id and o.status = 'created' and o.pay_url is not null and o.expires_at > now() + interval '5 minutes'
     and o.created_by = app.current_user_id()
   order by o.created_at desc limit 1;
  if v_id is not null then
    return v_id;
  end if;
  insert into fin.online_payments (group_id, institution_id, contribution_id, amount, gateway, expires_at, created_by, updated_by)
  values (c.group_id, c.institution_id, c.id, c.amount, p_gateway, now() + make_interval(mins => p_minutes), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function portal.alumni_start_online_payment(uuid, uuid, text, int) from public;
grant execute on function portal.alumni_start_online_payment(uuid, uuid, text, int) to ucmaqs_app;

-- Whether the alumnus's college takes payments online, and their online payments.
create or replace function portal.alumni_online_payments(p_alumni uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform alu.assert_mine(p_alumni);
  return jsonb_build_object(
    'on', coalesce((select f.online_payments from fin.settings f join alu.alumni a on a.institution_id = f.institution_id where a.id = p_alumni), false),
    'data', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'contributionId', o.contribution_id, 'amount', o.amount, 'status', o.status, 'note', o.note,
                                          'createdAt', o.created_at, 'paidAt', o.paid_at) order by o.created_at desc)
        from fin.online_payments o join alu.contributions c on c.id = o.contribution_id
       where c.alumni_id = p_alumni), '[]'::jsonb));
end $$;
revoke execute on function portal.alumni_online_payments(uuid) from public;
grant execute on function portal.alumni_online_payments(uuid) to ucmaqs_app;

-- One payment the signed-in person started: a fee or a gift.
drop function portal.my_online_payment(uuid);
create function portal.my_online_payment(p_id uuid)
returns table (id uuid, enrolment_id uuid, amount numeric, status fin.online_status, invoice_number text, gateway_ref text, receipt_id uuid, receipt_no text,
               note text, expires_at timestamptz, pay_url text, contribution_id uuid, alumni_id uuid, purpose text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select o.id, o.enrolment_id, o.amount, o.status, i.number, o.gateway_ref, o.payment_id, coalesce(p.receipt_no, c.receipt_no), o.note, o.expires_at,
         o.pay_url, o.contribution_id, c.alumni_id, c.purpose
    from fin.online_payments o left join fin.invoices i on i.id = o.invoice_id left join fin.payments p on p.id = o.payment_id
    left join alu.contributions c on c.id = o.contribution_id
   where o.id = p_id and o.created_by = app.current_user_id()
$$;
revoke execute on function portal.my_online_payment(uuid) from public;
grant execute on function portal.my_online_payment(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Settling, now for gifts as well as fees.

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
