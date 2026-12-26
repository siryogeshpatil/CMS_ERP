-- ASG: files from the teacher (a question sheet, a data set, a reading).
--
-- The class teacher (or an administrator) attaches up to ten files to an assignment. Students on
-- the class roll download them from the portal once the assignment is published. Files are checked
-- by their contents and stored like students' work. Attachments can be added or removed until the
-- assignment is closed; every change is audited.

create table asg.assignment_files (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  assignment_id uuid not null references asg.assignments (id),
  file_id uuid not null unique references files.objects (id),
  created_at timestamptz not null default now(),
  created_by uuid
);
create index assignment_files_idx on asg.assignment_files (assignment_id, created_at);
create trigger audit after insert or delete on asg.assignment_files for each row execute function ops.audit_row();
alter table asg.assignment_files enable row level security;
create policy rw on asg.assignment_files for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select on asg.assignment_files to ucmaqs_app;

-- Stores the file's record and attaches it. The API checks that the caller manages the assignment.
create or replace function asg.attach(p_assignment uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
  v_id uuid;
begin
  select * into a from asg.assignments where id = p_assignment for update;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) then
    raise exception 'assignment not found' using errcode = 'P0002';
  end if;
  if a.status = 'closed' then
    raise exception 'this assignment is closed' using errcode = '55000';
  end if;
  if (select count(*) from asg.assignment_files where assignment_id = a.id) >= 10 then
    raise exception 'an assignment can have at most 10 files from the teacher' using errcode = '55000';
  end if;
  insert into files.objects (group_id, institution_id, uploaded_by, original_name, kind, media_type, size_bytes, sha256, storage_key)
  values (a.group_id, a.institution_id, app.current_user_id(), p_name, p_kind, p_media_type, p_size, p_sha256, p_key)
  returning id into v_id;
  insert into asg.assignment_files (group_id, institution_id, assignment_id, file_id, created_by)
  values (a.group_id, a.institution_id, a.id, v_id, app.current_user_id());
  return v_id;
end $$;
revoke execute on function asg.attach(uuid, text, text, text, bigint, text, text) from public;
grant execute on function asg.attach(uuid, text, text, text, bigint, text, text) to ucmaqs_app;

-- Takes a file off the assignment (the stored file is kept for the audit trail).
create or replace function asg.detach(p_assignment uuid, p_file uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
begin
  select * into a from asg.assignments where id = p_assignment;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) then
    raise exception 'assignment not found' using errcode = 'P0002';
  end if;
  if a.status = 'closed' then
    raise exception 'this assignment is closed' using errcode = '55000';
  end if;
  delete from asg.assignment_files where assignment_id = a.id and file_id = p_file;
  if not found then
    raise exception 'file not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function asg.detach(uuid, uuid) from public;
grant execute on function asg.detach(uuid, uuid) to ucmaqs_app;

-- The teacher's files on an assignment the student can see.
create or replace function portal.my_assignment_files(p_enrolment uuid, p_assignment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes) order by af.created_at)
      from asg.assignment_files af join files.objects f on f.id = af.file_id where af.assignment_id = a.id), '[]'::jsonb);
end $$;

create or replace function portal.my_assignment_file(p_enrolment uuid, p_assignment uuid, p_file uuid)
returns table (storage_key text, media_type text, original_name text, size_bytes bigint)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  return query
  select f.storage_key, f.media_type, f.original_name, f.size_bytes
    from asg.assignment_files af join files.objects f on f.id = af.file_id
   where af.assignment_id = a.id and af.file_id = p_file;
end $$;
revoke execute on function portal.my_assignment_files(uuid, uuid), portal.my_assignment_file(uuid, uuid, uuid) from public;
grant execute on function portal.my_assignment_files(uuid, uuid), portal.my_assignment_file(uuid, uuid, uuid) to ucmaqs_app;
