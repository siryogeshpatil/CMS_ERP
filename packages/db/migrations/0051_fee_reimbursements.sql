-- Government fee reimbursements.
--
-- A government freeship or scholarship reduces what the student pays, and the institution claims
-- the amount back from the government. The accounts office gathers the approved concessions of one
-- government scheme and academic year into a claim, submits it (recording the portal's batch or
-- application reference), records what the government sanctions for each student or turns down
-- with its reason, and records the money as it arrives (a lump sum against the claim, with the bank
-- reference). Outstanding is what was sanctioned and not yet received. A concession is claimed once;
-- one the government turned down can go into a later claim.

alter table fin.counters drop constraint counters_kind_check;
alter table fin.counters add constraint counters_kind_check check (kind in ('invoice', 'receipt', 'refund', 'claim'));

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
  return v_code || '/' || case p_kind when 'invoice' then 'INV' when 'receipt' then 'RCT' when 'claim' then 'CLM' else 'RFD' end || '/' || v_year || '/' || lpad(v_n::text, 5, '0');
end $$;

create type fin.claim_status as enum ('draft', 'submitted', 'closed');
create type fin.claim_decision as enum ('pending', 'sanctioned', 'rejected');

create table fin.claims (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  claim_no text not null,
  scheme_id uuid not null references fin.schemes (id),
  academic_year_id uuid not null,
  status fin.claim_status not null default 'draft',
  -- The government portal's batch, application or bill number.
  reference text check (reference is null or length(reference) between 2 and 100),
  submitted_on date,
  closed_at timestamptz,
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, claim_no),
  unique (id, institution_id),
  check ((status = 'draft') = (submitted_on is null)),
  check (status = 'draft' or reference is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);
create index claims_inst_idx on fin.claims (institution_id, academic_year_id, scheme_id);

create table fin.claim_lines (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  claim_id uuid not null,
  concession_id uuid not null references fin.concessions (id),
  -- The concession's amount when claimed.
  amount numeric(12, 2) not null check (amount > 0),
  decision fin.claim_decision not null default 'pending',
  sanctioned numeric(12, 2),
  reason text check (reason is null or length(reason) between 2 and 500),
  decided_on date,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (claim_id, institution_id) references fin.claims (id, institution_id) on delete cascade,
  check (case decision when 'sanctioned' then sanctioned > 0 and sanctioned <= amount when 'rejected' then sanctioned is null and reason is not null else sanctioned is null end),
  check ((decision = 'pending') = (decided_on is null))
);
create unique index claim_lines_once on fin.claim_lines (concession_id) where decision <> 'rejected';
create index claim_lines_claim_idx on fin.claim_lines (claim_id);

create table fin.claim_receipts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  claim_id uuid not null,
  received_on date not null,
  amount numeric(12, 2) not null check (amount > 0),
  -- The bank's transaction reference (UTR) or the government's payment advice number.
  reference text not null check (length(reference) between 2 and 100),
  note text not null default '' check (length(note) <= 500),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 500),
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (claim_id, institution_id) references fin.claims (id, institution_id),
  check ((cancel_reason is null) = (cancelled_at is null))
);
create index claim_receipts_claim_idx on fin.claim_receipts (claim_id);

-- A claim is for one government scheme of its institution; it is submitted with at least one line
-- and closed once every line is decided. Only a draft can be deleted.
create or replace function fin.check_claim() returns trigger
language plpgsql as $$
declare
  s record;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'only a draft claim can be deleted' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    select kind, funded_by, institution_id, group_id into s from fin.schemes where id = new.scheme_id;
    if s.institution_id is distinct from new.institution_id then
      raise exception 'scheme not found in this institution' using errcode = '22023';
    end if;
    if s.funded_by <> 'government' then
      raise exception 'only government-funded schemes are claimed back' using errcode = '22023';
    end if;
    new.group_id := s.group_id;
    new.status := 'draft';
    new.submitted_on := null;
    new.closed_at := null;
    return new;
  end if;
  if (new.scheme_id, new.academic_year_id, new.institution_id, new.claim_no) is distinct from (old.scheme_id, old.academic_year_id, old.institution_id, old.claim_no) then
    raise exception 'a claim''s scheme, year and number cannot change' using errcode = '55000';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'draft' and new.status = 'submitted' then
      if not exists (select 1 from fin.claim_lines where claim_id = new.id) then
        raise exception 'add at least one concession before submitting the claim' using errcode = '55000';
      end if;
    elsif old.status = 'submitted' and new.status = 'closed' then
      if exists (select 1 from fin.claim_lines where claim_id = new.id and decision = 'pending') then
        raise exception 'record the government''s decision on every student before closing the claim' using errcode = '55000';
      end if;
      new.closed_at := now();
    elsif old.status = 'closed' and new.status = 'submitted' then
      new.closed_at := null;
    else
      raise exception 'a % claim cannot become %', old.status, new.status using errcode = '55000';
    end if;
  elsif old.status <> 'draft' and (new.reference, new.submitted_on) is distinct from (old.reference, old.submitted_on) then
    raise exception 'the reference and submission date are fixed once the claim is submitted' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_claim before insert or update or delete on fin.claims for each row execute function fin.check_claim();
create trigger touch before update on fin.claims for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.claims for each row execute function ops.audit_row();

-- Lines are added and removed while the claim is a draft, each an approved concession of the claim's
-- scheme on a live invoice of the claim's year; decisions are recorded while it is submitted, and a
-- decision on a student cannot fall below what has already been received for the claim.
create or replace function fin.check_claim_line() returns trigger
language plpgsql as $$
declare
  c record;
  k record;
begin
  select status, scheme_id, academic_year_id, group_id, institution_id into c from fin.claims
   where id = case when tg_op = 'DELETE' then old.claim_id else new.claim_id end;
  if tg_op = 'DELETE' then
    if c.status is not null and c.status <> 'draft' then
      raise exception 'lines are removed only from a draft claim' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if c.status <> 'draft' then
      raise exception 'lines are added only to a draft claim' using errcode = '55000';
    end if;
    select x.status, x.scheme_id, x.amount, i.status as invoice_status, coalesce(fs.academic_year_id, i.academic_year_id) as year_id into k
      from fin.concessions x join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
     where x.id = new.concession_id and x.institution_id = c.institution_id;
    if k.status is null then
      raise exception 'concession not found in this institution' using errcode = '22023';
    end if;
    if k.status <> 'approved' or k.invoice_status <> 'issued' then
      raise exception 'only approved concessions on live invoices are claimed' using errcode = '22023';
    end if;
    if k.scheme_id <> c.scheme_id or k.year_id is distinct from c.academic_year_id then
      raise exception 'the concession is for another scheme or academic year' using errcode = '22023';
    end if;
    new.group_id := c.group_id;
    new.institution_id := c.institution_id;
    new.amount := k.amount;
    new.decision := 'pending';
    new.sanctioned := null;
    new.reason := null;
    new.decided_on := null;
    return new;
  end if;
  if (new.claim_id, new.concession_id, new.amount) is distinct from (old.claim_id, old.concession_id, old.amount) then
    raise exception 'a claim line''s concession and amount cannot change' using errcode = '55000';
  end if;
  if (new.decision, new.sanctioned, new.reason, new.decided_on) is distinct from (old.decision, old.sanctioned, old.reason, old.decided_on) and c.status <> 'submitted' then
    raise exception 'decisions are recorded on a submitted claim' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_row before insert or update or delete on fin.claim_lines for each row execute function fin.check_claim_line();
create trigger touch before update on fin.claim_lines for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.claim_lines for each row execute function ops.audit_row();

-- Money received never exceeds what was sanctioned, counting both receipts and decisions.
create or replace function fin.check_claim_money() returns trigger
language plpgsql as $$
declare
  v_claim uuid := new.claim_id;
  v_sanctioned numeric;
  v_received numeric;
begin
  perform 1 from fin.claims where id = v_claim for update;
  select coalesce(sum(sanctioned), 0) into v_sanctioned from fin.claim_lines where claim_id = v_claim and decision = 'sanctioned';
  select coalesce(sum(amount), 0) into v_received from fin.claim_receipts where claim_id = v_claim and cancelled_at is null;
  if v_received > v_sanctioned then
    raise exception 'received (%) would be more than sanctioned (%) for this claim', v_received, v_sanctioned using errcode = '55000';
  end if;
  return null;
end $$;
create constraint trigger check_money after insert or update on fin.claim_receipts deferrable initially deferred
  for each row execute function fin.check_claim_money();
create constraint trigger check_money after update on fin.claim_lines deferrable initially deferred
  for each row execute function fin.check_claim_money();

create or replace function fin.check_claim_receipt() returns trigger
language plpgsql as $$
declare
  c record;
begin
  select status, group_id, institution_id into c from fin.claims where id = new.claim_id;
  if tg_op = 'INSERT' then
    if c.status <> 'submitted' then
      raise exception 'money is recorded against a submitted claim' using errcode = '55000';
    end if;
    new.group_id := c.group_id;
    new.institution_id := c.institution_id;
    new.cancel_reason := null;
    new.cancelled_at := null;
    return new;
  end if;
  if (new.claim_id, new.received_on, new.amount, new.reference) is distinct from (old.claim_id, old.received_on, old.amount, old.reference) then
    raise exception 'a receipt cannot change; cancel it with a reason and record it again' using errcode = '55000';
  end if;
  if old.cancelled_at is not null then
    raise exception 'the receipt is already cancelled' using errcode = '55000';
  end if;
  if new.cancel_reason is not null then
    new.cancelled_at := now();
  end if;
  return new;
end $$;
create trigger check_row before insert or update on fin.claim_receipts for each row execute function fin.check_claim_receipt();
create trigger touch before update on fin.claim_receipts for each row execute function app.touch_row();
create trigger audit after insert or update or delete on fin.claim_receipts for each row execute function ops.audit_row();

alter table fin.claims enable row level security;
create policy rw on fin.claims for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table fin.claim_lines enable row level security;
create policy rw on fin.claim_lines for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table fin.claim_receipts enable row level security;
create policy rw on fin.claim_receipts for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert (group_id, institution_id, claim_no, scheme_id, academic_year_id, note, created_by, updated_by),
      update (status, reference, submitted_on, note, updated_by), delete on fin.claims to ucmaqs_app;
grant select, insert (group_id, institution_id, claim_id, concession_id, amount, created_by, updated_by),
      update (decision, sanctioned, reason, decided_on, updated_by), delete on fin.claim_lines to ucmaqs_app;
grant select, insert (group_id, institution_id, claim_id, received_on, amount, reference, note, created_by, updated_by),
      update (cancel_reason, updated_by) on fin.claim_receipts to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('fin.claim.manage', 'fin', 'Claim government freeships and scholarships back: prepare and submit claims, record sanctions, rejections and money received', true);

with grants (role_code, perms) as (values
  ('super_admin', array['fin.claim.manage']),
  ('group_admin', array['fin.claim.manage']),
  ('institution_admin', array['fin.claim.manage']),
  ('accounts_officer', array['fin.claim.manage'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
