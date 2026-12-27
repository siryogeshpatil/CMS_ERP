-- GRV with HRM: staff attach files to their own grievances too (a photo, a letter), up to five
-- while it is being handled, exactly as students do. A file still carries no uploader.

create or replace function grv.staff_grievance_add_file(
  p_staff uuid, p_id uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.staff_grievance_for(p_staff, p_id);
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

create or replace function grv.my_staff_grievance_files(p_staff uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.staff_grievance_for(p_staff, p_id);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes, 'at', f.created_at)
                                    order by f.created_at)
                     from grv.files f where f.grievance_id = g.id), '[]'::jsonb);
end $$;

create or replace function grv.my_staff_grievance_file(p_staff uuid, p_id uuid, p_file uuid)
returns table (storage_key text, media_type text, original_name text, size_bytes bigint)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.staff_grievance_for(p_staff, p_id);
begin
  return query select f.storage_key, f.media_type, f.original_name, f.size_bytes from grv.files f where f.grievance_id = g.id and f.id = p_file;
end $$;

revoke execute on function grv.staff_grievance_add_file(uuid, uuid, text, text, text, bigint, text, text), grv.my_staff_grievance_files(uuid, uuid),
  grv.my_staff_grievance_file(uuid, uuid, uuid) from public;
grant execute on function grv.staff_grievance_add_file(uuid, uuid, text, text, text, bigint, text, text), grv.my_staff_grievance_files(uuid, uuid),
  grv.my_staff_grievance_file(uuid, uuid, uuid) to ucmaqs_app;
