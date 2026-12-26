-- ASG: reminders to students before an assignment is due.
--
-- A teacher can ask for a reminder a chosen number of hours before the due time. When that time
-- comes, every student on the class roll who has not handed the work in is told (in the app, and
-- by email or SMS where they get those). Students who have handed in hear nothing. If the due
-- time is moved, the reminder goes again before the new due time.

alter table asg.assignments add column remind_hours int check (remind_hours between 1 and 168);

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('assignment.reminder', 'Assignment due soon', 'Students who have not handed the work in', true);

create table asg.reminders (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  assignment_id uuid not null references asg.assignments (id),
  -- The due time the reminder was for; a moved due time gets its own reminder.
  due_at timestamptz not null,
  students int not null,
  created_at timestamptz not null default now(),
  unique (assignment_id, due_at)
);
create trigger audit after insert or update or delete on asg.reminders for each row execute function ops.audit_row();
alter table asg.reminders enable row level security;
create policy rw on asg.reminders for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select on asg.reminders to ucmaqs_app;

-- Sends the reminders that are due, for one institution or (null) every institution. Run by the
-- server every few minutes; returns how many students were reminded.
create or replace function asg.send_reminders(p_inst uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  x record;
  v_users uuid[];
  v_id uuid;
  v_total int := 0;
begin
  for x in
    select a.id, a.group_id, a.institution_id, a.title, a.due_at, ta.batch_id, ta.division_id, ta.subject_id
      from asg.assignments a join tt.teaching_assignments ta on ta.id = a.teaching_assignment_id
     where a.status = 'published' and a.remind_hours is not null
       and (p_inst is null or a.institution_id = p_inst)
       and now() >= a.due_at - make_interval(hours => a.remind_hours) and now() < a.due_at
       and not exists (select 1 from asg.reminders r where r.assignment_id = a.id and r.due_at = a.due_at)
       for update of a skip locked
  loop
    select coalesce(array_agg(distinct u), '{}') into v_users
      from (select ntf.enrolment_user(e.id) as u
              from stu.enrolments e
             where e.batch_id = x.batch_id and (x.division_id is null or e.division_id = x.division_id)
               and e.status in ('admitted', 'active') and acad.takes(e.id, x.subject_id)
               and not exists (select 1 from asg.submissions s where s.assignment_id = x.id and s.enrolment_id = e.id)) y
     where u is not null;
    insert into asg.reminders (group_id, institution_id, assignment_id, due_at, students)
    values (x.group_id, x.institution_id, x.id, x.due_at, cardinality(v_users))
    returning id into v_id;
    if cardinality(v_users) > 0 then
      perform ntf.send(v_users, x.group_id, x.institution_id, 'assignment.reminder', 'Due soon: ' || x.title,
        'Due ' || ntf.local_time(x.institution_id, x.due_at) || ' · you have not handed it in yet', '/portal/assignments/' || x.id, v_id);
    end if;
    v_total := v_total + cardinality(v_users);
  end loop;
  return v_total;
end $$;
revoke execute on function asg.send_reminders(uuid) from public;
grant execute on function asg.send_reminders(uuid) to ucmaqs_app;
