-- Teaching plans (lesson plans).
--
-- A teacher plans each teaching assignment: an ordered list of what will be taught (a syllabus
-- topic or a free title), when (the planned date, usually a week's start), in how many lectures,
-- and how (lecture, tutorial, demonstration and so on, in the institution's words). The plan is
-- submitted, and the head of department (or whoever holds tt.plan.approve for the department)
-- approves it or returns it with a note. An approved plan is frozen until the teacher revises it.
-- Lectures taken are marked against a plan entry, so progress (what was due by today, what has
-- been covered, what is behind) comes from the lecture records, not from a separate tick list.

create type tt.plan_status as enum ('draft', 'submitted', 'approved', 'returned');

create table tt.teaching_plans (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  assignment_id uuid not null unique,
  status tt.plan_status not null default 'draft',
  submitted_at timestamptz,
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) between 2 and 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (assignment_id, institution_id) references tt.teaching_assignments (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table tt.plan_items (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  plan_id uuid not null,
  seq int not null check (seq between 1 and 500),
  topic_id uuid references acad.topics (id),
  title text not null check (length(title) between 2 and 300),
  planned_on date not null,
  lectures int not null default 1 check (lectures between 1 and 30),
  method text not null default '' check (length(method) <= 100),
  notes text not null default '' check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (plan_id, seq) deferrable initially deferred,
  foreign key (plan_id, institution_id) references tt.teaching_plans (id, institution_id) on delete cascade
);
create index plan_items_plan_idx on tt.plan_items (plan_id, planned_on);

alter table tt.lectures add column plan_item_id uuid references tt.plan_items (id) on delete set null;
create index lectures_plan_item_idx on tt.lectures (plan_item_id) where plan_item_id is not null;

create or replace function tt.check_plan() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    select a.group_id, a.institution_id into new.group_id, new.institution_id from tt.teaching_assignments a where a.id = new.assignment_id;
    if new.group_id is null then
      raise exception 'teaching assignment not found' using errcode = 'P0002';
    end if;
    new.status := 'draft';
    new.submitted_at := null;
    new.decided_by := null;
    new.decided_at := null;
    new.decision_note := null;
    return new;
  end if;
  if new.assignment_id <> old.assignment_id then
    raise exception 'a plan cannot move to another teaching assignment' using errcode = '55000';
  end if;
  if new.status is distinct from old.status then
    if not ((old.status in ('draft', 'returned') and new.status = 'submitted')
         or (old.status = 'submitted' and new.status in ('approved', 'returned'))
         or (old.status = 'approved' and new.status = 'draft')) then
      raise exception 'a % plan cannot become %', old.status, new.status using errcode = '55000';
    end if;
    if new.status = 'submitted' then
      if not exists (select 1 from tt.plan_items where plan_id = new.id) then
        raise exception 'add at least one entry before submitting the plan' using errcode = '55000';
      end if;
      new.submitted_at := now();
      new.decided_by := null;
      new.decided_at := null;
    elsif new.status in ('approved', 'returned') then
      if new.status = 'returned' and new.decision_note is null then
        raise exception 'say what to change when returning a plan' using errcode = '55000';
      end if;
      new.decided_by := app.current_user_id();
      new.decided_at := now();
    end if;
  end if;
  return new;
end $$;
create trigger check_plan before insert or update on tt.teaching_plans for each row execute function tt.check_plan();
create trigger touch before update on tt.teaching_plans for each row execute function app.touch_row();
create trigger audit after insert or update or delete on tt.teaching_plans for each row execute function ops.audit_row();

-- Entries change only while the plan is a draft or returned; a topic must be of the subject taught,
-- and the planned date within the term.
create or replace function tt.check_plan_item() returns trigger
language plpgsql as $$
declare
  p record;
begin
  select tp.status, tp.group_id, tp.institution_id, a.subject_id, t.start_date, t.end_date into p
    from tt.teaching_plans tp join tt.teaching_assignments a on a.id = tp.assignment_id join acad.academic_terms t on t.id = a.term_id
   where tp.id = case when tg_op = 'DELETE' then old.plan_id else new.plan_id end;
  if p.status is null then
    if tg_op = 'DELETE' then
      return old; -- the plan itself is being deleted
    end if;
    raise exception 'plan not found' using errcode = 'P0002';
  end if;
  if p.status not in ('draft', 'returned') then
    raise exception 'the plan is %; revise it to change its entries', p.status using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' and new.plan_id <> old.plan_id then
    raise exception 'an entry cannot move to another plan' using errcode = '55000';
  end if;
  new.group_id := p.group_id;
  new.institution_id := p.institution_id;
  if new.topic_id is not null and not exists (
    select 1 from acad.topics x join acad.syllabus_units u on u.id = x.unit_id where x.id = new.topic_id and u.subject_id = p.subject_id
  ) then
    raise exception 'the topic is not in this subject''s syllabus' using errcode = '22023';
  end if;
  if new.planned_on not between p.start_date and p.end_date then
    raise exception 'the planned date must fall within the term (% to %)', p.start_date, p.end_date using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_row before insert or update or delete on tt.plan_items for each row execute function tt.check_plan_item();
create trigger touch before update on tt.plan_items for each row execute function app.touch_row();
create trigger audit after insert or update or delete on tt.plan_items for each row execute function ops.audit_row();

-- A lecture is marked only against an entry of its own assignment's plan.
create or replace function tt.check_lecture_plan_item() returns trigger
language plpgsql as $$
begin
  if new.plan_item_id is not null and not exists (
    select 1 from tt.plan_items i join tt.teaching_plans p on p.id = i.plan_id where i.id = new.plan_item_id and p.assignment_id = new.assignment_id
  ) then
    raise exception 'the plan entry is not in this class''s teaching plan' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_plan_item before insert or update of plan_item_id on tt.lectures
  for each row execute function tt.check_lecture_plan_item();

alter table tt.teaching_plans enable row level security;
create policy rw on tt.teaching_plans for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
alter table tt.plan_items enable row level security;
create policy rw on tt.plan_items for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert (group_id, institution_id, assignment_id, created_by, updated_by),
      update (status, decision_note, updated_by), delete on tt.teaching_plans to ucmaqs_app;
grant select, insert (group_id, institution_id, plan_id, seq, topic_id, title, planned_on, lectures, method, notes, created_by, updated_by),
      update (seq, topic_id, title, planned_on, lectures, method, notes, updated_by), delete on tt.plan_items to ucmaqs_app;
grant update (plan_item_id) on tt.lectures to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('tt.plan.own', 'tt', 'Write and submit teaching plans for the classes one teaches', false),
  ('tt.plan.approve', 'tt', 'Approve or return the teaching plans of the department or institution', false);

with grants (role_code, perms) as (values
  ('super_admin', array['tt.plan.own', 'tt.plan.approve']),
  ('group_admin', array['tt.plan.own', 'tt.plan.approve']),
  ('institution_admin', array['tt.plan.own', 'tt.plan.approve']),
  ('principal', array['tt.plan.approve']),
  ('vice_principal', array['tt.plan.approve']),
  ('hod', array['tt.plan.own', 'tt.plan.approve']),
  ('faculty', array['tt.plan.own'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
