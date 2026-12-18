-- Module 13: fees and finance, first part (SRS FIN-01, FIN-02; portal section 12.2 "Fees").
--
-- Each institution defines its fee heads and, per batch and academic year, a fee structure:
-- an amount for each head, optionally different for a reservation category. A published
-- structure is frozen and raises one invoice per student of the batch, priced for that
-- student's category. Payments recorded at the accounts office get numbered receipts.
--
-- Fee relief is configured as schemes: scholarships, freeships (a fee head waived in full,
-- such as tuition under a government freeship), discounts and concessions, each a fixed amount,
-- a percentage of chosen heads or those heads in full, and funded by the government, the
-- institution or another body. Applying a scheme to an invoice, and any refund, needs a
-- second person to approve it.
--
-- Invoice totals are kept by the database from the rows under them, and checks stop a
-- payment beyond the balance, a concession beyond the bill, or a refund of money still owed.
-- Finance has its own permission set: no academic role holds any of it. A fee default never
-- blocks anything else in the system.

create schema fin;
grant usage on schema fin to ucmaqs_app;

create type fin.structure_status as enum ('draft', 'published', 'archived');
create type fin.invoice_status as enum ('issued', 'cancelled');
create type fin.payment_mode as enum ('cash', 'cheque', 'demand_draft', 'upi', 'bank_transfer', 'card', 'online');
create type fin.payment_status as enum ('recorded', 'cancelled');
create type fin.decision as enum ('pending', 'approved', 'rejected');

-- Running numbers per institution and year, for invoices and receipts.
create table fin.counters (
  institution_id uuid not null references org.institutions (id),
  kind text not null check (kind in ('invoice', 'receipt', 'refund')),
  year int not null,
  last int not null default 0,
  primary key (institution_id, kind, year)
);

create or replace function fin.next_number(p_inst uuid, p_kind text) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_year int;
  v_n int;
  v_code text;
begin
  select upper(code::text), extract(year from now() at time zone timezone)::int into v_code, v_year from org.institutions where id = p_inst;
  if v_code is null or not app.can_see((select group_id from org.institutions where id = p_inst), p_inst) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  insert into fin.counters (institution_id, kind, year, last) values (p_inst, p_kind, v_year, 1)
  on conflict (institution_id, kind, year) do update set last = fin.counters.last + 1
  returning last into v_n;
  return v_code || '/' || case p_kind when 'invoice' then 'INV' when 'receipt' then 'RCT' else 'RFD' end || '/' || v_year || '/' || lpad(v_n::text, 5, '0');
end $$;
revoke execute on function fin.next_number(uuid, text) from public;
grant execute on function fin.next_number(uuid, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Fee heads and structures

create table fin.fee_heads (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9_-]{1,20}$'),
  name text not null check (length(name) between 2 and 120),
  description text not null default '' check (length(description) <= 1000),
  refundable boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table fin.fee_structures (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9_-]{1,30}$'),
  name text not null check (length(name) between 2 and 200),
  batch_id uuid not null references acad.batches (id),
  academic_year_id uuid not null,
  due_date date not null,
  status fin.structure_status not null default 'draft',
  published_at timestamptz,
  published_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);

create table fin.fee_structure_lines (
  id uuid primary key default app.uuid_v7(),
  structure_id uuid not null references fin.fee_structures (id) on delete cascade,
  institution_id uuid not null,
  head_id uuid not null,
  -- Null: the amount for every student; a category: the amount for students of that category instead.
  category_id uuid references stu.reservation_categories (id),
  amount numeric(12, 2) not null check (amount >= 0 and amount <= 100000000),
  unique nulls not distinct (structure_id, head_id, category_id),
  foreign key (head_id, institution_id) references fin.fee_heads (id, institution_id)
);

create or replace function fin.check_structure() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not exists (select 1 from acad.batches b where b.id = new.batch_id and b.institution_id = new.institution_id) then
    raise exception 'batch not found in this institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'archived' then
      raise exception 'an archived fee structure cannot change' using errcode = '55000';
    end if;
    if old.status = 'published' and (new.code, new.name, new.batch_id, new.academic_year_id, new.due_date, new.institution_id)
                                     is distinct from (old.code, old.name, old.batch_id, old.academic_year_id, old.due_date, old.institution_id) then
      raise exception 'a published fee structure is frozen; archive it and publish a new one' using errcode = '55000';
    end if;
    if old.status = 'published' and new.status = 'draft' then
      raise exception 'a published fee structure cannot go back to draft' using errcode = '55000';
    end if;
    if old.status = 'draft' and new.status = 'published' then
      if not exists (select 1 from fin.fee_structure_lines where structure_id = new.id and category_id is null) then
        raise exception 'add at least one fee head for every student before publishing' using errcode = '55000';
      end if;
      new.published_at := now();
      new.published_by := app.current_user_id();
    end if;
  elsif new.status <> 'draft' then
    raise exception 'a fee structure starts as a draft' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_structure before insert or update on fin.fee_structures for each row execute function fin.check_structure();

create or replace function fin.check_line() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s fin.fee_structures;
begin
  select * into s from fin.fee_structures where id = coalesce(new.structure_id, old.structure_id);
  if s.status <> 'draft' then
    raise exception 'a published fee structure is frozen; archive it and publish a new one' using errcode = '55000';
  end if;
  if tg_op <> 'DELETE' then
    if new.institution_id <> s.institution_id then
      raise exception 'fee head not found in this institution' using errcode = '55000';
    end if;
    if new.category_id is not null and not exists (select 1 from stu.reservation_categories c where c.id = new.category_id and c.group_id = s.group_id) then
      raise exception 'category not found' using errcode = '55000';
    end if;
    return new;
  end if;
  return old;
end $$;
create trigger check_line before insert or update or delete on fin.fee_structure_lines for each row execute function fin.check_line();

-- ---------------------------------------------------------------------------
-- Invoices, payments, concessions and refunds

create table fin.invoices (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  number text not null,
  enrolment_id uuid not null references stu.enrolments (id),
  structure_id uuid not null references fin.fee_structures (id),
  issued_on date not null default current_date,
  due_date date not null,
  status fin.invoice_status not null default 'issued',
  -- Kept by the database from the rows below.
  total numeric(12, 2) not null default 0,
  concession numeric(12, 2) not null default 0,
  paid numeric(12, 2) not null default 0,
  refunded numeric(12, 2) not null default 0,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  cancelled_at timestamptz,
  cancelled_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, number),
  check (concession <= total),
  check (refunded <= paid),
  -- Only money beyond what is owed goes back: a credit from a scheme approved after payment, or
  -- everything paid on a cancelled invoice, which owes nothing.
  check (refunded <= greatest(0, paid - case when status = 'cancelled' then 0 else total - concession end)),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index invoices_once on fin.invoices (enrolment_id, structure_id) where status = 'issued';
create index invoices_inst_idx on fin.invoices (institution_id, due_date);
create index invoices_enrolment_idx on fin.invoices (enrolment_id);

create table fin.invoice_lines (
  id uuid primary key default app.uuid_v7(),
  invoice_id uuid not null references fin.invoices (id),
  head_id uuid not null references fin.fee_heads (id),
  head_name text not null,
  refundable boolean not null,
  amount numeric(12, 2) not null check (amount >= 0),
  unique (invoice_id, head_id)
);

create table fin.payments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  receipt_no text not null,
  amount numeric(12, 2) not null check (amount > 0),
  mode fin.payment_mode not null,
  -- Cheque or DD number, UPI or bank reference; required for everything but cash.
  reference text check (reference is null or length(reference) between 2 and 100),
  paid_on date not null,
  received_by uuid references iam.users (id),
  status fin.payment_status not null default 'recorded',
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  cancelled_at timestamptz,
  cancelled_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, receipt_no),
  check (mode = 'cash' or reference is not null),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index payments_invoice_idx on fin.payments (invoice_id);
create index payments_inst_idx on fin.payments (institution_id, paid_on);

create table fin.schemes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9_-]{1,20}$'),
  name text not null check (length(name) between 2 and 200),
  kind text not null check (kind in ('scholarship', 'freeship', 'discount', 'concession')),
  funded_by text not null check (funded_by in ('government', 'institution', 'other')),
  -- fixed: a set amount; percent: a share of the chosen heads; full: the chosen heads waived entirely.
  basis text not null check (basis in ('fixed', 'percent', 'full')),
  value numeric(12, 2),
  -- The heads it applies to; empty means every head on the invoice.
  head_ids uuid[] not null default '{}',
  description text not null default '' check (length(description) <= 1000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  check (case basis when 'fixed' then value > 0 and value <= 100000000 when 'percent' then value > 0 and value <= 100 else value is null end),
  check (basis <> 'fixed' or head_ids = '{}'),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function fin.check_scheme() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from unnest(new.head_ids) h where not exists (select 1 from fin.fee_heads f where f.id = h and f.institution_id = new.institution_id)) then
    raise exception 'fee head not found in this institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a scheme cannot move to another institution' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_scheme before insert or update on fin.schemes for each row execute function fin.check_scheme();

-- A scheme applied to one invoice. The kind, funding and name are copied, so later edits to the scheme do not rewrite history.
create table fin.concessions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  scheme_id uuid not null references fin.schemes (id),
  kind text not null check (kind in ('scholarship', 'freeship', 'discount', 'concession')),
  funded_by text not null check (funded_by in ('government', 'institution', 'other')),
  scheme_name text not null,
  amount numeric(12, 2) not null check (amount > 0),
  -- A sanction or order number, such as the government scholarship application ID.
  reference text check (reference is null or length(reference) between 2 and 100),
  reason text not null check (length(reason) between 5 and 1000),
  status fin.decision not null default 'pending',
  requested_by uuid not null references iam.users (id),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (decided_by is distinct from requested_by)
);
create unique index concessions_once on fin.concessions (invoice_id, scheme_id) where status <> 'rejected';
create index concessions_invoice_idx on fin.concessions (invoice_id);

create table fin.refunds (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  refund_no text,
  amount numeric(12, 2) not null check (amount > 0),
  reason text not null check (length(reason) between 5 and 1000),
  mode fin.payment_mode,
  reference text check (reference is null or length(reference) between 2 and 100),
  status fin.decision not null default 'pending',
  requested_by uuid not null references iam.users (id),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (decided_by is distinct from requested_by),
  check (status <> 'approved' or (mode is not null and refund_no is not null and (mode = 'cash' or reference is not null)))
);
create index refunds_invoice_idx on fin.refunds (invoice_id);

-- Recomputes an invoice's running totals; the table checks then refuse anything that does not add up.
create or replace function fin.refresh_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update fin.invoices i set
    total = coalesce((select sum(amount) from fin.invoice_lines where invoice_id = i.id), 0),
    concession = coalesce((select sum(amount) from fin.concessions where invoice_id = i.id and status = 'approved'), 0),
    paid = coalesce((select sum(amount) from fin.payments where invoice_id = i.id and status = 'recorded'), 0),
    refunded = coalesce((select sum(amount) from fin.refunds where invoice_id = i.id and status = 'approved'), 0)
   where i.id = p_invoice;
exception when check_violation then
  raise exception 'this would leave the invoice inconsistent: a scheme above the bill, or a refund of money that is still owed'
    using errcode = '55000';
end $$;
revoke execute on function fin.refresh_invoice(uuid) from public;

-- What a scheme is worth on an invoice, before any cap.
create or replace function fin.scheme_amount(p_scheme uuid, p_invoice uuid) returns numeric
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case sc.basis
           when 'fixed' then least(sc.value, i.total)
           when 'percent' then round(coalesce((select sum(l.amount) from fin.invoice_lines l
                                                where l.invoice_id = i.id and (sc.head_ids = '{}' or l.head_id = any (sc.head_ids))), 0) * sc.value / 100, 2)
           else coalesce((select sum(l.amount) from fin.invoice_lines l where l.invoice_id = i.id and (sc.head_ids = '{}' or l.head_id = any (sc.head_ids))), 0)
         end
    from fin.schemes sc join fin.invoices i on i.id = p_invoice and i.institution_id = sc.institution_id
   where sc.id = p_scheme and app.can_see(i.group_id, i.institution_id)
$$;
revoke execute on function fin.scheme_amount(uuid, uuid) from public;
grant execute on function fin.scheme_amount(uuid, uuid) to ucmaqs_app;

create or replace function fin.after_money_row() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform fin.refresh_invoice(coalesce(new.invoice_id, old.invoice_id));
  return null;
end $$;
create trigger refresh after insert or update or delete on fin.invoice_lines for each row execute function fin.after_money_row();
create trigger refresh after insert or update on fin.payments for each row execute function fin.after_money_row();
create trigger refresh after insert or update on fin.concessions for each row execute function fin.after_money_row();
create trigger refresh after insert or update on fin.refunds for each row execute function fin.after_money_row();

-- Money rows only move forward: a recorded payment may be cancelled (with a reason), a pending
-- request decided once by someone other than the requester; nothing else changes and nothing is deleted.
create or replace function fin.check_money_row() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  inv fin.invoices;
begin
  select * into inv from fin.invoices where id = new.invoice_id for update;
  if inv.id is null or inv.institution_id <> new.institution_id or inv.group_id <> new.group_id then
    raise exception 'invoice not found' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if inv.status = 'cancelled' and tg_table_name <> 'refunds' then
      raise exception 'this invoice is cancelled' using errcode = '55000';
    end if;
    if tg_table_name = 'concessions' then
      select sc.kind, sc.funded_by, sc.name into new.kind, new.funded_by, new.scheme_name
        from fin.schemes sc where sc.id = new.scheme_id and sc.institution_id = new.institution_id and sc.active;
      if not found then
        raise exception 'scheme not found or not active' using errcode = '55000';
      end if;
    end if;
    if tg_table_name in ('concessions', 'refunds') and new.status::text <> 'pending' then
      raise exception 'a request starts as pending' using errcode = '55000';
    end if;
    if tg_table_name = 'payments' then
      if new.status::text <> 'recorded' then
        raise exception 'a payment starts as recorded' using errcode = '55000';
      end if;
      if new.amount > inv.total - inv.concession - inv.paid + inv.refunded then
        raise exception 'the payment is more than the balance due (₹%)', to_char(greatest(0, inv.total - inv.concession - inv.paid + inv.refunded), 'FM99,99,99,990.00')
          using errcode = '55000';
      end if;
    end if;
    return new;
  end if;
  if tg_table_name = 'payments' then
    if old.status::text = 'cancelled' or new.status::text <> 'cancelled'
       or (new.invoice_id, new.amount, new.mode, new.reference, new.paid_on, new.receipt_no) is distinct from
          (old.invoice_id, old.amount, old.mode, old.reference, old.paid_on, old.receipt_no) then
      raise exception 'a payment can only be cancelled, once, with a reason' using errcode = '55000';
    end if;
    new.cancelled_at := now();
    new.cancelled_by := app.current_user_id();
  else
    if old.status::text <> 'pending' or new.status::text = 'pending'
       or (new.invoice_id, new.amount, new.requested_by) is distinct from (old.invoice_id, old.amount, old.requested_by) then
      raise exception 'a request is decided once and then stays as it is' using errcode = '55000';
    end if;
    if app.current_user_id() is not distinct from old.requested_by then
      raise exception 'someone other than the requester must decide it' using errcode = '55000';
    end if;
    if new.status::text = 'approved' and tg_table_name = 'concessions' and inv.status = 'cancelled' then
      raise exception 'this invoice is cancelled' using errcode = '55000';
    end if;
    new.decided_by := app.current_user_id();
    new.decided_at := now();
  end if;
  return new;
end $$;
create trigger check_money before insert or update on fin.payments for each row execute function fin.check_money_row();
create trigger check_money before insert or update on fin.concessions for each row execute function fin.check_money_row();
create trigger check_money before insert or update on fin.refunds for each row execute function fin.check_money_row();

create or replace function fin.check_invoice() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.status = 'cancelled' and (new.status, new.cancel_reason) is distinct from (old.status, old.cancel_reason) then
    raise exception 'a cancelled invoice stays cancelled' using errcode = '55000';
  end if;
  if (new.number, new.enrolment_id, new.structure_id, new.issued_on, new.institution_id) is distinct from
     (old.number, old.enrolment_id, old.structure_id, old.issued_on, old.institution_id) then
    raise exception 'an invoice cannot change; cancel it and issue another' using errcode = '55000';
  end if;
  if new.status = 'cancelled' and old.status = 'issued' then
    new.cancelled_at := now();
    new.cancelled_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_invoice before update on fin.invoices for each row execute function fin.check_invoice();

-- Invoice lines are written once, when the invoice is raised.
create or replace function fin.lines_frozen() returns trigger
language plpgsql as $$
begin
  raise exception 'invoice lines cannot change; cancel the invoice and issue another' using errcode = '55000';
end $$;
create trigger frozen before update or delete on fin.invoice_lines for each row execute function fin.lines_frozen();

-- Raise invoices for a published structure: one per current student of the batch who does not
-- have one, priced per head for the student's category where the structure says so.
create or replace function fin.raise_invoices(p_structure uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s fin.fee_structures;
  e record;
  v_inv uuid;
  n int := 0;
begin
  select * into s from fin.fee_structures where id = p_structure for update;
  if s.id is null or not app.can_see(s.group_id, s.institution_id) then
    raise exception 'fee structure not found' using errcode = 'P0002';
  end if;
  if s.status <> 'published' then
    raise exception 'publish the fee structure before raising invoices' using errcode = '55000';
  end if;
  for e in
    select en.id, en.category_id from stu.enrolments en
     where en.batch_id = s.batch_id and en.status in ('admitted', 'active')
       and not exists (select 1 from fin.invoices i where i.enrolment_id = en.id and i.structure_id = s.id and i.status = 'issued')
     order by en.enrolment_no
  loop
    insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, due_date, created_by, updated_by)
    values (s.group_id, s.institution_id, fin.next_number(s.institution_id, 'invoice'), e.id, s.id, s.due_date,
            app.current_user_id(), app.current_user_id())
    returning id into v_inv;
    insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount)
    select v_inv, h.id, h.name, h.refundable,
           coalesce((select l.amount from fin.fee_structure_lines l where l.structure_id = s.id and l.head_id = h.id and l.category_id = e.category_id),
                    (select l.amount from fin.fee_structure_lines l where l.structure_id = s.id and l.head_id = h.id and l.category_id is null))
      from fin.fee_heads h
     where exists (select 1 from fin.fee_structure_lines l where l.structure_id = s.id and l.head_id = h.id
                     and (l.category_id is null or l.category_id = e.category_id))
       and coalesce((select l.amount from fin.fee_structure_lines l where l.structure_id = s.id and l.head_id = h.id and l.category_id = e.category_id),
                     (select l.amount from fin.fee_structure_lines l where l.structure_id = s.id and l.head_id = h.id and l.category_id is null)) is not null;
    perform ntf.send(array[ntf.enrolment_user(e.id)], s.group_id, s.institution_id, 'fee.invoice', 'Fees due: ' || s.name,
      'Pay ₹' || to_char((select total from fin.invoices where id = v_inv), 'FM99,99,99,990.00') || ' by ' || to_char(s.due_date, 'DD Mon YYYY'),
      '/portal/fees', v_inv);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function fin.raise_invoices(uuid) from public;
grant execute on function fin.raise_invoices(uuid) to ucmaqs_app;

-- The student hears about each receipt.
create or replace function fin.on_payment() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_enrolment uuid;
begin
  select enrolment_id into v_enrolment from fin.invoices where id = new.invoice_id;
  perform ntf.send(array[ntf.enrolment_user(v_enrolment)], new.group_id, new.institution_id, 'fee.receipt',
    'Payment received: ₹' || to_char(new.amount, 'FM99,99,99,990.00'), 'Receipt ' || new.receipt_no,
    '/portal/fees/receipts/' || new.id, new.id);
  return null;
end $$;
create trigger notify after insert on fin.payments for each row execute function fin.on_payment();

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

do $$
declare
  t text;
begin
  foreach t in array array['fin.fee_heads', 'fin.fee_structures', 'fin.schemes', 'fin.invoices', 'fin.payments', 'fin.concessions', 'fin.refunds'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
  end loop;
  foreach t in array array['fin.fee_heads', 'fin.fee_structures', 'fin.schemes', 'fin.invoices', 'fin.payments', 'fin.concessions', 'fin.refunds'] loop
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format('create policy rw on %s for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))', t);
  end loop;
end $$;

-- Lines have no tenant columns of their own; they follow their parent.
alter table fin.fee_structure_lines enable row level security;
create policy rw on fin.fee_structure_lines for all
  using (exists (select 1 from fin.fee_structures s where s.id = structure_id and app.can_see(s.group_id, s.institution_id)))
  with check (exists (select 1 from fin.fee_structures s where s.id = structure_id and app.can_see(s.group_id, s.institution_id)));
alter table fin.invoice_lines enable row level security;
create policy rw on fin.invoice_lines for select
  using (exists (select 1 from fin.invoices i where i.id = invoice_id and app.can_see(i.group_id, i.institution_id)));

grant select, insert, update on fin.fee_heads, fin.fee_structures, fin.schemes to ucmaqs_app;
grant delete on fin.fee_structures to ucmaqs_app;
grant select, insert, update, delete on fin.fee_structure_lines to ucmaqs_app;
grant select, update (status, cancel_reason, due_date, updated_by) on fin.invoices to ucmaqs_app;
grant select on fin.invoice_lines to ucmaqs_app;
grant select, insert on fin.payments, fin.concessions, fin.refunds to ucmaqs_app;
grant update (status, cancel_reason, updated_by) on fin.payments to ucmaqs_app;
grant update (status, decision_note, updated_by) on fin.concessions to ucmaqs_app;
grant update (status, decision_note, mode, reference, refund_no, updated_by) on fin.refunds to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

create or replace function portal.my_fees(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'number', i.number, 'title', s.name, 'academicYear', y.label, 'issuedOn', i.issued_on, 'dueDate', i.due_date,
      'status', i.status, 'total', i.total, 'concession', i.concession, 'paid', i.paid, 'refunded', i.refunded,
      'balance', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
      'lines', (select jsonb_agg(jsonb_build_object('head', l.head_name, 'amount', l.amount) order by l.head_name) from fin.invoice_lines l where l.invoice_id = i.id),
      'concessions', coalesce((select jsonb_agg(jsonb_build_object('kind', c.kind, 'scheme', c.scheme_name, 'fundedBy', c.funded_by, 'amount', c.amount) order by c.decided_at)
                                 from fin.concessions c where c.invoice_id = i.id and c.status = 'approved'), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'receiptNo', p.receipt_no, 'amount', p.amount, 'mode', p.mode,
                                                                'paidOn', p.paid_on, 'status', p.status) order by p.paid_on, p.created_at)
                              from fin.payments p where p.invoice_id = i.id), '[]'::jsonb),
      'refunds', coalesce((select jsonb_agg(jsonb_build_object('refundNo', r.refund_no, 'amount', r.amount, 'decidedAt', r.decided_at) order by r.decided_at)
                             from fin.refunds r where r.invoice_id = i.id and r.status = 'approved'), '[]'::jsonb)
    ) order by i.due_date desc, i.number desc)
      from fin.invoices i join fin.fee_structures s on s.id = i.structure_id join acad.academic_years y on y.id = s.academic_year_id
     where i.enrolment_id = p_enrolment), '[]'::jsonb);
end $$;

create or replace function portal.my_receipt(p_enrolment uuid, p_payment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v jsonb;
begin
  perform portal.assert_mine(p_enrolment);
  select fin.receipt_json(p.id) into v from fin.payments p join fin.invoices i on i.id = p.invoice_id
   where p.id = p_payment and i.enrolment_id = p_enrolment;
  if v is null then
    raise exception 'receipt not found' using errcode = 'P0002';
  end if;
  return v;
end $$;

-- What a printed receipt shows; used by the portal and, after a scope check, by staff.
create or replace function fin.receipt_json(p_payment uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'id', p.id, 'receiptNo', p.receipt_no, 'amount', p.amount, 'mode', p.mode, 'reference', p.reference, 'paidOn', p.paid_on,
    'status', p.status, 'cancelReason', p.cancel_reason, 'receivedBy', ru.display_name, 'recordedAt', p.created_at,
    'invoiceNumber', i.number, 'invoiceTitle', s.name, 'academicYear', y.label,
    'balanceAfter', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
    'institutionName', inst.name, 'studentName', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
    'enrolmentNo', e.enrolment_no, 'batchCode', b.code)
    from fin.payments p join fin.invoices i on i.id = p.invoice_id join fin.fee_structures s on s.id = i.structure_id
    join acad.academic_years y on y.id = s.academic_year_id join org.institutions inst on inst.id = p.institution_id
    join stu.enrolments e on e.id = i.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
    left join iam.users ru on ru.id = p.received_by
   where p.id = p_payment
$$;
revoke execute on function fin.receipt_json(uuid) from public;

-- The same for staff, inside their scope.
create or replace function fin.receipt(p_payment uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select fin.receipt_json(p.id) from fin.payments p where p.id = p_payment and app.can_see(p.group_id, p.institution_id)
$$;
revoke execute on function fin.receipt(uuid) from public;
grant execute on function fin.receipt(uuid) to ucmaqs_app;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions: a set of its own (FIN-02). Changing money needs two-step verification.

insert into iam.permissions (code, module, description, requires_mfa) values
  ('fin.config.manage', 'fin', 'Fee heads, fee structures and scholarship, freeship, discount and concession schemes; publish structures and raise invoices', true),
  ('fin.invoice.view', 'fin', 'See invoices, payments, receipts, concessions and refunds', false),
  ('fin.invoice.manage', 'fin', 'Cancel invoices and change due dates', true),
  ('fin.payment.record', 'fin', 'Record payments and issue receipts', true),
  ('fin.payment.cancel', 'fin', 'Cancel a receipt with a reason', true),
  ('fin.concession.request', 'fin', 'Apply a scholarship, freeship, discount or concession to an invoice, pending approval', false),
  ('fin.concession.approve', 'fin', 'Approve or reject scholarships, freeships, discounts and concessions proposed by someone else', true),
  ('fin.refund.request', 'fin', 'Propose a refund', false),
  ('fin.refund.approve', 'fin', 'Approve and pay out, or reject, refunds proposed by someone else', true),
  ('fin.report.view', 'fin', 'Dues and collection reports', false);

with grants (role_code, perms) as (values
  -- Admins hold every finance permission so that they can grant the roles that carry them.
  ('super_admin', array['fin.config.manage', 'fin.invoice.view', 'fin.invoice.manage', 'fin.payment.record', 'fin.payment.cancel',
                        'fin.concession.request', 'fin.concession.approve', 'fin.refund.request', 'fin.refund.approve', 'fin.report.view']),
  ('group_admin', array['fin.config.manage', 'fin.invoice.view', 'fin.invoice.manage', 'fin.payment.record', 'fin.payment.cancel',
                        'fin.concession.request', 'fin.concession.approve', 'fin.refund.request', 'fin.refund.approve', 'fin.report.view']),
  ('institution_admin', array['fin.config.manage', 'fin.invoice.view', 'fin.invoice.manage', 'fin.payment.record', 'fin.payment.cancel',
                        'fin.concession.request', 'fin.concession.approve', 'fin.refund.request', 'fin.refund.approve', 'fin.report.view']),
  ('accounts_officer', array['fin.config.manage', 'fin.invoice.view', 'fin.invoice.manage', 'fin.payment.record', 'fin.payment.cancel',
                        'fin.concession.request', 'fin.concession.approve', 'fin.refund.request', 'fin.refund.approve', 'fin.report.view']),
  ('principal', array['fin.invoice.view', 'fin.concession.approve', 'fin.refund.approve', 'fin.report.view']),
  ('group_management', array['fin.report.view']),
  ('admission_officer', array['fin.invoice.view']),
  ('auditor', array['fin.invoice.view', 'fin.report.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;
