-- FBK: reminders to students who have not yet given feedback.
--
-- Staff still never learn who has answered. The office asks for a reminder and the database sends
-- it to every eligible student who has not answered, while the feedback is open; staff see only how
-- many were reminded. A reminder can go at most once a day for each feedback, so students are not
-- pestered.

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('feedback.reminder', 'Reminder to give feedback', 'Students who have not answered yet', true);

create table fbk.reminders (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  instance_id uuid not null references fbk.instances (id),
  -- How many students were reminded; never who.
  students int not null check (students > 0),
  created_at timestamptz not null default now(),
  created_by uuid
);
create index reminders_instance_idx on fbk.reminders (instance_id, created_at);
create trigger audit after insert or update or delete on fbk.reminders for each row execute function ops.audit_row();
alter table fbk.reminders enable row level security;
create policy rw on fbk.reminders for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select on fbk.reminders to ucmaqs_app;

create or replace function fbk.remind(p_instance uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i fbk.instances;
  v_users uuid[];
  v_id uuid;
begin
  select * into i from fbk.instances where id = p_instance for update;
  if i.id is null or not app.can_see(i.group_id, i.institution_id) then
    raise exception 'feedback not found' using errcode = 'P0002';
  end if;
  if now() < i.opens_at then
    raise exception 'this feedback has not opened yet' using errcode = '55000';
  end if;
  if now() >= i.closes_at then
    raise exception 'this feedback has closed' using errcode = '55000';
  end if;
  if exists (select 1 from fbk.reminders r where r.instance_id = i.id and r.created_at > now() - interval '1 day') then
    raise exception 'a reminder was sent less than a day ago; students are reminded at most once a day' using errcode = '55000';
  end if;
  select array_agg(distinct u) into v_users
    from (select ntf.enrolment_user(e.enrolment_id) as u from fbk.eligibility e where e.instance_id = i.id and e.used_at is null) x
   where u is not null;
  if coalesce(array_length(v_users, 1), 0) = 0 then
    raise exception 'there is nobody to remind: every student who can answer has answered' using errcode = '55000';
  end if;
  insert into fbk.reminders (group_id, institution_id, instance_id, students, created_by)
  values (i.group_id, i.institution_id, i.id, array_length(v_users, 1), app.current_user_id())
  returning id into v_id;
  -- Each reminder is its own notice, so a second day's reminder is not taken for the first.
  perform ntf.send(v_users, i.group_id, i.institution_id, 'feedback.reminder', 'Reminder: feedback ' || i.title,
    'You have not given this feedback yet. Open until ' || ntf.local_time(i.institution_id, i.closes_at), '/portal/feedback/' || i.id, v_id);
  return array_length(v_users, 1);
end $$;
revoke execute on function fbk.remind(uuid) from public;
grant execute on function fbk.remind(uuid) to ucmaqs_app;
