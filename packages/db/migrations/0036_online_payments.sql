-- FIN: online fee payments through a payment gateway's hosted page (SRS: card data never touches
-- UCMAQS; the gateway is chosen by the group and kept behind an adapter).
--
-- A student starts a payment for an invoice from the portal. The server asks the gateway for a
-- payment link, and the student pays on the gateway's own page. When the gateway confirms the
-- payment (the signed redirect back, the signed webhook, or the office checking with the gateway),
-- it is settled exactly once: a receipt is issued as an ordinary online payment. A payment that no
-- longer fits the invoice (paid at the counter meanwhile, or the invoice cancelled) is kept for
-- the office to refund or apply, never applied blindly. Every message from the gateway is logged.

alter table fin.settings add column online_payments boolean not null default false;

create type fin.online_status as enum ('created', 'paid', 'review', 'failed', 'expired', 'cancelled');

create table fin.online_payments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  enrolment_id uuid not null references stu.enrolments (id),
  amount numeric(12, 2) not null check (amount >= 1),
  gateway text not null check (gateway ~ '^[a-z]{2,20}$'),
  -- The gateway's own id for the link or order, once created.
  gateway_ref text unique check (gateway_ref is null or length(gateway_ref) between 3 and 100),
  pay_url text check (pay_url is null or pay_url ~ '^https?://'),
  status fin.online_status not null default 'created',
  -- The gateway's id for the payment itself, once paid.
  gateway_payment_id text check (gateway_payment_id is null or length(gateway_payment_id) between 3 and 100),
  payment_id uuid unique references fin.payments (id),
  note text check (note is null or length(note) <= 500),
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_by uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check ((status = 'paid') = (payment_id is not null)),
  check (status not in ('paid', 'review') or gateway_payment_id is not null)
);
create index online_payments_invoice_idx on fin.online_payments (invoice_id);
create index online_payments_inst_idx on fin.online_payments (institution_id, created_at desc);

create table fin.gateway_events (
  id uuid primary key default app.uuid_v7(),
  gateway text not null,
  -- 'callback', 'webhook' or 'check'.
  source text not null check (source in ('callback', 'webhook', 'check')),
  kind text not null check (length(kind) between 1 and 100),
  signature_ok boolean not null,
  gateway_ref text,
  online_payment_id uuid references fin.online_payments (id),
  outcome text not null check (length(outcome) between 1 and 300),
  payload jsonb not null,
  received_at timestamptz not null default now()
);
create index gateway_events_payment_idx on fin.gateway_events (online_payment_id, received_at);

-- ---------------------------------------------------------------------------
-- Receipt numbers without a session scope, for settlement by the gateway (no signed-in user).

create or replace function fin.issue_number(p_inst uuid, p_kind text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_year int;
  v_n int;
  v_code text;
begin
  select upper(code::text), extract(year from now() at time zone timezone)::int into v_code, v_year from org.institutions where id = p_inst;
  insert into fin.counters (institution_id, kind, year, last) values (p_inst, p_kind, v_year, 1)
  on conflict (institution_id, kind, year) do update set last = fin.counters.last + 1
  returning last into v_n;
  return v_code || '/' || case p_kind when 'invoice' then 'INV' when 'receipt' then 'RCT' else 'RFD' end || '/' || v_year || '/' || lpad(v_n::text, 5, '0');
end $$;
revoke execute on function fin.issue_number(uuid, text) from public;

-- ---------------------------------------------------------------------------
-- Starting a payment (the student, from the portal)

create or replace function portal.start_online_payment(p_enrolment uuid, p_invoice uuid, p_amount numeric, p_gateway text, p_minutes int)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  inv fin.invoices;
  v_on boolean;
  v_balance numeric;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into inv from fin.invoices where id = p_invoice and enrolment_id = p_enrolment for update;
  if inv.id is null then
    raise exception 'invoice not found' using errcode = 'P0002';
  end if;
  select online_payments into v_on from fin.settings where institution_id = inv.institution_id;
  if not coalesce(v_on, false) then
    raise exception 'your college does not take fees online yet' using errcode = '55000';
  end if;
  if inv.status = 'cancelled' then
    raise exception 'this invoice is cancelled' using errcode = '55000';
  end if;
  v_balance := inv.total - inv.concession - inv.paid + inv.refunded;
  if v_balance <= 0 then
    raise exception 'nothing is due on this invoice' using errcode = '55000';
  end if;
  if p_amount is null then
    p_amount := v_balance;
  end if;
  if p_amount < 1 or p_amount > v_balance or p_amount <> round(p_amount, 2) then
    raise exception 'pay between ₹1 and the balance due (₹%)', to_char(v_balance, 'FM99,99,99,990.00') using errcode = '22023';
  end if;
  insert into fin.online_payments (group_id, institution_id, invoice_id, enrolment_id, amount, gateway, expires_at, created_by, updated_by)
  values (inv.group_id, inv.institution_id, inv.id, p_enrolment, p_amount, p_gateway, now() + make_interval(mins => p_minutes), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function portal.start_online_payment(uuid, uuid, numeric, text, int) from public;
grant execute on function portal.start_online_payment(uuid, uuid, numeric, text, int) to ucmaqs_app;

-- The gateway's link for a payment the student has just started, or its failure.
create or replace function portal.attach_payment_link(p_id uuid, p_ref text, p_url text, p_error text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_error is not null then
    update fin.online_payments set status = 'failed', note = left(p_error, 500), updated_by = app.current_user_id()
     where id = p_id and created_by = app.current_user_id() and status = 'created' and gateway_ref is null;
  else
    update fin.online_payments set gateway_ref = p_ref, pay_url = p_url, updated_by = app.current_user_id()
     where id = p_id and created_by = app.current_user_id() and status = 'created' and gateway_ref is null;
  end if;
  if not found then
    raise exception 'payment not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function portal.attach_payment_link(uuid, text, text, text) from public;
grant execute on function portal.attach_payment_link(uuid, text, text, text) to ucmaqs_app;

-- The student's own online payments for an enrolment.
create or replace function portal.my_online_payments(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', o.id, 'invoiceId', o.invoice_id, 'invoiceNumber', i.number, 'amount', o.amount, 'status', o.status,
                                        'payUrl', case when o.status = 'created' and o.expires_at > now() then o.pay_url end,
                                        'receiptId', o.payment_id, 'receiptNo', p.receipt_no, 'note', o.note, 'createdAt', o.created_at, 'paidAt', o.paid_at)
                     order by o.created_at desc)
      from fin.online_payments o join fin.invoices i on i.id = o.invoice_id left join fin.payments p on p.id = o.payment_id
     where o.enrolment_id = p_enrolment), '[]'::jsonb);
end $$;
revoke execute on function portal.my_online_payments(uuid) from public;

-- Whether the student's college takes fees online.
create or replace function portal.online_payments_on(p_enrolment uuid) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((select f.online_payments from fin.settings f join stu.enrolments e on e.institution_id = f.institution_id where e.id = p_enrolment), false);
end $$;
revoke execute on function portal.online_payments_on(uuid) from public;
grant execute on function portal.online_payments_on(uuid) to ucmaqs_app;
grant execute on function portal.my_online_payments(uuid) to ucmaqs_app;

-- One payment the signed-in student started, to show its outcome after the gateway's page.
create or replace function portal.my_online_payment(p_id uuid)
returns table (id uuid, enrolment_id uuid, amount numeric, status fin.online_status, invoice_number text, gateway_ref text, receipt_id uuid, receipt_no text, note text, expires_at timestamptz)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select o.id, o.enrolment_id, o.amount, o.status, i.number, o.gateway_ref, o.payment_id, p.receipt_no, o.note, o.expires_at
    from fin.online_payments o join fin.invoices i on i.id = o.invoice_id left join fin.payments p on p.id = o.payment_id
   where o.id = p_id and o.created_by = app.current_user_id()
$$;
revoke execute on function portal.my_online_payment(uuid) from public;
grant execute on function portal.my_online_payment(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Settling (the gateway confirmed a payment; called after the API has checked its signature)

create or replace function fin.settle_online_payment(p_gateway text, p_ref text, p_gateway_payment_id text, p_amount numeric, p_source text, p_kind text, p_payload jsonb)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  o fin.online_payments;
  inv fin.invoices;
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
  if p_amount <> o.amount then
    v_outcome := 'the gateway reported ₹' || to_char(p_amount, 'FM99,99,99,990.00') || ' but ₹' || to_char(o.amount, 'FM99,99,99,990.00') || ' was asked for';
    update fin.online_payments set status = 'review', gateway_payment_id = p_gateway_payment_id, note = v_outcome, paid_at = now() where id = o.id;
  else
    select * into inv from fin.invoices where id = o.invoice_id;
    select (now() at time zone timezone)::date into v_today from org.institutions where id = o.institution_id;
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

-- A link the gateway says expired or was cancelled, or a message that failed its signature check.
create or replace function fin.note_gateway_event(p_gateway text, p_ref text, p_status text, p_signature_ok boolean, p_source text, p_kind text, p_payload jsonb)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_id uuid;
begin
  select id into v_id from fin.online_payments where gateway = p_gateway and gateway_ref = p_ref;
  if p_signature_ok and v_id is not null and p_status in ('expired', 'cancelled') then
    update fin.online_payments set status = p_status::fin.online_status where id = v_id and status = 'created';
  end if;
  insert into fin.gateway_events (gateway, source, kind, signature_ok, gateway_ref, online_payment_id, outcome, payload)
  values (p_gateway, p_source, p_kind, p_signature_ok, p_ref, v_id,
          case when not p_signature_ok then 'signature did not match; ignored' when p_status in ('expired', 'cancelled') then 'link ' || p_status else 'noted' end,
          p_payload);
end $$;
revoke execute on function fin.note_gateway_event(text, text, text, boolean, text, text, jsonb) from public;
grant execute on function fin.note_gateway_event(text, text, text, boolean, text, text, jsonb) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

create trigger touch before update on fin.online_payments for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.online_payments for each row execute function ops.audit_row();
alter table fin.online_payments enable row level security;
create policy see on fin.online_payments for select using (app.can_see(group_id, institution_id));
grant select on fin.online_payments to ucmaqs_app;

alter table fin.gateway_events enable row level security;
create policy see on fin.gateway_events for select
  using (exists (select 1 from fin.online_payments o where o.id = online_payment_id and app.can_see(o.group_id, o.institution_id)));
grant select on fin.gateway_events to ucmaqs_app;
