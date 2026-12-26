-- ALU-01: donation receipts as PDF. Each institution enters what its receipts must show: the
-- legal name and address of the trust or society, its PAN, and its registration for tax-deductible
-- donations (80G) with the dates it is valid. A received contribution then has a receipt the
-- office and the alumnus can download; it says the gift qualifies only when it is money and was
-- received while the registration was valid. The statutory certificate of donation is still the
-- one the income tax portal issues after the institution files its statement of donations.

create table alu.receipt_settings (
  institution_id uuid primary key,
  group_id uuid not null,
  legal_name text check (legal_name is null or length(legal_name) between 2 and 200),
  address text check (address is null or length(address) between 5 and 500),
  pan text check (pan is null or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  registration_no text check (registration_no is null or length(registration_no) between 5 and 100),
  registration_from date,
  registration_until date,
  signatory text not null default 'Authorised signatory' check (length(signatory) between 2 and 120),
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (registration_from is null or registration_until is null or registration_until >= registration_from),
  check (registration_no is not null or (registration_from is null and registration_until is null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on alu.receipt_settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on alu.receipt_settings for each row execute function ops.audit_row();
alter table alu.receipt_settings enable row level security;
create policy rw on alu.receipt_settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on alu.receipt_settings to ucmaqs_app;

-- What a receipt shows, for the alumnus's own received contribution.
create or replace function portal.alumni_receipt(p_alumni uuid, p_contribution uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v jsonb;
begin
  perform alu.assert_mine(p_alumni);
  select alu.receipt_data(c.id) into v from alu.contributions c where c.id = p_contribution and c.alumni_id = p_alumni and c.status = 'received';
  if v is null then
    raise exception 'contribution not found' using errcode = 'P0002';
  end if;
  return v;
end $$;

-- Everything a receipt prints, read with the definer's rights; callers check who may see it.
create or replace function alu.receipt_data(p_contribution uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'receiptNo', c.receipt_no, 'receivedOn', c.received_on, 'kind', c.kind, 'purpose', c.purpose, 'amount', c.amount::float8,
    'description', c.description, 'paymentMode', c.payment_mode, 'paymentRef', c.payment_ref,
    'donor', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'graduationYear', a.graduation_year, 'enrolmentNo', e.enrolment_no,
    'institutionName', i.name, 'legalName', coalesce(r.legal_name, i.name), 'address', r.address, 'pan', r.pan,
    'registrationNo', r.registration_no, 'registrationFrom', r.registration_from, 'registrationUntil', r.registration_until,
    'signatory', coalesce(r.signatory, 'Authorised signatory'), 'note', coalesce(r.note, ''),
    'qualifies', c.kind = 'monetary' and r.registration_no is not null
                 and (r.registration_from is null or c.received_on >= r.registration_from)
                 and (r.registration_until is null or c.received_on <= r.registration_until))
    from alu.contributions c join alu.alumni a on a.id = c.alumni_id join stu.students s on s.id = a.student_id
    join stu.enrolments e on e.id = a.enrolment_id join org.institutions i on i.id = c.institution_id
    left join alu.receipt_settings r on r.institution_id = c.institution_id
   where c.id = p_contribution
$$;
revoke execute on function alu.receipt_data(uuid) from public;
grant execute on function alu.receipt_data(uuid) to ucmaqs_app;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
