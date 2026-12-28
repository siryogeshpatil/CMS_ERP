-- QAC-03/04: freezing a programme's attainment for an academic year, for accreditation. Freezing
-- keeps a snapshot of the CO and PO attainment as it stands, which is then shown instead of live
-- figures, and stops the year's mappings and indirect PO levels from changing. Marks corrected
-- later (revaluation, for example) do not change a frozen year. Unfreezing needs a reason; each
-- freeze is kept, with who froze and unfroze it and why.

create table obe.attainment_freezes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  programme_version_id uuid not null,
  academic_year_id uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  reason text check (reason is null or length(reason) between 3 and 500),
  frozen_at timestamptz not null default now(),
  frozen_by uuid references iam.users (id),
  unfrozen_at timestamptz,
  unfrozen_by uuid references iam.users (id),
  unfreeze_reason text check (unfreeze_reason is null or length(unfreeze_reason) between 3 and 500),
  version int not null default 1,
  check ((unfrozen_at is null) = (unfreeze_reason is null)),
  foreign key (programme_version_id, institution_id) references acad.programme_versions (id, institution_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);
create unique index attainment_freezes_one on obe.attainment_freezes (programme_version_id, academic_year_id) where unfrozen_at is null;

create or replace function obe.check_freeze() returns trigger
language plpgsql as $$
begin
  if (new.id, new.programme_version_id, new.academic_year_id, new.snapshot, new.frozen_at, new.frozen_by)
     is distinct from (old.id, old.programme_version_id, old.academic_year_id, old.snapshot, old.frozen_at, old.frozen_by)
     or old.unfrozen_at is not null then
    raise exception 'a frozen year''s attainment cannot change; unfreeze it and freeze it again' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_freeze before update on obe.attainment_freezes for each row execute function obe.check_freeze();
create trigger audit after insert or update on obe.attainment_freezes for each row execute function ops.audit_row();
alter table obe.attainment_freezes enable row level security;
create policy rw on obe.attainment_freezes for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on obe.attainment_freezes to ucmaqs_app;

create or replace function obe.is_frozen(p_programme_version uuid, p_year uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from obe.attainment_freezes f
                  where f.programme_version_id = p_programme_version and f.academic_year_id = p_year and f.unfrozen_at is null)
$$;
grant execute on function obe.is_frozen(uuid, uuid) to ucmaqs_app;

-- A frozen year's mappings of assessments to outcomes stay as they were.
create or replace function obe.check_component_not_frozen() returns trigger
language plpgsql as $$
declare
  v_component uuid := case when tg_op = 'DELETE' then old.component_id else new.component_id end;
begin
  if exists (select 1 from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id
              where c.id = v_component and obe.is_frozen(s.programme_version_id, s.academic_year_id)) then
    raise exception 'this year''s attainment is frozen for accreditation; unfreeze it to change what assessments count for' using errcode = '55000';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger not_frozen before insert or delete on obe.component_outcomes for each row execute function obe.check_component_not_frozen();
create trigger not_frozen before insert or delete on obe.question_tag_components for each row execute function obe.check_component_not_frozen();

create or replace function obe.check_po_indirect_not_frozen() returns trigger
language plpgsql as $$
declare
  r obe.po_indirect := case when tg_op = 'DELETE' then old else new end;
begin
  if exists (select 1 from acad.programme_outcomes o where o.id = r.po_id and obe.is_frozen(o.programme_version_id, r.academic_year_id))
     or (tg_op = 'UPDATE' and exists (select 1 from acad.programme_outcomes o where o.id = old.po_id and obe.is_frozen(o.programme_version_id, old.academic_year_id))) then
    raise exception 'this year''s attainment is frozen for accreditation; unfreeze it to change indirect attainment' using errcode = '55000';
  end if;
  return r;
end $$;
create trigger not_frozen before insert or update or delete on obe.po_indirect for each row execute function obe.check_po_indirect_not_frozen();
