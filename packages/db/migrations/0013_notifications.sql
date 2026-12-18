-- Module 11: in-app notifications and announcements (SRS NTF-01, first part; section 12.1).
--
-- Every user (staff or student) has an inbox. Notifications are written only by the database:
-- triggers on the modules that have news for students (an online exam published or its results
-- released, an assignment set or work returned, feedback opened, results published), and the
-- fan-out of an announcement when it is published. A user reads and marks only their own.

create schema ntf;
grant usage on schema ntf to ucmaqs_app;

create type ntf.audience as enum ('students', 'staff', 'everyone');
create type ntf.announcement_status as enum ('draft', 'published', 'withdrawn');

create table ntf.notifications (
  id uuid primary key default app.uuid_v7(),
  user_id uuid not null references iam.users (id),
  group_id uuid,
  institution_id uuid,
  kind text not null check (kind ~ '^[a-z_.]{2,40}$'),
  title text not null check (length(title) between 1 and 300),
  body text not null default '' check (length(body) <= 5000),
  -- A page in the app, such as /portal/exams/<id>.
  link text check (link is null or link ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  -- What it is about, so one event notifies a user once and can be taken back.
  source_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create unique index notifications_once on ntf.notifications (user_id, kind, source_id) where source_id is not null;
create index notifications_inbox on ntf.notifications (user_id, created_at desc);
create index notifications_unread on ntf.notifications (user_id) where read_at is null;

alter table ntf.notifications enable row level security;
create policy own on ntf.notifications for select using (user_id = app.current_user_id());
create policy mark_read on ntf.notifications for update using (user_id = app.current_user_id()) with check (user_id = app.current_user_id());
grant select on ntf.notifications to ucmaqs_app;
grant update (read_at) on ntf.notifications to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Writing notifications (definer: the triggers run for whoever caused the event)

create or replace function ntf.send(p_users uuid[], p_group uuid, p_inst uuid, p_kind text, p_title text, p_body text, p_link text, p_source uuid)
returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  n int;
begin
  insert into ntf.notifications (user_id, group_id, institution_id, kind, title, body, link, source_id)
  select distinct u, p_group, p_inst, p_kind, left(p_title, 300), left(coalesce(p_body, ''), 5000), p_link, p_source
    from unnest(p_users) u where u is not null
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function ntf.send(uuid[], uuid, uuid, text, text, text, text, uuid) from public;

-- Portal users of the students on a class roll (a batch, or one division of it).
create or replace function ntf.class_users(p_batch uuid, p_division uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct s.user_id), '{}')
    from stu.enrolments e join stu.students s on s.id = e.student_id join iam.users u on u.id = s.user_id and u.status = 'active'
   where e.batch_id = p_batch and (p_division is null or e.division_id = p_division) and e.status in ('admitted', 'active')
$$;

create or replace function ntf.enrolment_user(p_enrolment uuid) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.user_id from stu.enrolments e join stu.students s on s.id = e.student_id join iam.users u on u.id = s.user_id and u.status = 'active'
   where e.id = p_enrolment
$$;

-- A time as the institution's clock shows it.
create or replace function ntf.local_time(p_inst uuid, p_at timestamptz) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select to_char(p_at at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'), 'DD Mon YYYY, HH24:MI')
$$;

-- Online exams: published, and results released.
create or replace function ntf.on_exam() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_subject text;
begin
  select sub.code into v_subject from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id join acad.subjects sub on sub.id = s.subject_id
   where c.id = new.component_id;
  if new.status = 'published' and old.status = 'draft' then
    perform ntf.send(ntf.class_users(new.batch_id, null), new.group_id, new.institution_id, 'exam.published',
      'Online exam: ' || new.title,
      v_subject || ' · open from ' || ntf.local_time(new.institution_id, new.opens_at) || ' to ' || ntf.local_time(new.institution_id, new.closes_at),
      '/portal/exams/' || new.id, new.id);
  end if;
  if new.results_released_at is not null and old.results_released_at is null then
    perform ntf.send(
      (select array_agg(distinct ntf.enrolment_user(a.enrolment_id)) from onl.attempts a where a.exam_id = new.id and a.status = 'submitted'),
      new.group_id, new.institution_id, 'exam.results', 'Results released: ' || new.title, v_subject || ' · see your score and feedback',
      '/portal/exams/' || new.id, new.id);
  end if;
  return null;
end $$;
create trigger notify after update on onl.exams for each row execute function ntf.on_exam();

-- Assignments: set for the class, and marked work returned.
create or replace function ntf.on_assignment() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t record;
begin
  if new.status = 'published' and old.status is distinct from 'published' then
    select ta.batch_id, ta.division_id, sub.code into t
      from tt.teaching_assignments ta join acad.subjects sub on sub.id = ta.subject_id where ta.id = new.teaching_assignment_id;
    perform ntf.send(ntf.class_users(t.batch_id, t.division_id), new.group_id, new.institution_id, 'assignment.published',
      'New assignment: ' || new.title, t.code || ' · due ' || ntf.local_time(new.institution_id, new.due_at),
      '/portal/assignments/' || new.id, new.id);
  end if;
  return null;
end $$;
create trigger notify after update of status on asg.assignments for each row execute function ntf.on_assignment();

create or replace function ntf.on_submission() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_title text;
begin
  if new.status = 'returned' and old.status is distinct from 'returned' then
    select title into v_title from asg.assignments where id = new.assignment_id;
    perform ntf.send(array[ntf.enrolment_user(new.enrolment_id)], new.group_id, new.institution_id, 'assignment.returned',
      'Marked and returned: ' || v_title, 'See your marks and the teacher''s feedback', '/portal/assignments/' || new.assignment_id, new.id);
  end if;
  return null;
end $$;
create trigger notify after update of status on asg.submissions for each row execute function ntf.on_submission();

-- Feedback opened for a student (a completed lecture, or a form sent to the class).
create or replace function ntf.on_eligibility() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i record;
begin
  select title, closes_at into i from fbk.instances where id = new.instance_id;
  perform ntf.send(array[ntf.enrolment_user(new.enrolment_id)], new.group_id, new.institution_id, 'feedback.open',
    'Feedback: ' || i.title, 'Open until ' || ntf.local_time(new.institution_id, i.closes_at), '/portal/feedback/' || new.instance_id, new.instance_id);
  return null;
end $$;
create trigger notify after insert on fbk.eligibility for each row execute function ntf.on_eligibility();

-- Results published for a batch and period.
create or replace function ntf.on_result_run() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.status = 'published' and old.status is distinct from 'published' then
    perform ntf.send(
      (select array_agg(distinct ntf.enrolment_user(r.enrolment_id)) from exm.results r where r.run_id = new.id),
      new.group_id, new.institution_id, 'results.published',
      case when new.revision > 1 then 'Revised results published' else 'Results published' end,
      'Period ' || new.period_seq || ' results are in your portal', '/portal/results', new.id);
  end if;
  return null;
end $$;
create trigger notify after update of status on exm.result_runs for each row execute function ntf.on_result_run();

-- ---------------------------------------------------------------------------
-- Announcements

create table ntf.announcements (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title text not null check (length(title) between 2 and 200),
  body text not null check (length(body) between 1 and 10000),
  audience ntf.audience not null,
  -- Only for student announcements: one batch instead of the whole institution.
  batch_id uuid references acad.batches (id),
  status ntf.announcement_status not null default 'draft',
  published_at timestamptz,
  published_by uuid references iam.users (id),
  recipients int,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (batch_id is null or audience = 'students'),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index announcements_inst_idx on ntf.announcements (institution_id, created_at desc);

-- Staff of an institution: anyone with an active role reaching it (institution or narrower, or group-wide).
create or replace function ntf.staff_users(p_group uuid, p_inst uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct a.user_id), '{}')
    from iam.user_role_assignments a join iam.users u on u.id = a.user_id and u.status = 'active'
   where a.scope_type not in ('self', 'platform') and a.revoked_at is null
     and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
     and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = p_group))
$$;

create or replace function ntf.institution_students(p_inst uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct s.user_id), '{}')
    from stu.enrolments e join stu.students s on s.id = e.student_id join iam.users u on u.id = s.user_id and u.status = 'active'
   where e.institution_id = p_inst and e.status in ('admitted', 'active')
$$;

create or replace function ntf.check_announcement() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_users uuid[] := '{}';
begin
  if tg_op = 'UPDATE' then
    if old.status = 'withdrawn' then
      raise exception 'a withdrawn announcement stays withdrawn' using errcode = '55000';
    end if;
    if old.status = 'published' and new.status = 'published'
       and (new.title, new.body, new.audience, new.batch_id) is distinct from (old.title, old.body, old.audience, old.batch_id) then
      raise exception 'a published announcement cannot change; withdraw it and publish a new one' using errcode = '55000';
    end if;
    if old.status = 'draft' and new.status = 'withdrawn' then
      raise exception 'delete a draft instead of withdrawing it' using errcode = '55000';
    end if;
  elsif new.status <> 'draft' then
    raise exception 'an announcement starts as a draft' using errcode = '55000';
  end if;
  if new.batch_id is not null and not exists (select 1 from acad.batches b where b.id = new.batch_id and b.institution_id = new.institution_id) then
    raise exception 'batch not found' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and old.status = 'draft' and new.status = 'published' then
    if new.audience in ('students', 'everyone') then
      v_users := v_users || case when new.batch_id is null then ntf.institution_students(new.institution_id) else ntf.class_users(new.batch_id, null) end;
    end if;
    if new.audience in ('staff', 'everyone') then
      v_users := v_users || ntf.staff_users(new.group_id, new.institution_id);
    end if;
    new.published_at := now();
    new.published_by := app.current_user_id();
    new.recipients := ntf.send(v_users, new.group_id, new.institution_id, 'announcement', new.title, new.body, null, new.id);
  end if;
  if tg_op = 'UPDATE' and old.status = 'published' and new.status = 'withdrawn' then
    delete from ntf.notifications where kind = 'announcement' and source_id = new.id;
  end if;
  return new;
end $$;
create trigger check_announcement before insert or update on ntf.announcements for each row execute function ntf.check_announcement();
create trigger touch before update on ntf.announcements for each row execute function app.touch_row();
create trigger audit after insert or update or delete on ntf.announcements for each row execute function ops.audit_row();
alter table ntf.announcements enable row level security;
create policy rw on ntf.announcements for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on ntf.announcements to ucmaqs_app;

-- How many recipients have read an announcement (counts only; the inbox itself stays private).
create or replace function ntf.announcement_reads(p_announcement uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select count(*)::int from ntf.notifications n
   where n.kind = 'announcement' and n.source_id = p_announcement and n.read_at is not null
     and exists (select 1 from ntf.announcements a where a.id = p_announcement and app.can_see(a.group_id, a.institution_id))
$$;
revoke execute on function ntf.announcement_reads(uuid) from public;
grant execute on function ntf.announcement_reads(uuid) to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('ntf.announcement.manage', 'ntf', 'Write and publish announcements to students and staff', false);
insert into iam.role_permissions (role_id, permission_code)
select r.id, 'ntf.announcement.manage' from iam.roles r
 where r.group_id is null and r.code in ('super_admin', 'group_admin', 'institution_admin', 'principal', 'vice_principal');
