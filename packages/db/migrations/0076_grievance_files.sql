-- GRV: files with a grievance (a photo, a fee receipt, a letter).
--
-- The student attaches up to five files while the grievance is being handled. Staff who can see
-- the grievance download them. A file carries no uploader, so a confidential grievance stays
-- confidential: like the grievance itself, staff never learn from a file who raised it. Each file
-- also appears in the grievance's trail as the student's own entry.

create table grv.files (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  grievance_id uuid not null references grv.grievances (id),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null check (kind ~ '^[a-z0-9]{2,8}$'),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  created_at timestamptz not null default now()
);
create index files_grievance_idx on grv.files (grievance_id, created_at);
create trigger audit after insert or delete on grv.files for each row execute function ops.audit_row();
alter table grv.files enable row level security;
create policy read on grv.files for select using (app.can_see(group_id, institution_id));
grant select on grv.files to ucmaqs_app;

create or replace function portal.grievance_add_file(
  p_enrolment uuid, p_id uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := portal.grievance_for(p_enrolment, p_id);
  v_id uuid;
begin
  if g.status not in ('open', 'in_progress') then
    raise exception 'files can be added while the grievance is being handled' using errcode = '55000';
  end if;
  if (select count(*) from grv.files where grievance_id = g.id) >= 5 then
    raise exception 'a grievance can have at most 5 files' using errcode = '55000';
  end if;
  insert into grv.files (group_id, institution_id, grievance_id, original_name, kind, media_type, size_bytes, sha256, storage_key)
  values (g.group_id, g.institution_id, g.id, p_name, p_kind, p_media_type, p_size, p_sha256, p_key)
  returning id into v_id;
  perform grv.log(g, 'comment', 'student', null, null, null, 'Attached a file: ' || p_name, false);
  update grv.grievances set updated_at = now() where id = g.id;
  return v_id;
end $$;

create or replace function portal.my_grievance_files(p_enrolment uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := portal.grievance_for(p_enrolment, p_id);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes, 'at', f.created_at)
                                    order by f.created_at)
                     from grv.files f where f.grievance_id = g.id), '[]'::jsonb);
end $$;

create or replace function portal.my_grievance_file(p_enrolment uuid, p_id uuid, p_file uuid)
returns table (storage_key text, media_type text, original_name text, size_bytes bigint)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := portal.grievance_for(p_enrolment, p_id);
begin
  return query select f.storage_key, f.media_type, f.original_name, f.size_bytes from grv.files f where f.grievance_id = g.id and f.id = p_file;
end $$;

revoke execute on function portal.grievance_add_file(uuid, uuid, text, text, text, bigint, text, text), portal.my_grievance_files(uuid, uuid),
  portal.my_grievance_file(uuid, uuid, uuid) from public;
grant execute on function portal.grievance_add_file(uuid, uuid, text, text, text, bigint, text, text), portal.my_grievance_files(uuid, uuid),
  portal.my_grievance_file(uuid, uuid, uuid) to ucmaqs_app;
