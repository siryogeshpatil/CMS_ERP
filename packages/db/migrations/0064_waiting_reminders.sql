-- NTF: reminders for work left waiting.
--
-- Each institution may turn on a reminder for leave requests, mark sheets and fee relief that have
-- waited longer than a number of days it chooses, repeated every so many days while they wait.
-- Nothing is on until a college sets it. Each approver gets one message listing what waits for
-- them, rather than one per item, and the same people are reminded who were told at first (the
-- holders closest to the work). Work that goes through an approval workflow is left to the
-- workflow and its own escalation.

create table ntf.reminder_settings (
  id uuid not null unique default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid primary key,
  active boolean not null default true,
  after_days int not null check (after_days between 1 and 30),
  repeat_days int not null check (repeat_days between 1 and 30),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on ntf.reminder_settings for each row execute function app.touch_row();
create trigger audit after insert or update or delete on ntf.reminder_settings for each row execute function ops.audit_row();
alter table ntf.reminder_settings enable row level security;
create policy rw on ntf.reminder_settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, active, after_days, repeat_days, created_by, updated_by),
      update (active, after_days, repeat_days, updated_by) on ntf.reminder_settings to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('work.waiting', 'Reminder of work waiting', 'Whoever was told of the leave, marks or fee relief at first, while it still waits', true);

-- What has waited too long at one institution, by approver: (user, leave, marks, fees).
create or replace function ntf.waiting_for(p_inst uuid, p_after int)
returns table (user_id uuid, leave int, marks int, fees int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with items as (
    select 'leave' as what, unnest(ntf.holders('hrm.leave.approve', r.institution_id, s.department_id, s.user_id)) as u
      from hrm.leave_requests r join hrm.staff s on s.id = r.staff_id
     where r.institution_id = p_inst and r.status = 'pending' and r.workflow_request_id is null
       and r.created_at < now() - make_interval(days => p_after)
    union all
    select 'marks', unnest(ntf.holders(
             case when m.status = 'submitted' and coalesce(es.review_required, true) then 'exm.marks.review' else 'exm.marks.approve' end,
             m.institution_id, p.department_id, null))
      from exm.mark_sheets m
      join acad.batches b on b.id = m.batch_id join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
      left join exm.settings es on es.institution_id = m.institution_id
     where m.institution_id = p_inst and m.status in ('submitted', 'reviewed')
       and coalesce(case when m.status = 'reviewed' then m.reviewed_at end, m.submitted_at, m.updated_at) < now() - make_interval(days => p_after)
    union all
    select 'fees', unnest(ntf.holders('fin.concession.approve', c.institution_id, null, c.requested_by))
      from fin.concessions c
     where c.institution_id = p_inst and c.status = 'pending' and c.workflow_request_id is null
       and c.created_at < now() - make_interval(days => p_after)
  )
  select u, (count(*) filter (where what = 'leave'))::int, (count(*) filter (where what = 'marks'))::int, (count(*) filter (where what = 'fees'))::int
    from items group by u
$$;
revoke execute on function ntf.waiting_for(uuid, int) from public;
grant execute on function ntf.waiting_for(uuid, int) to ucmaqs_app;

-- Sends the reminders that are due, at one institution or every one that has them on; returns how
-- many messages went out. Within one repeat period each approver is reminded once, however often
-- this runs.
create or replace function ntf.remind_waiting(p_inst uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s ntf.reminder_settings;
  w record;
  v_bucket int;
  v_parts text[];
  n int := 0;
begin
  for s in select * from ntf.reminder_settings where active and (p_inst is null or institution_id = p_inst) loop
    v_bucket := (app.today(s.institution_id) - date '2000-01-01') / s.repeat_days;
    for w in select * from ntf.waiting_for(s.institution_id, s.after_days) loop
      v_parts := array_remove(array[
        case when w.leave > 0 then w.leave || case when w.leave = 1 then ' leave request' else ' leave requests' end end,
        case when w.marks > 0 then w.marks || case when w.marks = 1 then ' mark sheet' else ' mark sheets' end end,
        case when w.fees > 0 then w.fees || case when w.fees = 1 then ' fee relief request' else ' fee relief requests' end end], null);
      n := n + ntf.send(array[w.user_id], s.group_id, s.institution_id, 'work.waiting',
        'Still waiting for you: ' || array_to_string(v_parts, ', '),
        'These have waited more than ' || s.after_days || case when s.after_days = 1 then ' day' else ' days' end || ' for your decision.',
        case when w.leave > 0 then '/leave-requests' when w.marks > 0 then '/marks' else '/fee-approvals' end,
        md5(s.institution_id::text || w.user_id::text || v_bucket)::uuid);
    end loop;
  end loop;
  return n;
end $$;
revoke execute on function ntf.remind_waiting(uuid) from public;
grant execute on function ntf.remind_waiting(uuid) to ucmaqs_app;
