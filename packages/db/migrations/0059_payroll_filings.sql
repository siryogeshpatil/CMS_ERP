-- Statutory filings and bank payment files from a finalised payroll. Each institution says which of
-- its own salary components make up PF and ESI wages and which deductions are the employee's PF,
-- ESI and income tax, and enters the rates the law sets for it; nothing is assumed. Each staff
-- member's UAN, ESI number, PAN and bank account are kept here; the account number is encrypted
-- by the API and only its last four digits are shown.

create table pay.statutory (
  id uuid not null unique default app.uuid_v7(),
  institution_id uuid primary key,
  group_id uuid not null,
  -- Provident fund (EPFO electronic challan-cum-return).
  pf_establishment_code text check (pf_establishment_code is null or pf_establishment_code ~ '^[A-Z0-9/]{5,30}$'),
  pf_wage_codes text[] not null default '{}' check (cardinality(pf_wage_codes) <= 10),
  pf_employee_code citext,
  -- The employer's share, as a percentage of PF wages, of which the pension (EPS) share goes up to
  -- the wage ceiling; the rest is the difference sent to the PF account.
  pf_employer_percent numeric(5, 2) check (pf_employer_percent > 0 and pf_employer_percent <= 100),
  eps_percent numeric(5, 2) check (eps_percent > 0 and eps_percent <= 100),
  pf_wage_ceiling numeric(12, 2) check (pf_wage_ceiling > 0),
  -- Whether the employer's share is worked out on wages up to the ceiling only.
  pf_employer_on_ceiling boolean not null default false,
  -- Employees' State Insurance.
  esi_employer_code text check (esi_employer_code is null or esi_employer_code ~ '^[0-9]{17}$'),
  esi_wage_codes text[] not null default '{}' check (cardinality(esi_wage_codes) <= 10),
  esi_employee_code citext,
  -- Income tax deducted at source on salary.
  tan text check (tan is null or tan ~ '^[A-Z]{4}[0-9]{5}[A-Z]$'),
  tds_code citext,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (eps_percent is null or pf_employer_percent is null or eps_percent <= pf_employer_percent),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table pay.staff_accounts (
  id uuid not null unique default app.uuid_v7(),
  staff_id uuid primary key references hrm.staff (id),
  group_id uuid not null,
  institution_id uuid not null,
  uan text check (uan is null or uan ~ '^[0-9]{12}$'),
  esi_ip text check (esi_ip is null or esi_ip ~ '^[0-9]{10}$'),
  pan text check (pan is null or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  account_holder text check (account_holder is null or length(account_holder) between 2 and 100),
  bank_account_enc text,
  bank_account_last4 text check (bank_account_last4 is null or bank_account_last4 ~ '^[0-9]{4}$'),
  ifsc text check (ifsc is null or ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  -- A bank account is all or nothing.
  check ((bank_account_enc is null) = (ifsc is null) and (bank_account_enc is null) = (bank_account_last4 is null)
     and (bank_account_enc is null) = (account_holder is null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

-- The account takes its institution from the staff member.
create or replace function pay.check_account() returns trigger
language plpgsql as $$
begin
  select group_id, institution_id into new.group_id, new.institution_id from hrm.staff where id = new.staff_id;
  if new.institution_id is null then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  return new;
end $$;
create trigger check_row before insert or update on pay.staff_accounts for each row execute function pay.check_account();

create trigger touch before update on pay.statutory for each row execute function app.touch_row();
create trigger touch before update on pay.staff_accounts for each row execute function app.touch_row();
create trigger audit after insert or update or delete on pay.statutory for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on pay.staff_accounts for each row execute function ops.audit_row();

alter table pay.statutory enable row level security;
alter table pay.staff_accounts enable row level security;
create policy rw on pay.statutory for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on pay.staff_accounts for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on pay.statutory, pay.staff_accounts to ucmaqs_app;
