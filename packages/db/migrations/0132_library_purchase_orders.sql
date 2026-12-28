-- Library: purchase orders for books. An order to a vendor lists catalogued titles with the
-- copies wanted, the price and any discount. While a draft it can change; placing it fixes the
-- lines. Copies are received against a line (in one or more deliveries, with the invoice) and
-- each received copy is added to the catalogue at once, numbered, priced at the net price and
-- marked as bought from the vendor on that order. An order is closed when nothing more is
-- expected (even if short), or cancelled while nothing has been received.

create table lib.purchase_orders (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  order_no text not null check (order_no ~ '^[A-Za-z0-9/_-]{1,40}$'),
  vendor text not null check (length(vendor) between 2 and 200),
  ordered_on date not null,
  status text not null default 'draft' check (status in ('draft', 'placed', 'closed', 'cancelled')),
  placed_at timestamptz,
  placed_by uuid references iam.users (id),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 3 and 500),
  note text not null default '' check (length(note) <= 2000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  unique (institution_id, order_no),
  check ((status = 'draft') = (placed_at is null) or status = 'cancelled'),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index purchase_orders_inst_idx on lib.purchase_orders (institution_id, ordered_on desc);

create table lib.po_lines (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  order_id uuid not null,
  seq int not null check (seq between 1 and 500),
  title_id uuid not null references lib.titles (id),
  quantity int not null check (quantity between 1 and 500),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  discount_pct numeric(5, 2) not null default 0 check (discount_pct between 0 and 100),
  received int not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (order_id, seq),
  unique (order_id, title_id),
  check (received between 0 and quantity),
  foreign key (order_id, institution_id) references lib.purchase_orders (id, institution_id) on delete cascade
);

create table lib.po_receipts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  line_id uuid not null references lib.po_lines (id),
  received_on date not null,
  copies int not null check (copies between 1 and 100),
  invoice_ref text check (invoice_ref is null or length(invoice_ref) between 1 and 100),
  created_at timestamptz not null default now(),
  created_by uuid
);
create index po_receipts_line_idx on lib.po_receipts (line_id);

create or replace function lib.check_purchase_order() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'only a draft order is deleted; cancel or close a placed one' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.status in ('closed', 'cancelled') then
      raise exception 'the order is %', old.status using errcode = '55000';
    end if;
    if old.status = 'placed' and (new.order_no, new.vendor, new.ordered_on) is distinct from (old.order_no, old.vendor, old.ordered_on) then
      raise exception 'the order has been placed; its number, vendor and date are fixed' using errcode = '55000';
    end if;
    if new.status = 'placed' and old.status = 'draft' then
      if not exists (select 1 from lib.po_lines where order_id = new.id) then
        raise exception 'add at least one title before placing the order' using errcode = '55000';
      end if;
      new.placed_at := now();
      new.placed_by := app.current_user_id();
    end if;
    if new.status = 'cancelled' and exists (select 1 from lib.po_lines where order_id = new.id and received > 0) then
      raise exception 'copies have been received on this order; close it instead' using errcode = '55000';
    end if;
    if new.status = 'closed' and old.status <> 'placed' then
      raise exception 'only a placed order is closed' using errcode = '55000';
    end if;
    if new.status = 'draft' and old.status <> 'draft' then
      raise exception 'a placed order does not go back to draft' using errcode = '55000';
    end if;
  end if;
  if new.ordered_on > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'the order date is in the future' using errcode = '55000';
  end if;
  return new;
end $$;

create or replace function lib.check_po_line() returns trigger
language plpgsql as $$
declare
  o lib.purchase_orders;
begin
  select * into o from lib.purchase_orders where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if o.id is null then
    return case when tg_op = 'DELETE' then old else new end;  -- the order itself is being deleted
  end if;
  if tg_op = 'UPDATE' and o.status = 'placed' and (new.title_id, new.quantity, new.unit_price, new.discount_pct, new.seq) is not distinct from (old.title_id, old.quantity, old.unit_price, old.discount_pct, old.seq) then
    if o.status <> 'placed' or new.received < old.received then
      raise exception 'copies are received only on a placed order' using errcode = '55000';
    end if;
    return new;  -- receiving copies
  end if;
  if o.status <> 'draft' then
    raise exception 'the order has been placed, so its titles are fixed' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if not exists (select 1 from lib.titles t where t.id = new.title_id and t.institution_id = o.institution_id and not lib.is_digital(t.material)) then
    raise exception 'choose a printed title from this library''s catalogue' using errcode = '55000';
  end if;
  new.group_id := o.group_id;
  new.institution_id := o.institution_id;
  return new;
end $$;

create trigger check_order before insert or update or delete on lib.purchase_orders for each row execute function lib.check_purchase_order();
create trigger check_line before insert or update or delete on lib.po_lines for each row execute function lib.check_po_line();
create trigger touch before update on lib.purchase_orders for each row execute function app.touch_row();
create trigger touch before update on lib.po_lines for each row execute function app.touch_row();
create trigger audit after insert or update or delete on lib.purchase_orders for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on lib.po_lines for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on lib.po_receipts for each row execute function ops.audit_row();
alter table lib.purchase_orders enable row level security;
alter table lib.po_lines enable row level security;
alter table lib.po_receipts enable row level security;
create policy rw on lib.purchase_orders for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on lib.po_lines for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on lib.po_receipts for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on lib.purchase_orders, lib.po_lines to ucmaqs_app;
grant select, insert on lib.po_receipts to ucmaqs_app;
