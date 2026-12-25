-- FIN: instalment plans and late fees.
--
-- A fee structure may split its bill into dated instalments, each a share (percent) of the bill,
-- so that one plan fits every category's price. Raising invoices copies the plan onto each invoice
-- as amounts. The office may later move an instalment's date on one invoice; the invoice's due
-- date is always its last instalment's.
--
-- A structure may also carry a late fee rule: none, a fixed fine, or a fine per day, after a
-- number of grace days, with an optional cap. Each instalment (or the whole invoice, when there
-- is no plan) is fined at most once. An instalment is late while what has been paid, less refunds,
-- plus approved relief, is short of the instalments due up to it; a fine per day stops growing once
-- it is covered. Fines are money rows of their own, added to the invoice total, so balances,
-- receipts, online payments and reports all include them. Someone allowed to approve fee relief
-- may waive a fine, with a reason; a waived fine never comes back.

alter table fin.fee_structures
  add column late_fee_basis text not null default 'none' check (late_fee_basis in ('none', 'fixed', 'per_day')),
  add column late_fee_amount numeric(12, 2),
  add column late_fee_grace_days int not null default 0 check (late_fee_grace_days between 0 and 365),
  add column late_fee_cap numeric(12, 2),
  add constraint late_fee_rule check (
    case late_fee_basis
      when 'none' then late_fee_amount is null and late_fee_cap is null
      when 'fixed' then late_fee_amount > 0 and late_fee_amount <= 1000000 and late_fee_cap is null
      else late_fee_amount > 0 and late_fee_amount <= 100000 and (late_fee_cap is null or (late_fee_cap >= late_fee_amount and late_fee_cap <= 1000000))
    end);

alter table fin.invoices add column late_fee numeric(12, 2) not null default 0;

create table fin.structure_instalments (
  id uuid primary key default app.uuid_v7(),
  structure_id uuid not null references fin.fee_structures (id) on delete cascade,
  seq int not null check (seq between 1 and 24),
  due_date date not null,
  percent numeric(5, 2) not null check (percent > 0 and percent <= 100),
  unique (structure_id, seq)
);

create table fin.invoice_instalments (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  seq int not null check (seq between 1 and 24),
  due_date date not null,
  amount numeric(12, 2) not null check (amount >= 0),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  unique (invoice_id, seq)
);

create table fin.late_fees (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  invoice_id uuid not null references fin.invoices (id),
  -- The instalment it is for; 1 for an invoice without a plan.
  seq int not null,
  due_date date not null,
  basis text not null check (basis in ('fixed', 'per_day')),
  days_late int not null check (days_late >= 1),
  amount numeric(12, 2) not null check (amount > 0),
  status text not null default 'charged' check (status in ('charged', 'waived')),
  waive_reason text check (waive_reason is null or length(waive_reason) between 5 and 500),
  waived_by uuid references iam.users (id),
  waived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (invoice_id, seq),
  check ((status = 'waived') = (waive_reason is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index late_fees_inst_idx on fin.late_fees (institution_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Structures: the plan and the rule are part of what publishing freezes.

create or replace function fin.check_structure() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_sum numeric;
  v_last date;
begin
  if not exists (select 1 from acad.batches b where b.id = new.batch_id and b.institution_id = new.institution_id) then
    raise exception 'batch not found in this institution' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'archived' then
      raise exception 'an archived fee structure cannot change' using errcode = '55000';
    end if;
    if old.status = 'published' and (new.code, new.name, new.batch_id, new.academic_year_id, new.due_date, new.institution_id,
                                     new.late_fee_basis, new.late_fee_amount, new.late_fee_grace_days, new.late_fee_cap)
                                     is distinct from (old.code, old.name, old.batch_id, old.academic_year_id, old.due_date, old.institution_id,
                                     old.late_fee_basis, old.late_fee_amount, old.late_fee_grace_days, old.late_fee_cap) then
      raise exception 'a published fee structure is frozen; archive it and publish a new one' using errcode = '55000';
    end if;
    if old.status = 'published' and new.status = 'draft' then
      raise exception 'a published fee structure cannot go back to draft' using errcode = '55000';
    end if;
    if old.status = 'draft' and new.status = 'published' then
      if not exists (select 1 from fin.fee_structure_lines where structure_id = new.id and category_id is null) then
        raise exception 'add at least one fee head for every student before publishing' using errcode = '55000';
      end if;
      select sum(percent), max(due_date) into v_sum, v_last from fin.structure_instalments where structure_id = new.id;
      if v_sum is not null and v_sum <> 100 then
        raise exception 'the instalments add up to % percent; they must add up to 100', v_sum using errcode = '55000';
      end if;
      if v_last is not null and v_last <> new.due_date then
        raise exception 'the due date must be the last instalment''s date' using errcode = '55000';
      end if;
      new.published_at := now();
      new.published_by := app.current_user_id();
    end if;
  elsif new.status <> 'draft' then
    raise exception 'a fee structure starts as a draft' using errcode = '55000';
  end if;
  return new;
end $$;

create or replace function fin.check_structure_instalment() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if (select status from fin.fee_structures where id = coalesce(new.structure_id, old.structure_id)) <> 'draft' then
    raise exception 'a published fee structure is frozen; archive it and publish a new one' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger check_instalment before insert or update or delete on fin.structure_instalments
  for each row execute function fin.check_structure_instalment();

-- ---------------------------------------------------------------------------
-- Invoices: totals include charged fines; instalments are copied when an invoice is raised.

create or replace function fin.refresh_invoice(p_invoice uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_fines numeric := coalesce((select sum(amount) from fin.late_fees where invoice_id = p_invoice and status = 'charged'), 0);
begin
  update fin.invoices i set
    late_fee = v_fines,
    total = coalesce((select sum(amount) from fin.invoice_lines where invoice_id = i.id), 0) + v_fines,
    concession = coalesce((select sum(amount) from fin.concessions where invoice_id = i.id and status = 'approved'), 0),
    paid = coalesce((select sum(amount) from fin.payments where invoice_id = i.id and status = 'recorded'), 0),
    refunded = coalesce((select sum(amount) from fin.refunds where invoice_id = i.id and status = 'approved'), 0)
   where i.id = p_invoice;
exception when check_violation then
  raise exception 'this would leave the invoice inconsistent: a scheme above the bill, or a refund of money that is still owed'
    using errcode = '55000';
end $$;
revoke execute on function fin.refresh_invoice(uuid) from public;

create trigger refresh after insert or update on fin.late_fees for each row execute function fin.after_money_row();

-- Splits a freshly raised invoice's bill by its structure's plan; the last instalment takes the rounding.
create or replace function fin.copy_instalments(p_invoice uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_bill numeric;
  v_n int;
begin
  select coalesce(sum(l.amount), 0) into v_bill from fin.invoice_lines l where l.invoice_id = p_invoice;
  select count(*) into v_n from fin.structure_instalments si join fin.invoices i on i.structure_id = si.structure_id where i.id = p_invoice;
  if v_n = 0 then
    return;
  end if;
  insert into fin.invoice_instalments (group_id, institution_id, invoice_id, seq, due_date, amount)
  select x.group_id, x.institution_id, p_invoice, x.seq, x.due_date,
         case when x.rn = v_n then v_bill - coalesce(sum(round(v_bill * x.percent / 100, 2)) over (order by x.seq rows between unbounded preceding and 1 preceding), 0)
              else round(v_bill * x.percent / 100, 2) end
    from (select i.group_id, i.institution_id, si.seq, si.due_date, si.percent, row_number() over (order by si.seq) as rn
            from fin.structure_instalments si join fin.invoices i on i.structure_id = si.structure_id where i.id = p_invoice) x;
end $$;
revoke execute on function fin.copy_instalments(uuid) from public;

create or replace function fin.after_invoice_lines() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v uuid;
begin
  for v in select distinct invoice_id from new_lines loop
    if not exists (select 1 from fin.invoice_instalments where invoice_id = v) then
      perform fin.copy_instalments(v);
    end if;
  end loop;
  return null;
end $$;
create trigger copy_instalments after insert on fin.invoice_lines referencing new table as new_lines
  for each statement execute function fin.after_invoice_lines();

-- Only an instalment's date may change, and only on an issued invoice; the invoice's due date follows the last one.
create or replace function fin.check_invoice_instalment() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  inv fin.invoices;
begin
  if tg_op = 'DELETE' or (new.invoice_id, new.seq, new.amount, new.group_id, new.institution_id)
                         is distinct from (old.invoice_id, old.seq, old.amount, old.group_id, old.institution_id) then
    raise exception 'only an instalment''s date can change' using errcode = '55000';
  end if;
  select * into inv from fin.invoices where id = new.invoice_id;
  if inv.status <> 'issued' then
    raise exception 'this invoice is cancelled' using errcode = '55000';
  end if;
  if exists (select 1 from fin.invoice_instalments x where x.invoice_id = new.invoice_id and x.seq <> new.seq
               and ((x.seq < new.seq and x.due_date > new.due_date) or (x.seq > new.seq and x.due_date < new.due_date))) then
    raise exception 'instalment dates must stay in order' using errcode = '22023';
  end if;
  new.updated_at := now();
  new.updated_by := app.current_user_id();
  return new;
end $$;
create trigger check_instalment before update or delete on fin.invoice_instalments
  for each row execute function fin.check_invoice_instalment();

create or replace function fin.after_invoice_instalment() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update fin.invoices set due_date = (select max(due_date) from fin.invoice_instalments where invoice_id = new.invoice_id), updated_by = app.current_user_id()
   where id = new.invoice_id and due_date is distinct from (select max(due_date) from fin.invoice_instalments where invoice_id = new.invoice_id);
  return null;
end $$;
create trigger follow_due_date after update on fin.invoice_instalments for each row execute function fin.after_invoice_instalment();

-- An invoice with a plan takes its due date from the plan.
create or replace function fin.check_invoice_due_date() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.due_date is distinct from old.due_date
     and exists (select 1 from fin.invoice_instalments where invoice_id = new.id)
     and new.due_date is distinct from (select max(due_date) from fin.invoice_instalments where invoice_id = new.id) then
    raise exception 'this invoice is paid in instalments; change the instalment dates instead' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_due_date before update of due_date on fin.invoices for each row execute function fin.check_invoice_due_date();

-- The instalments of an invoice, with how far each is covered; an invoice without a plan is one instalment.
create or replace function fin.instalments_of(p_invoice uuid)
returns table (seq int, due_date date, amount numeric, due_upto numeric, covered numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with inv as (
    select i.id, i.due_date, i.paid - i.refunded + i.concession as covered,
           (select coalesce(sum(l.amount), 0) from fin.invoice_lines l where l.invoice_id = i.id) as bill
      from fin.invoices i where i.id = p_invoice
  ), plan as (
    select x.seq, x.due_date, x.amount from fin.invoice_instalments x where x.invoice_id = p_invoice
    union all
    select 1, inv.due_date, inv.bill from inv where not exists (select 1 from fin.invoice_instalments x where x.invoice_id = p_invoice)
  )
  select p.seq, p.due_date, p.amount, sum(p.amount) over (order by p.seq), inv.covered from plan p cross join inv
$$;
revoke execute on function fin.instalments_of(uuid) from public;

-- What is overdue on an invoice today: instalments past their date, less what covers them.
create or replace function fin.overdue_amount(p_invoice uuid) returns numeric
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when i.status <> 'issued' then 0 else
    greatest(0, coalesce((select max(x.due_upto) from fin.instalments_of(i.id) x where x.due_date < lib.today(i.institution_id)), 0)
                - (i.paid - i.refunded + i.concession))
  end
    from fin.invoices i where i.id = p_invoice and app.can_see(i.group_id, i.institution_id)
$$;
revoke execute on function fin.overdue_amount(uuid) from public;
grant execute on function fin.overdue_amount(uuid) to ucmaqs_app;

-- The plan as JSON, with each instalment's state.
create or replace function fin.instalments_json(p_invoice uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'seq', x.seq, 'dueDate', x.due_date, 'amount', x.amount,
           'state', case when x.covered >= x.due_upto then 'paid'
                         when x.due_date < lib.today(i.institution_id) then 'overdue' else 'due' end,
           'outstanding', greatest(0, least(x.amount, x.due_upto - x.covered))) order by x.seq), '[]'::jsonb)
    from fin.invoices i cross join lateral fin.instalments_of(i.id) x
   where i.id = p_invoice and exists (select 1 from fin.invoice_instalments z where z.invoice_id = i.id)
$$;
revoke execute on function fin.instalments_json(uuid) from public;

-- The same for staff, inside their scope.
create or replace function fin.plan_of(p_invoice uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select fin.instalments_json(i.id) from fin.invoices i where i.id = p_invoice and app.can_see(i.group_id, i.institution_id)
$$;
revoke execute on function fin.plan_of(uuid) from public;
grant execute on function fin.plan_of(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Charging fines

-- Charges or grows the fines due on today's date, for one structure or every one; returns how many changed.
create or replace function fin.charge_late_fees(p_structure uuid default null) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r record;
  f fin.late_fees;
  v_days int;
  v_amount numeric;
  n int := 0;
begin
  for r in
    select i.id as invoice_id, i.group_id, i.institution_id, i.enrolment_id, i.number, s.name as title,
           s.late_fee_basis as basis, s.late_fee_amount as rate, s.late_fee_grace_days as grace, s.late_fee_cap as cap,
           x.seq, x.due_date, x.due_upto, x.covered, lib.today(i.institution_id) as today
      from fin.invoices i join fin.fee_structures s on s.id = i.structure_id
      cross join lateral fin.instalments_of(i.id) x
     where i.status = 'issued' and s.late_fee_basis <> 'none' and (p_structure is null or s.id = p_structure)
       and x.covered < x.due_upto and x.due_date + s.late_fee_grace_days < lib.today(i.institution_id)
     order by i.id, x.seq
  loop
    v_days := r.today - (r.due_date + r.grace);
    v_amount := case r.basis when 'fixed' then r.rate else least(r.rate * v_days, coalesce(r.cap, r.rate * v_days)) end;
    select * into f from fin.late_fees where invoice_id = r.invoice_id and seq = r.seq for update;
    if f.id is null then
      insert into fin.late_fees (group_id, institution_id, invoice_id, seq, due_date, basis, days_late, amount)
      values (r.group_id, r.institution_id, r.invoice_id, r.seq, r.due_date, r.basis, v_days, v_amount);
      perform ntf.send(array[ntf.enrolment_user(r.enrolment_id)], r.group_id, r.institution_id, 'fee.late',
        'Late fee: ' || r.title,
        'A late fee of ₹' || to_char(v_amount, 'FM99,99,99,990.00') || ' was added to invoice ' || r.number
          || case r.basis when 'per_day' then ', and grows each day until the instalment is paid' else '' end,
        '/portal/fees', r.invoice_id);
      n := n + 1;
    elsif f.status = 'charged' and f.basis = 'per_day' and f.amount < v_amount then
      update fin.late_fees set amount = v_amount, days_late = v_days where id = f.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function fin.charge_late_fees(uuid) from public;
-- Charging is the same whoever asks: it only does what the hourly check would do.
grant execute on function fin.charge_late_fees(uuid) to ucmaqs_app;

-- Staff may only waive a fine, once, with a reason.
create or replace function fin.check_late_fee() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'a late fee is waived, not deleted' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'waived' then
      raise exception 'this late fee is already waived' using errcode = '55000';
    end if;
    if (new.invoice_id, new.seq, new.institution_id, new.group_id, new.basis) is distinct from (old.invoice_id, old.seq, old.institution_id, old.group_id, old.basis) then
      raise exception 'a late fee cannot move' using errcode = '55000';
    end if;
    if new.status = 'waived' then
      new.waived_by := app.current_user_id();
      new.waived_at := now();
    end if;
  end if;
  return new;
end $$;
create trigger check_late_fee before insert or update or delete on fin.late_fees for each row execute function fin.check_late_fee();
create trigger touch before update on fin.late_fees for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.late_fees for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on fin.invoice_instalments for each row execute function ops.audit_row();

insert into ntf.event_types (kind, label, recipients, can_opt_out) values ('fee.late', 'Late fee added', 'The student', false);

-- ---------------------------------------------------------------------------
-- Row-level security and grants

alter table fin.late_fees enable row level security;
create policy rw on fin.late_fees for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table fin.structure_instalments enable row level security;
create policy rw on fin.structure_instalments for all
  using (exists (select 1 from fin.fee_structures s where s.id = structure_id and app.can_see(s.group_id, s.institution_id)))
  with check (exists (select 1 from fin.fee_structures s where s.id = structure_id and app.can_see(s.group_id, s.institution_id)));
alter table fin.invoice_instalments enable row level security;
create policy rw on fin.invoice_instalments for all
  using (exists (select 1 from fin.invoices i where i.id = invoice_id and app.can_see(i.group_id, i.institution_id)))
  with check (exists (select 1 from fin.invoices i where i.id = invoice_id and app.can_see(i.group_id, i.institution_id)));

grant select, insert, update, delete on fin.structure_instalments to ucmaqs_app;
grant select, update (due_date) on fin.invoice_instalments to ucmaqs_app;
grant select, update (status, waive_reason, updated_by) on fin.late_fees to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal: each invoice also shows its plan and fines.

create or replace function portal.my_fees(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'number', i.number, 'title', s.name, 'academicYear', y.label, 'issuedOn', i.issued_on, 'dueDate', i.due_date,
      'status', i.status, 'total', i.total, 'lateFee', i.late_fee, 'concession', i.concession, 'paid', i.paid, 'refunded', i.refunded,
      'balance', case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end,
      'overdue', case when i.status = 'cancelled' then 0 else
                   greatest(0, coalesce((select max(x.due_upto) from fin.instalments_of(i.id) x where x.due_date < lib.today(i.institution_id)), 0)
                               - (i.paid - i.refunded + i.concession)) end,
      'lateFeeRule', case when s.late_fee_basis = 'none' then null else
                       jsonb_build_object('basis', s.late_fee_basis, 'amount', s.late_fee_amount, 'graceDays', s.late_fee_grace_days, 'cap', s.late_fee_cap) end,
      'lines', (select jsonb_agg(jsonb_build_object('head', l.head_name, 'amount', l.amount) order by l.head_name) from fin.invoice_lines l where l.invoice_id = i.id),
      'instalments', fin.instalments_json(i.id),
      'lateFees', coalesce((select jsonb_agg(jsonb_build_object('seq', f.seq, 'dueDate', f.due_date, 'daysLate', f.days_late, 'amount', f.amount,
                                                                'status', f.status) order by f.seq)
                              from fin.late_fees f where f.invoice_id = i.id), '[]'::jsonb),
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
