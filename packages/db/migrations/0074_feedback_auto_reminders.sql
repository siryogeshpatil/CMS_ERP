-- FBK: automatic reminders before feedback closes.
--
-- Whoever sends feedback to a class can ask for a reminder a chosen number of hours before it
-- closes. When that time comes, the server reminds the students who have not answered, as the
-- office's own reminder does (0072): the database picks them and staff see only how many. The
-- once-a-day limit still holds, so an office reminder sent shortly before means no automatic one.

alter table fbk.instances add column remind_hours int check (remind_hours between 1 and 168);
alter table fbk.reminders add column automatic boolean not null default false;

-- The students who can still answer, told; returns how many. Callers check the rules first.
create or replace function fbk.send_reminder(i fbk.instances, p_automatic boolean) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_users uuid[];
  v_id uuid;
begin
  select coalesce(array_agg(distinct u), '{}') into v_users
    from (select ntf.enrolment_user(e.enrolment_id) as u from fbk.eligibility e where e.instance_id = i.id and e.used_at is null) x
   where u is not null;
  if cardinality(v_users) = 0 then
    return 0;
  end if;
  insert into fbk.reminders (group_id, institution_id, instance_id, students, automatic, created_by)
  values (i.group_id, i.institution_id, i.id, cardinality(v_users), p_automatic, case when p_automatic then null else app.current_user_id() end)
  returning id into v_id;
  -- Each reminder is its own notice, so a later reminder is not taken for an earlier one.
  perform ntf.send(v_users, i.group_id, i.institution_id, 'feedback.reminder', 'Reminder: feedback ' || i.title,
    'You have not given this feedback yet. Open until ' || ntf.local_time(i.institution_id, i.closes_at), '/portal/feedback/' || i.id, v_id);
  return cardinality(v_users);
end $$;
revoke execute on function fbk.send_reminder(fbk.instances, boolean) from public;

create or replace function fbk.remind(p_instance uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i fbk.instances;
  n int;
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
  n := fbk.send_reminder(i, false);
  if n = 0 then
    raise exception 'there is nobody to remind: every student who can answer has answered' using errcode = '55000';
  end if;
  return n;
end $$;

-- Sends the automatic reminders that are due, for one institution or (null) all. Run by the server
-- every few minutes; returns how many students were reminded.
create or replace function fbk.send_due_reminders(p_inst uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i fbk.instances;
  v_total int := 0;
begin
  for i in
    select * from fbk.instances x
     where x.remind_hours is not null and (p_inst is null or x.institution_id = p_inst)
       and now() >= greatest(x.opens_at, x.closes_at - make_interval(hours => x.remind_hours)) and now() < x.closes_at
       -- One automatic reminder for each closing time, and never within a day of another reminder.
       and not exists (select 1 from fbk.reminders r where r.instance_id = x.id
                         and (r.created_at > now() - interval '1 day'
                              or (r.automatic and r.created_at >= x.closes_at - make_interval(hours => x.remind_hours))))
       for update skip locked
  loop
    v_total := v_total + fbk.send_reminder(i, true);
  end loop;
  return v_total;
end $$;
revoke execute on function fbk.send_due_reminders(uuid) from public;
grant execute on function fbk.send_due_reminders(uuid) to ucmaqs_app;
