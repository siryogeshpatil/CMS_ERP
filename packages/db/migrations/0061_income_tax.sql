-- Income tax on salary, worked out each month. Each institution enters the rules for each
-- financial year and regime as the law sets them (slabs, standard deduction, rebate, cess and,
-- for a regime that allows them, the deductions staff may declare with their limits); nothing is
-- built in. Staff choose a regime and declare deductions and other income in My HR. Each draft
-- payroll projects the year's taxable salary, works out the year's tax and deducts what is left
-- over the months left, on the college's income tax component.

create table pay.tax_rules (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  fy_start date not null check (extract(day from fy_start) = 1),
  regime text not null check (regime in ('new', 'old')),
  -- The regime that applies to staff who have not chosen one.
  is_default boolean not null default false,
  standard_deduction numeric(12, 2) not null check (standard_deduction >= 0),
  -- Ascending: [{"upTo": 400000, "percent": 0}, ..., {"upTo": null, "percent": 30}]
  slabs jsonb not null check (jsonb_typeof(slabs) = 'array' and jsonb_array_length(slabs) between 1 and 15),
  -- Taxable income up to which the rebate applies, and the most it can be.
  rebate_income numeric(12, 2) check (rebate_income > 0),
  rebate_max numeric(12, 2) check (rebate_max > 0),
  -- Tax just above the rebate limit is at most the income above it.
  marginal_relief boolean not null default false,
  cess_percent numeric(5, 2) not null check (cess_percent >= 0 and cess_percent <= 20),
  -- What staff may declare under this regime: [{"code": "80C", "label": "...", "cap": 150000}]
  deductions jsonb not null default '[]' check (jsonb_typeof(deductions) = 'array' and jsonb_array_length(deductions) <= 30),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, fy_start, regime),
  check ((rebate_income is null) = (rebate_max is null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index tax_rules_one_default on pay.tax_rules (institution_id, fy_start) where is_default;

create table pay.tax_declarations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  fy_start date not null,
  regime text not null check (regime in ('new', 'old')),
  other_income numeric(12, 2) not null default 0 check (other_income >= 0),
  -- Salary and tax deducted by an earlier employer in the same year.
  previous_income numeric(12, 2) not null default 0 check (previous_income >= 0),
  previous_tds numeric(12, 2) not null default 0 check (previous_tds >= 0),
  -- [{"code": "80C", "amount": 150000}]
  items jsonb not null default '[]' check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 30),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (staff_id, fy_start),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger check_row before insert or update on pay.tax_declarations for each row execute function pay.check_account();

create trigger touch before update on pay.tax_rules for each row execute function app.touch_row();
create trigger touch before update on pay.tax_declarations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on pay.tax_rules for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on pay.tax_declarations for each row execute function ops.audit_row();

alter table pay.tax_rules enable row level security;
alter table pay.tax_declarations enable row level security;
create policy rw on pay.tax_rules for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on pay.tax_declarations for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on pay.tax_rules to ucmaqs_app;
grant select on pay.tax_declarations to ucmaqs_app;

-- A staff member's own tax years: for each of their staff records, the rules of the financial
-- years that have them, and their declaration for each.
create or replace function pay.my_tax() returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'staffId', s.id, 'institutionName', i.name, 'fyStart', y.fy_start,
           'rules', (select jsonb_agg(jsonb_build_object('regime', r.regime, 'isDefault', r.is_default, 'standardDeduction', r.standard_deduction,
                                                         'deductions', r.deductions) order by r.regime)
                       from pay.tax_rules r where r.institution_id = s.institution_id and r.fy_start = y.fy_start),
           'declaration', (select jsonb_build_object('version', d.version, 'regime', d.regime, 'otherIncome', d.other_income,
                                                     'previousIncome', d.previous_income, 'previousTds', d.previous_tds, 'items', d.items, 'updatedAt', d.updated_at)
                             from pay.tax_declarations d where d.staff_id = s.id and d.fy_start = y.fy_start))
         order by y.fy_start desc, i.name), '[]')
    from hrm.staff s join org.institutions i on i.id = s.institution_id
    join lateral (select distinct r.fy_start from pay.tax_rules r where r.institution_id = s.institution_id) y on true
   where s.user_id = app.current_user_id() and s.status <> 'relieved'
$$;
revoke execute on function pay.my_tax() from public;
grant execute on function pay.my_tax() to ucmaqs_app;

-- Saves a staff member's own declaration; the API has checked it against the year's rules.
create or replace function pay.declare_tax(p_staff uuid, p_fy date, p_version int, p_regime text, p_other numeric, p_prev_income numeric, p_prev_tds numeric, p_items jsonb)
returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v int;
begin
  if not exists (select 1 from hrm.staff where id = p_staff and user_id = app.current_user_id() and status <> 'relieved') then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from pay.tax_rules r join hrm.staff s on s.institution_id = r.institution_id where s.id = p_staff and r.fy_start = p_fy and r.regime = p_regime) then
    raise exception 'your college has not set the rules for that regime and year' using errcode = '22023';
  end if;
  select version into v from pay.tax_declarations where staff_id = p_staff and fy_start = p_fy for update;
  if coalesce(v, 0) <> p_version then
    raise exception 'changed by someone else' using errcode = '40001';
  end if;
  if v is null then
    insert into pay.tax_declarations (staff_id, group_id, institution_id, fy_start, regime, other_income, previous_income, previous_tds, items, created_by, updated_by)
    select p_staff, group_id, institution_id, p_fy, p_regime, p_other, p_prev_income, p_prev_tds, p_items, app.current_user_id(), app.current_user_id() from hrm.staff where id = p_staff;
    return 1;
  end if;
  update pay.tax_declarations set regime = p_regime, other_income = p_other, previous_income = p_prev_income, previous_tds = p_prev_tds, items = p_items
   where staff_id = p_staff and fy_start = p_fy;
  return v + 1;
end $$;
revoke execute on function pay.declare_tax(uuid, date, int, text, numeric, numeric, numeric, jsonb) from public;
grant execute on function pay.declare_tax(uuid, date, int, text, numeric, numeric, numeric, jsonb) to ucmaqs_app;
