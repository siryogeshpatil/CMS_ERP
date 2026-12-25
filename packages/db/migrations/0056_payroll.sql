-- Payroll: each institution defines its own salary components (earnings and deductions, a fixed
-- amount or a percentage of other earnings with an optional cap); no rates are built in. A staff
-- member's salary structure says the amounts from a date. A monthly run works out each payslip
-- from the structure and loss-of-pay days in staff attendance; once finalised it cannot change.

create schema pay;
grant usage on schema pay to ucmaqs_app;

create table pay.components (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{1,16}$'),
  name text not null check (length(name) between 2 and 80),
  kind text not null check (kind in ('earning', 'deduction')),
  calc text not null check (calc in ('fixed', 'percent')),
  -- For a percentage: the rate, the earnings it applies to (by code) and the most it can be.
  percent numeric(6, 3) check (percent > 0 and percent <= 100),
  base_codes text[] not null default '{}',
  cap numeric(12, 2) check (cap > 0),
  -- Reduced in proportion to loss-of-pay days.
  prorate boolean not null default true,
  seq int not null default 0 check (seq between 0 and 999),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  check ((calc = 'percent') = (percent is not null)),
  check (calc = 'percent' or (cardinality(base_codes) = 0 and cap is null)),
  check (calc = 'fixed' or cardinality(base_codes) between 1 and 10),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table pay.structures (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  effective_from date not null,
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (staff_id, effective_from)
);

create table pay.structure_lines (
  structure_id uuid not null references pay.structures (id) on delete cascade,
  component_id uuid not null references pay.components (id),
  -- Fixed components only; a percentage is worked out each month.
  amount numeric(12, 2) check (amount >= 0),
  primary key (structure_id, component_id)
);

create table pay.runs (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  month date not null check (extract(day from month) = 1),
  status text not null default 'draft' check (status in ('draft', 'finalised', 'cancelled')),
  note text check (note is null or length(note) <= 500),
  finalised_by uuid references iam.users (id),
  finalised_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((status = 'finalised') = (finalised_at is not null))
);
create unique index runs_one_per_month on pay.runs (institution_id, month) where status <> 'cancelled';

create table pay.payslips (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  run_id uuid not null references pay.runs (id) on delete cascade,
  staff_id uuid not null references hrm.staff (id),
  structure_id uuid not null references pay.structures (id),
  days_in_month int not null,
  service_days numeric(5, 1) not null,
  lop_days numeric(5, 1) not null,
  payable_days numeric(5, 1) not null,
  gross numeric(12, 2) not null,
  deductions numeric(12, 2) not null,
  net numeric(12, 2) not null,
  lines jsonb not null,
  unique (run_id, staff_id)
);

-- A finalised run and its payslips do not change.
create or replace function pay.check_payslip() returns trigger
language plpgsql as $$
declare
  v_run uuid := coalesce(new.run_id, old.run_id);
begin
  if exists (select 1 from pay.runs where id = v_run and status <> 'draft') then
    raise exception 'this payroll is finalised or cancelled; its payslips cannot change' using errcode = '55000';
  end if;
  return coalesce(new, old);
end $$;
create trigger check_row before insert or update or delete on pay.payslips for each row execute function pay.check_payslip();

create or replace function pay.check_run() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' then
      raise exception 'this payroll is %; it cannot change', old.status using errcode = '55000';
    end if;
    if new.month <> old.month or new.institution_id <> old.institution_id then
      raise exception 'a payroll stays with its month' using errcode = '55000';
    end if;
    if new.status = 'finalised' and not exists (select 1 from pay.payslips where run_id = new.id) then
      raise exception 'there are no payslips to finalise' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger check_row before update on pay.runs for each row execute function pay.check_run();

-- Structures take their institution from the staff member; one that a finalised payslip used stays.
create or replace function pay.check_structure() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from pay.payslips p join pay.runs r on r.id = p.run_id where p.structure_id = old.id and r.status = 'finalised') then
      raise exception 'a finalised payroll used this structure; add a new one from a later date instead' using errcode = '55000';
    end if;
    return old;
  end if;
  select group_id, institution_id into new.group_id, new.institution_id from hrm.staff where id = new.staff_id;
  if new.institution_id is null then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  return new;
end $$;
create trigger check_row before insert or delete on pay.structures for each row execute function pay.check_structure();

create or replace function pay.check_line() returns trigger
language plpgsql as $$
declare
  c pay.components;
  s pay.structures;
begin
  select * into c from pay.components where id = new.component_id;
  select * into s from pay.structures where id = new.structure_id;
  if c.institution_id is distinct from s.institution_id then
    raise exception 'the component belongs to another institution' using errcode = '55000';
  end if;
  if (c.calc = 'fixed') <> (new.amount is not null) then
    raise exception '% needs %', c.name, case when c.calc = 'fixed' then 'an amount' else 'no amount; it is worked out' end using errcode = '22023';
  end if;
  if exists (select 1 from pay.payslips p join pay.runs r on r.id = p.run_id where p.structure_id = new.structure_id and r.status = 'finalised') then
    raise exception 'a finalised payroll used this structure; add a new one from a later date instead' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_row before insert or update on pay.structure_lines for each row execute function pay.check_line();

-- Grants, permissions, audit and row-level security

insert into iam.permissions (code, module, description, requires_mfa) values
  ('pay.payroll.manage', 'pay', 'Set salary components and structures, and prepare monthly payroll', true),
  ('pay.payroll.finalise', 'pay', 'Finalise a monthly payroll so payslips are issued', true);
with grants (role_code, perms) as (values
  ('super_admin', array['pay.payroll.manage', 'pay.payroll.finalise']),
  ('group_admin', array['pay.payroll.manage', 'pay.payroll.finalise']),
  ('institution_admin', array['pay.payroll.manage', 'pay.payroll.finalise']),
  ('hr_admin', array['pay.payroll.manage'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;

create trigger touch before update on pay.components for each row execute function app.touch_row();
create trigger touch before update on pay.runs for each row execute function app.touch_row();
create trigger audit after insert or update or delete on pay.components for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on pay.structures for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on pay.runs for each row execute function ops.audit_row();

alter table pay.components enable row level security;
alter table pay.structures enable row level security;
alter table pay.runs enable row level security;
alter table pay.payslips enable row level security;
create policy rw on pay.components for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on pay.structures for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on pay.runs for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on pay.payslips for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
-- Lines follow their structure.
alter table pay.structure_lines enable row level security;
create policy rw on pay.structure_lines for all using (exists (select 1 from pay.structures s where s.id = structure_id))
  with check (exists (select 1 from pay.structures s where s.id = structure_id));

grant select, insert, update on pay.components, pay.runs to ucmaqs_app;
grant select, insert, delete on pay.structures to ucmaqs_app;
grant select, insert, update, delete on pay.structure_lines, pay.payslips to ucmaqs_app;

-- A staff member's own finalised payslips, for My HR.
create or replace function pay.my_payslips(p_user uuid)
returns table (id uuid, institution_name text, month date, gross numeric, deductions numeric, net numeric, finalised_at timestamptz)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select p.id, i.name, r.month, p.gross, p.deductions, p.net, r.finalised_at
    from pay.payslips p join pay.runs r on r.id = p.run_id and r.status = 'finalised'
    join hrm.staff s on s.id = p.staff_id join org.institutions i on i.id = p.institution_id
   where s.user_id = p_user
   order by r.month desc, i.name
$$;
revoke execute on function pay.my_payslips(uuid) from public;
grant execute on function pay.my_payslips(uuid) to ucmaqs_app;

-- Tells each staff member on a finalised payroll that their payslip is ready.
create or replace function pay.tell_staff(p_run uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r pay.runs;
begin
  select * into r from pay.runs where id = p_run and status = 'finalised';
  if r.id is null then return; end if;
  perform ntf.send(array(select s.user_id from pay.payslips p join hrm.staff s on s.id = p.staff_id where p.run_id = r.id),
                   r.group_id, r.institution_id, 'pay.payslip', 'Payslip for ' || to_char(r.month, 'FMMonth YYYY') || ' is ready',
                   'Download it from My HR.', '/my-hr', r.id);
end $$;
revoke execute on function pay.tell_staff(uuid) from public;
grant execute on function pay.tell_staff(uuid) to ucmaqs_app;
