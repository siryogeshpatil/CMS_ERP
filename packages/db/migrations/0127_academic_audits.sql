-- QA: academic and administrative audits (AAA). The IQAC audits each department (or the whole
-- institution) for an academic year, internally or with external experts: who audited, what was
-- looked at, the findings and the recommendations, each with who must act and by when. Approving
-- the report fixes it; compliance with each recommendation is then tracked (complied with what
-- was done, or dropped with why) for the compliance report NAAC asks for.

create table qa.academic_audits (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  academic_year_id uuid not null,
  department_id uuid references org.departments (id),
  kind text not null default 'internal' check (kind in ('internal', 'external')),
  audit_date date not null,
  auditors text not null check (length(auditors) between 2 and 2000),
  scope text not null default '' check (length(scope) <= 10000),
  findings text not null default '' check (length(findings) <= 50000),
  status text not null default 'draft' check (status in ('draft', 'approved')),
  approved_at timestamptz,
  approved_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (academic_year_id, institution_id) references acad.academic_years (id, institution_id)
);
create index academic_audits_inst_idx on qa.academic_audits (institution_id, audit_date desc);

create or replace function qa.check_academic_audit() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'approved' then
      raise exception 'an approved audit report is kept' using errcode = '55000';
    end if;
    return old;
  end if;
  if new.department_id is not null and not exists (select 1 from org.departments d where d.id = new.department_id and d.institution_id = new.institution_id) then
    raise exception 'department not found' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'approved' then
      raise exception 'the audit report is approved, so it cannot change' using errcode = '55000';
    end if;
    if new.status = 'approved' then
      if length(trim(new.findings)) = 0 then
        raise exception 'write the findings before approving the report' using errcode = '55000';
      end if;
      new.approved_at := now();
      new.approved_by := app.current_user_id();
    end if;
  end if;
  return new;
end $$;
create trigger check_academic_audit before insert or update or delete on qa.academic_audits for each row execute function qa.check_academic_audit();
create trigger touch before update on qa.academic_audits for each row execute function app.touch_row();
create trigger audit after insert or update or delete on qa.academic_audits for each row execute function ops.audit_row();
alter table qa.academic_audits enable row level security;
create policy rw on qa.academic_audits for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

create table qa.audit_recommendations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  audit_id uuid not null,
  seq int not null check (seq between 1 and 500),
  recommendation text not null check (length(recommendation) between 3 and 2000),
  responsible text not null check (length(responsible) between 2 and 200),
  due_on date,
  status text not null default 'open' check (status in ('open', 'in_progress', 'complied', 'dropped')),
  -- What was done to comply, or why the recommendation was dropped.
  compliance text check (compliance is null or length(compliance) between 3 and 5000),
  closed_on date,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (audit_id, seq),
  check ((status in ('complied', 'dropped')) = (closed_on is not null)),
  check (status not in ('complied', 'dropped') or compliance is not null),
  foreign key (audit_id, institution_id) references qa.academic_audits (id, institution_id) on delete cascade
);

create or replace function qa.check_audit_recommendation() returns trigger
language plpgsql as $$
declare
  a qa.academic_audits;
begin
  select * into a from qa.academic_audits where id = case when tg_op = 'DELETE' then old.audit_id else new.audit_id end;
  if tg_op = 'DELETE' then
    if a.status = 'approved' then
      raise exception 'a recommendation in an approved report is kept; drop it with a reason instead' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if a.status = 'approved' then
      raise exception 'the audit report is approved; recommendations cannot be added' using errcode = '55000';
    end if;
    new.group_id := a.group_id;
    new.institution_id := a.institution_id;
    return new;
  end if;
  if a.status = 'approved' and (new.recommendation, new.responsible, new.due_on, new.seq) is distinct from (old.recommendation, old.responsible, old.due_on, old.seq) then
    raise exception 'the audit report is approved, so its recommendations cannot change; only compliance with them' using errcode = '55000';
  end if;
  if a.status = 'draft' and new.status <> 'open' then
    raise exception 'approve the audit report before recording compliance' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_audit_recommendation before insert or update or delete on qa.audit_recommendations for each row execute function qa.check_audit_recommendation();
create trigger touch before update on qa.audit_recommendations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on qa.audit_recommendations for each row execute function ops.audit_row();
alter table qa.audit_recommendations enable row level security;
create policy rw on qa.audit_recommendations for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update, delete on qa.academic_audits, qa.audit_recommendations to ucmaqs_app;
