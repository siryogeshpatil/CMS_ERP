-- QA: planning the peer-team visit of an accrediting body (NAAC peer team, NBA expert team).
-- A visit belongs to a framework the institution can use, with its dates; the visiting team
-- (chair, members, coordinator) and the day-wise schedule of sessions (what, where, which
-- department, who hosts it). The schedule goes to the team and to departments as a document.
-- Once the visit is completed (with its outcome) or cancelled, its record is fixed.

create table qa.peer_visits (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  framework_id uuid not null references qa.frameworks (id),
  title text not null check (length(title) between 3 and 200),
  starts_on date not null,
  ends_on date not null,
  status text not null default 'planned' check (status in ('planned', 'completed', 'cancelled')),
  -- For example the grade awarded and the team's exit remarks, or why the visit was called off.
  outcome text check (outcome is null or length(outcome) between 3 and 10000),
  notes text not null default '' check (length(notes) <= 10000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  check (ends_on >= starts_on and ends_on - starts_on <= 30),
  check (status = 'planned' or outcome is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index peer_visits_inst_idx on qa.peer_visits (institution_id, starts_on desc);

create or replace function qa.check_peer_visit() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'planned' then
      raise exception 'a completed or cancelled visit is kept' using errcode = '55000';
    end if;
    return old;
  end if;
  if not exists (select 1 from qa.frameworks f where f.id = new.framework_id and f.group_id = new.group_id and (f.institution_id is null or f.institution_id = new.institution_id)) then
    raise exception 'framework not found' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' then
    if old.status <> 'planned' then
      raise exception 'the visit is % and cannot change', old.status using errcode = '55000';
    end if;
    if (new.starts_on, new.ends_on) is distinct from (old.starts_on, old.ends_on) and exists (
      select 1 from qa.peer_visit_sessions s where s.visit_id = new.id and s.on_date not between new.starts_on and new.ends_on) then
      raise exception 'some sessions fall outside these dates; move them first' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;

create table qa.peer_visit_members (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  visit_id uuid not null,
  seq int not null check (seq between 1 and 50),
  name text not null check (length(name) between 2 and 200),
  role text not null check (role in ('chair', 'member', 'coordinator')),
  -- The member's own institution and designation, as the body's letter gives it.
  affiliation text not null default '' check (length(affiliation) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (visit_id, seq),
  foreign key (visit_id, institution_id) references qa.peer_visits (id, institution_id) on delete cascade
);

create table qa.peer_visit_sessions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  visit_id uuid not null,
  on_date date not null,
  starts_at time not null,
  ends_at time not null,
  activity text not null check (length(activity) between 2 and 500),
  venue text not null default '' check (length(venue) <= 200),
  department_id uuid references org.departments (id),
  -- Who presents or receives the team, for example "HOD, Mechanical" or "IQAC coordinator".
  host text not null default '' check (length(host) <= 200),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (ends_at > starts_at),
  foreign key (visit_id, institution_id) references qa.peer_visits (id, institution_id) on delete cascade
);
create index peer_visit_sessions_idx on qa.peer_visit_sessions (visit_id, on_date, starts_at);

-- Members and sessions take the visit's institution, and change only while it is planned.
create or replace function qa.check_peer_visit_part() returns trigger
language plpgsql as $$
declare
  v qa.peer_visits;
begin
  select * into v from qa.peer_visits where id = case when tg_op = 'DELETE' then old.visit_id else new.visit_id end;
  if v.id is null then
    return case when tg_op = 'DELETE' then old else new end;  -- the visit itself is being deleted
  end if;
  if v.status <> 'planned' then
    raise exception 'the visit is % and its team and schedule cannot change', v.status using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.group_id := v.group_id;
  new.institution_id := v.institution_id;
  if tg_table_name = 'peer_visit_sessions' then
    if new.on_date not between v.starts_on and v.ends_on then
      raise exception 'the session must fall within the visit (% to %)', v.starts_on, v.ends_on using errcode = '55000';
    end if;
    if new.department_id is not null and not exists (select 1 from org.departments d where d.id = new.department_id and d.institution_id = v.institution_id) then
      raise exception 'department not found' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;

create trigger check_peer_visit before insert or update or delete on qa.peer_visits for each row execute function qa.check_peer_visit();
create trigger check_part before insert or update or delete on qa.peer_visit_members for each row execute function qa.check_peer_visit_part();
create trigger check_part before insert or update or delete on qa.peer_visit_sessions for each row execute function qa.check_peer_visit_part();
create trigger touch before update on qa.peer_visits for each row execute function app.touch_row();
create trigger touch before update on qa.peer_visit_members for each row execute function app.touch_row();
create trigger touch before update on qa.peer_visit_sessions for each row execute function app.touch_row();
create trigger audit after insert or update or delete on qa.peer_visits for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on qa.peer_visit_members for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on qa.peer_visit_sessions for each row execute function ops.audit_row();
alter table qa.peer_visits enable row level security;
alter table qa.peer_visit_members enable row level security;
alter table qa.peer_visit_sessions enable row level security;
create policy rw on qa.peer_visits for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on qa.peer_visit_members for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on qa.peer_visit_sessions for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update, delete on qa.peer_visits, qa.peer_visit_members, qa.peer_visit_sessions to ucmaqs_app;
