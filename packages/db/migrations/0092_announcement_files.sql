-- NTF-01: files with an announcement (a circular as PDF, a timetable, a form to fill in).
--
-- The office attaches up to five files to a draft, and can remove them, until it is published;
-- after that the files stay as they went out. Everyone the announcement reached sees the files
-- with it in their inbox and downloads them; nobody else can, and once it is withdrawn its
-- notices go, and with them the way to the files. Emails and other channels say how many files
-- there are and that they are in the inbox.

create table ntf.announcement_files (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  announcement_id uuid not null references ntf.announcements (id) on delete cascade,
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null check (kind ~ '^[a-z0-9]{2,8}$'),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  created_at timestamptz not null default now(),
  created_by uuid
);
create index announcement_files_idx on ntf.announcement_files (announcement_id, created_at);
create trigger audit after insert or delete on ntf.announcement_files for each row execute function ops.audit_row();

create or replace function ntf.check_announcement_file() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a ntf.announcements;
begin
  select * into a from ntf.announcements where id = coalesce(new.announcement_id, old.announcement_id);
  -- The announcement itself being deleted takes its files with it.
  if a.id is null then
    return coalesce(new, old);
  end if;
  if a.status <> 'draft' then
    raise exception 'files can change only while the announcement is a draft' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if (new.group_id, new.institution_id) is distinct from (a.group_id, a.institution_id) then
      raise exception 'the file belongs to another institution' using errcode = '22023';
    end if;
    if (select count(*) from ntf.announcement_files where announcement_id = a.id) >= 5 then
      raise exception 'an announcement can have at most 5 files' using errcode = '55000';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger check_file before insert or delete on ntf.announcement_files for each row execute function ntf.check_announcement_file();

alter table ntf.announcement_files enable row level security;
create policy rw on ntf.announcement_files for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on ntf.announcement_files to ucmaqs_app;

-- The files of announcements in the signed-in user's inbox, by notice.
create or replace function ntf.my_announcement_files(p_notices uuid[]) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_object_agg(x.notice, x.files), '{}'::jsonb) from (
    select n.id::text as notice,
           jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes) order by f.created_at) as files
      from ntf.notifications n join ntf.announcement_files f on f.announcement_id = n.source_id
     where n.id = any (p_notices) and n.user_id = app.current_user_id() and n.kind = 'announcement'
     group by n.id) x
$$;

create or replace function ntf.my_announcement_file(p_notice uuid, p_file uuid)
returns table (storage_key text, media_type text, original_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select f.storage_key, f.media_type, f.original_name
    from ntf.notifications n join ntf.announcement_files f on f.announcement_id = n.source_id
   where n.id = p_notice and n.user_id = app.current_user_id() and n.kind = 'announcement' and f.id = p_file
$$;

revoke execute on function ntf.my_announcement_files(uuid[]), ntf.my_announcement_file(uuid, uuid), ntf.check_announcement_file() from public;
grant execute on function ntf.my_announcement_files(uuid[]), ntf.my_announcement_file(uuid, uuid) to ucmaqs_app;

-- Notices say how many files came with the announcement, for emails and other channels.
create or replace function ntf.check_announcement() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_files int;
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
    select count(*) into v_files from ntf.announcement_files where announcement_id = new.id;
    new.recipients := ntf.send(v_users, new.group_id, new.institution_id, 'announcement', new.title,
      left(new.body || case when v_files = 0 then '' when v_files = 1 then E'\n\n1 file is attached: open this announcement in your inbox to download it.'
                            else E'\n\n' || v_files || ' files are attached: open this announcement in your inbox to download them.' end, 5000),
      null, new.id);
  end if;
  if tg_op = 'UPDATE' and old.status = 'published' and new.status = 'withdrawn' then
    delete from ntf.notifications where kind = 'announcement' and source_id = new.id;
  end if;
  return new;
end $$;
