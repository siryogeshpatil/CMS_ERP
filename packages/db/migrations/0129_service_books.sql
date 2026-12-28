-- HR: the service book. Each staff member's service history at the institution as dated entries,
-- each citing the office order behind it where there is one: appointment, probation and
-- confirmation, promotion, increments and pay revisions, transfers and deputation, suspension
-- and reinstatement, penalties, awards and others. Another person attests each entry (the
-- head of office's signature in a paper book); an attested entry is never changed or removed,
-- and a mistake in one is put right by a correction entry that points to it.

create table hrm.service_entries (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  kind text not null check (kind in (
    'appointment', 'probation', 'confirmation', 'promotion', 'increment', 'pay_revision', 'transfer', 'deputation',
    'suspension', 'reinstatement', 'penalty', 'award', 'correction', 'other')),
  effective_on date not null,
  order_ref text check (order_ref is null or length(order_ref) between 2 and 100),
  order_date date,
  particulars text not null check (length(particulars) between 3 and 2000),
  corrects_id uuid references hrm.service_entries (id),
  attested_at timestamptz,
  attested_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((kind = 'correction') = (corrects_id is not null)),
  check ((attested_at is null) = (attested_by is null))
);
create index service_entries_staff_idx on hrm.service_entries (staff_id, effective_on);

create or replace function hrm.check_service_entry() returns trigger
language plpgsql as $$
declare
  s hrm.staff;
  c hrm.service_entries;
begin
  if tg_op = 'DELETE' then
    if old.attested_at is not null then
      raise exception 'an attested entry is kept; add a correction instead' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.attested_at is not null then
      raise exception 'the entry is attested, so it cannot change; add a correction instead' using errcode = '55000';
    end if;
    if (new.staff_id, new.kind, new.corrects_id) is distinct from (old.staff_id, old.kind, old.corrects_id) then
      raise exception 'the staff member and kind of an entry cannot change' using errcode = '55000';
    end if;
    if new.attested_at is not null then
      if old.created_by = new.attested_by or old.updated_by = new.attested_by then
        raise exception 'someone other than the person who wrote the entry must attest it' using errcode = '55000';
      end if;
    end if;
  end if;
  select * into s from hrm.staff where id = new.staff_id;
  if s.id is null then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  if new.effective_on < s.joined_on then
    raise exception 'the entry takes effect before the staff member joined (%)', s.joined_on using errcode = '55000';
  end if;
  if new.order_date is not null and new.order_date > current_date then
    raise exception 'the order date is in the future' using errcode = '55000';
  end if;
  if new.corrects_id is not null then
    select * into c from hrm.service_entries where id = new.corrects_id;
    if c.id is null or c.staff_id <> new.staff_id then
      raise exception 'the entry being corrected is not in this service book' using errcode = '55000';
    end if;
    if c.attested_at is null then
      raise exception 'edit the entry itself; only attested entries take corrections' using errcode = '55000';
    end if;
  end if;
  if tg_op = 'INSERT' and new.attested_at is not null then
    raise exception 'an entry is attested after it is written' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_service_entry before insert or update or delete on hrm.service_entries for each row execute function hrm.check_service_entry();
create trigger touch before update on hrm.service_entries for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.service_entries for each row execute function ops.audit_row();
alter table hrm.service_entries enable row level security;
create policy rw on hrm.service_entries for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update, delete on hrm.service_entries to ucmaqs_app;
