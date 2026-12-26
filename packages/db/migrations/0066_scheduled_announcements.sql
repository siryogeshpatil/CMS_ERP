-- NTF: scheduled announcements.
--
-- A draft announcement can be given a time to go out. It stays a draft, and can still be edited,
-- published at once, or taken off the schedule, until then; a run every minute publishes those whose
-- time has come, exactly as if the person who scheduled it had pressed Publish (so it also goes out
-- by email, SMS or WhatsApp where the college has templates).

alter table ntf.announcements
  add column publish_at timestamptz,
  add column scheduled_by uuid references iam.users (id),
  add constraint scheduled_by_with_time check ((publish_at is null) = (scheduled_by is null));
create index announcements_due on ntf.announcements (publish_at) where status = 'draft' and publish_at is not null;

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
    if new.publish_at is distinct from old.publish_at and new.status = 'draft' and new.publish_at is not null and new.publish_at <= now()
       and app.current_user_id() is not null then
      raise exception 'choose a time in the future' using errcode = '22023';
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
    -- A scheduled announcement is published by the run, on behalf of whoever scheduled it.
    new.published_by := coalesce(app.current_user_id(), new.scheduled_by);
    new.recipients := ntf.send(v_users, new.group_id, new.institution_id, 'announcement', new.title, new.body, null, new.id);
  end if;
  if tg_op = 'UPDATE' and old.status = 'published' and new.status = 'withdrawn' then
    delete from ntf.notifications where kind = 'announcement' and source_id = new.id;
  end if;
  return new;
end $$;

-- Publishes the scheduled announcements whose time has come; returns how many.
create or replace function ntf.publish_due() returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  n int;
begin
  update ntf.announcements set status = 'published' where status = 'draft' and publish_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function ntf.publish_due() from public;
grant execute on function ntf.publish_due() to ucmaqs_app;
