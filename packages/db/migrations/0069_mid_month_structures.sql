-- PAY: a revision that starts in the middle of a month.
--
-- Until now the structure in effect at the month's end paid the whole month. A payslip now pays
-- each part of the month on the structure in effect for those days, and records the parts (each
-- with its structure, its dates and its payable days after loss of pay) in `periods`. Every
-- structure a finalised payslip used, in any part of the month, stays unchanged.

alter table pay.payslips add column periods jsonb not null default '[]' check (jsonb_typeof(periods) = 'array');

create or replace function pay.structure_used(p_structure uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from pay.payslips p join pay.runs r on r.id = p.run_id
                  where r.status = 'finalised'
                    and (p.structure_id = p_structure or p.periods @> jsonb_build_array(jsonb_build_object('structureId', p_structure::text))))
$$;
revoke execute on function pay.structure_used(uuid) from public;
grant execute on function pay.structure_used(uuid) to ucmaqs_app;

create or replace function pay.check_structure() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if pay.structure_used(old.id) then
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
  if pay.structure_used(new.structure_id) then
    raise exception 'a finalised payroll used this structure; add a new one from a later date instead' using errcode = '55000';
  end if;
  return new;
end $$;
