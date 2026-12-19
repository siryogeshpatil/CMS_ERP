-- Phase 7 module 1: outcome-based education (SRS QAC-03, QAC-04): CO and PO attainment.
--
-- Each assessment component of a scheme (a unit test, an assignment, the end-semester exam) is
-- mapped to the course outcomes it assesses. A student attains a CO when their marks over the
-- components mapped to it reach the institution's target percentage. The share of students who
-- attain it gives the CO's attainment level, by the institution's own level thresholds. Only
-- approved mark sheets count. CO attainment uses direct evidence only (QAC-03).
--
-- PO and PSO attainment comes from the CO levels through the CO-PO matrix (the mapping strength
-- weights each CO), combined with indirect attainment (exit surveys, alumni and employer feedback)
-- recorded per outcome and year, with configurable weights, 80:20 unless the institution says
-- otherwise (QAC-04). Nothing is hardcoded: target, levels and weights are each institution's.

create schema obe;
grant usage on schema obe to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Attainment rules per institution

create table obe.settings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null unique,
  -- A student attains a CO with at least this percentage of the CO's marks.
  target_percent numeric(5, 2) not null check (target_percent > 0 and target_percent <= 100),
  -- [{"level": 1, "minPercent": 40}, ...]: the level reached when at least minPercent of students attain.
  levels jsonb not null,
  -- The level each CO and PO is expected to reach.
  target_level numeric(4, 2) not null check (target_level > 0),
  -- Weight of direct attainment in PO attainment; indirect gets the rest.
  po_direct_weight numeric(5, 2) not null check (po_direct_weight between 0 and 100),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create or replace function obe.check_settings() returns trigger
language plpgsql as $$
declare
  n int;
begin
  if jsonb_typeof(new.levels) <> 'array' or jsonb_array_length(new.levels) not between 1 and 5 then
    raise exception 'give between 1 and 5 attainment levels' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(new.levels) x
              where jsonb_typeof(x -> 'level') <> 'number' or jsonb_typeof(x -> 'minPercent') <> 'number'
                 or (x ->> 'level')::numeric <> trunc((x ->> 'level')::numeric) or (x ->> 'level')::int < 1
                 or (x ->> 'minPercent')::numeric not between 0 and 100) then
    raise exception 'each level needs a whole-number level of 1 or more and a minimum percentage from 0 to 100' using errcode = '22023';
  end if;
  select count(*) into n from jsonb_array_elements(new.levels) x;
  -- Levels run 1, 2, 3 ... and each needs more students than the one below.
  if exists (
    select 1 from (select (x ->> 'level')::int as l, (x ->> 'minPercent')::numeric as p, row_number() over (order by (x ->> 'level')::int) as r
                     from jsonb_array_elements(new.levels) x) t
     where t.l <> t.r
        or t.p <= coalesce((select (y ->> 'minPercent')::numeric from jsonb_array_elements(new.levels) y where (y ->> 'level')::int = t.l - 1), -1)
  ) then
    raise exception 'levels must run 1, 2, 3 and so on, each needing a higher percentage of students than the one below' using errcode = '22023';
  end if;
  if new.target_level > n then
    raise exception 'the target level cannot be above the highest level (%)', n using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_settings before insert or update on obe.settings for each row execute function obe.check_settings();
create trigger touch before update on obe.settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on obe.settings for each row execute function ops.audit_row();
alter table obe.settings enable row level security;
create policy rw on obe.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on obe.settings to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Which course outcomes each assessment component assesses

create table obe.component_outcomes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  component_id uuid not null references exm.scheme_components (id) on delete cascade,
  co_id uuid not null references acad.course_outcomes (id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (component_id, co_id)
);
create index component_outcomes_co_idx on obe.component_outcomes (co_id);

create or replace function obe.check_component_outcome() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id
      join acad.course_outcomes o on o.subject_id = s.subject_id and o.programme_version_id = s.programme_version_id
     where c.id = new.component_id and o.id = new.co_id
  ) then
    raise exception 'the course outcome belongs to another subject or programme version' using errcode = '55000';
  end if;
  select group_id, institution_id into new.group_id, new.institution_id from exm.scheme_components where id = new.component_id;
  return new;
end $$;
create trigger check_component_outcome before insert on obe.component_outcomes for each row execute function obe.check_component_outcome();
create trigger audit after insert or delete on obe.component_outcomes for each row execute function ops.audit_row();
alter table obe.component_outcomes enable row level security;
create policy rw on obe.component_outcomes for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on obe.component_outcomes to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Indirect attainment of programme outcomes, per academic year

create table obe.po_indirect (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  po_id uuid not null references acad.programme_outcomes (id) on delete cascade,
  academic_year_id uuid not null,
  level numeric(4, 2) not null check (level >= 0),
  -- Where the level comes from, for example "Programme exit survey, 2025-26 graduates".
  source text not null check (length(source) between 3 and 300),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (po_id, academic_year_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);

create or replace function obe.check_po_indirect() returns trigger
language plpgsql as $$
declare
  v_inst uuid;
  v_max int;
begin
  select institution_id, group_id into v_inst, new.group_id from acad.programme_outcomes where id = new.po_id;
  if v_inst is distinct from new.institution_id then
    raise exception 'the outcome belongs to another institution' using errcode = '55000';
  end if;
  select jsonb_array_length(levels) into v_max from obe.settings where institution_id = new.institution_id;
  if v_max is null then
    raise exception 'set the attainment rules first' using errcode = '55000';
  end if;
  if new.level > v_max then
    raise exception 'the level cannot be above the highest level (%)', v_max using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_po_indirect before insert or update on obe.po_indirect for each row execute function obe.check_po_indirect();
create trigger touch before update on obe.po_indirect for each row execute function app.touch_row();
create trigger audit after insert or update or delete on obe.po_indirect for each row execute function ops.audit_row();
alter table obe.po_indirect enable row level security;
create policy rw on obe.po_indirect for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on obe.po_indirect to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Direct CO attainment of one assessment scheme: for each CO, the students assessed on it (an
-- approved mark from a component mapped to it; exempt entries do not count, absence counts as
-- zero) and how many reached the target percentage of its marks.

create or replace function obe.co_tally(p_scheme uuid, p_target numeric)
returns table (co_id uuid, components int, students int, attained int, average_percent numeric)
language sql stable as $$
  with per as (
    select x.co_id, m.enrolment_id, sum(coalesce(m.marks, 0)) as got, sum(c.max_marks) as out_of
      from obe.component_outcomes x
      join exm.scheme_components c on c.id = x.component_id and c.scheme_id = p_scheme
      join exm.mark_sheets sh on sh.component_id = c.id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
     group by x.co_id, m.enrolment_id
  )
  select o.id,
         (select count(*)::int from obe.component_outcomes x join exm.scheme_components c on c.id = x.component_id
           where x.co_id = o.id and c.scheme_id = p_scheme),
         count(per.enrolment_id)::int,
         count(per.enrolment_id) filter (where per.got * 100 >= p_target * per.out_of)::int,
         round(avg(per.got * 100 / per.out_of), 2)
    from exm.schemes s
    join acad.course_outcomes o on o.subject_id = s.subject_id and o.programme_version_id = s.programme_version_id
    left join per on per.co_id = o.id
   where s.id = p_scheme
   group by o.id
$$;
grant execute on function obe.co_tally(uuid, numeric) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('obe.attainment.view', 'obe', 'See CO and PO attainment', false),
  ('obe.mapping.manage', 'obe', 'Map assessment components to the course outcomes they assess', false),
  ('obe.settings.manage', 'obe', 'Set attainment targets, levels and weights, and record indirect PO attainment', false);

with grants (role_code, perms) as (values
  ('super_admin', array['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage']),
  ('group_admin', array['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage']),
  ('institution_admin', array['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage']),
  ('iqac_coordinator', array['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage']),
  ('accreditation_coordinator', array['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage']),
  ('principal', array['obe.attainment.view']),
  ('vice_principal', array['obe.attainment.view']),
  ('hod', array['obe.attainment.view', 'obe.mapping.manage']),
  ('faculty', array['obe.attainment.view', 'obe.mapping.manage']),
  ('exam_controller', array['obe.attainment.view']),
  ('group_management', array['obe.attainment.view']),
  ('auditor', array['obe.attainment.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
