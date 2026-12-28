-- QA: IQAC meetings and action taken reports. The Internal Quality Assurance Cell records each
-- meeting (date, agenda, who attended, minutes) and the actions it decides, each with who is
-- responsible and by when. Approving the minutes fixes the meeting record; actions then move on
-- (in progress, done with what was done, or dropped with why) and make up the action taken report,
-- which the next meeting reviews and which NAAC asks for.

create table qa.iqac_meetings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  meeting_date date not null,
  title text not null check (length(title) between 3 and 200),
  agenda text not null default '' check (length(agenda) <= 10000),
  attendees text not null default '' check (length(attendees) <= 5000),
  minutes text not null default '' check (length(minutes) <= 50000),
  status text not null default 'draft' check (status in ('draft', 'approved')),
  approved_at timestamptz,
  approved_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index iqac_meetings_inst_idx on qa.iqac_meetings (institution_id, meeting_date desc);

create or replace function qa.check_iqac_meeting() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'approved' then
      raise exception 'approved minutes are kept' using errcode = '55000';
    end if;
    return old;
  end if;
  if old.status = 'approved' then
    raise exception 'the minutes are approved, so the meeting record cannot change' using errcode = '55000';
  end if;
  if new.status = 'approved' then
    if length(trim(new.minutes)) = 0 then
      raise exception 'write the minutes before approving them' using errcode = '55000';
    end if;
    new.approved_at := now();
    new.approved_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_iqac_meeting before update or delete on qa.iqac_meetings for each row execute function qa.check_iqac_meeting();
create trigger touch before update on qa.iqac_meetings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on qa.iqac_meetings for each row execute function ops.audit_row();
alter table qa.iqac_meetings enable row level security;
create policy rw on qa.iqac_meetings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

create table qa.iqac_actions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  meeting_id uuid not null,
  seq int not null check (seq between 1 and 500),
  description text not null check (length(description) between 3 and 2000),
  responsible text not null check (length(responsible) between 2 and 200),
  due_on date,
  status text not null default 'open' check (status in ('open', 'in_progress', 'done', 'dropped')),
  -- What was done (for done) or why it was dropped.
  action_taken text check (action_taken is null or length(action_taken) between 3 and 5000),
  closed_on date,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (meeting_id, seq),
  check ((status in ('done', 'dropped')) = (closed_on is not null)),
  check (status not in ('done', 'dropped') or action_taken is not null),
  foreign key (meeting_id, institution_id) references qa.iqac_meetings (id, institution_id) on delete cascade
);

create or replace function qa.check_iqac_action() returns trigger
language plpgsql as $$
declare
  m qa.iqac_meetings;
begin
  select * into m from qa.iqac_meetings where id = case when tg_op = 'DELETE' then old.meeting_id else new.meeting_id end;
  if tg_op = 'DELETE' then
    if m.status = 'approved' then
      raise exception 'an action in approved minutes is kept; drop it with a reason instead' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if m.status = 'approved' then
      raise exception 'the minutes are approved; record new actions at the next meeting' using errcode = '55000';
    end if;
    new.group_id := m.group_id;
    new.institution_id := m.institution_id;
    return new;
  end if;
  -- Once the minutes are approved, only the progress of an action can change.
  if m.status = 'approved' and (new.description, new.responsible, new.due_on, new.seq) is distinct from (old.description, old.responsible, old.due_on, old.seq) then
    raise exception 'the minutes are approved, so what was decided cannot change; only its progress' using errcode = '55000';
  end if;
  if m.status = 'draft' and new.status <> 'open' then
    raise exception 'approve the minutes before recording progress on their actions' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_iqac_action before insert or update or delete on qa.iqac_actions for each row execute function qa.check_iqac_action();
create trigger touch before update on qa.iqac_actions for each row execute function app.touch_row();
create trigger audit after insert or update or delete on qa.iqac_actions for each row execute function ops.audit_row();
alter table qa.iqac_actions enable row level security;
create policy rw on qa.iqac_actions for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update, delete on qa.iqac_meetings, qa.iqac_actions to ucmaqs_app;
