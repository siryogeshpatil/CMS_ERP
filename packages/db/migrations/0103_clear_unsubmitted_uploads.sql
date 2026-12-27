-- ASG: clearing out uploads never handed in. A student uploads files first and hands them in
-- after; a file uploaded but never handed in, or dropped when the work was handed in again, used to
-- stay stored for ever. Once the assignment can no longer take work (its hand-in time, late window
-- included, has passed, or it is closed), such files are deleted: the record here and the stored
-- bytes, which the API removes with the keys this returns. Files handed in, the teacher's own
-- attachments and accreditation evidence are never touched. Each clearing is in the audit log.

-- Which assignment a student's upload was for, so the clearing knows when its window is over.
alter table files.objects add column for_assignment uuid references asg.assignments (id);
create index objects_loose_idx on files.objects (for_assignment) where for_assignment is not null;

create or replace function portal.add_file(
  p_enrolment uuid, p_assignment uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a asg.assignments;
  v_id uuid;
begin
  a := portal.assignment_for(p_enrolment, p_assignment);
  perform portal.hand_in_window(a, p_enrolment);
  if a.max_files = 0 then
    raise exception 'this assignment does not take files' using errcode = '55000';
  end if;
  if not p_kind = any (a.file_kinds) then
    raise exception 'this assignment takes only these file types: %', array_to_string(a.file_kinds, ', ') using errcode = '55000';
  end if;
  if p_size > a.max_file_mb::bigint * 1024 * 1024 then
    raise exception 'files for this assignment can be at most % MB', a.max_file_mb using errcode = '55000';
  end if;
  insert into files.objects (group_id, institution_id, uploaded_by, original_name, kind, media_type, size_bytes, sha256, storage_key, for_assignment)
  values (a.group_id, a.institution_id, app.current_user_id(), p_name, p_kind, p_media_type, p_size, p_sha256, p_key, a.id)
  returning id into v_id;
  return v_id;
end $$;

-- Files dropped from the record are audited like any other change.
create trigger audit_delete after delete on files.objects for each row execute function ops.audit_row();

-- Deletes student uploads never handed in whose assignment can no longer take work, and returns
-- their storage keys for the API to remove. Uploads from before this migration (no assignment
-- recorded) are cleared once they are 30 days old.
create or replace function asg.clear_unsubmitted_uploads() returns table (storage_key text)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r record;
begin
  for r in
    select f.institution_id, f.group_id, count(*)::int as n, sum(f.size_bytes)::bigint as bytes
      from files.objects f
      left join asg.assignments a on a.id = f.for_assignment
     where asg.upload_is_loose(f.id, a.status, a.due_at, a.late_until, f.for_assignment, f.created_at)
     group by f.institution_id, f.group_id
  loop
    perform ops.log_event('asg.unsubmitted_uploads_cleared', 'org.institutions', r.institution_id,
                          jsonb_build_object('files', r.n, 'bytes', r.bytes), null);
  end loop;
  return query
    delete from files.objects f
     using (select o.id from files.objects o left join asg.assignments a on a.id = o.for_assignment
             where asg.upload_is_loose(o.id, a.status, a.due_at, a.late_until, o.for_assignment, o.created_at)) x
     where f.id = x.id
    returning f.storage_key;
end $$;
revoke execute on function asg.clear_unsubmitted_uploads() from public;
grant execute on function asg.clear_unsubmitted_uploads() to ucmaqs_app;

create or replace function asg.upload_is_loose(p_id uuid, p_status asg.assignment_status, p_due timestamptz, p_late timestamptz, p_for uuid, p_created timestamptz)
returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select not exists (select 1 from asg.submission_files where file_id = p_id)
     and not exists (select 1 from asg.assignment_files where file_id = p_id)
     and not exists (select 1 from qa.evidence where file_id = p_id)
     and case when p_for is not null then p_status <> 'published' or now() > coalesce(p_late, p_due)
              else p_created < now() - interval '30 days' end
$$;
revoke execute on function asg.upload_is_loose(uuid, asg.assignment_status, timestamptz, timestamptz, uuid, timestamptz) from public;
