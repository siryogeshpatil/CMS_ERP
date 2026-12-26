-- HRM: certificates and leave documents.
--
-- A qualification, research entry or development programme can carry one file as evidence (a
-- degree certificate, a paper's first page, an FDP certificate), uploaded by the staff member or by
-- HR. Changing the file of a verified entry clears its verification, as any other change does.
-- A leave request can carry one file too (a medical certificate), uploaded while it is pending or
-- approved; each leave type may say that leave longer than some number of days needs a document, so
-- approvers can see when one is missing. Files are PDF, PNG or JPEG, checked by their content and
-- kept with a SHA-256; the storage key stays out of the audit log.

do $$
declare
  t text;
begin
  foreach t in array array['hrm.qualifications', 'hrm.research', 'hrm.development', 'hrm.leave_requests'] loop
    execute format($f$
      alter table %s
        add column file_name text check (file_name is null or length(file_name) between 1 and 200),
        add column file_kind text check (file_kind is null or file_kind in ('pdf', 'png', 'jpg')),
        add column file_media_type text,
        add column file_size int check (file_size is null or file_size > 0),
        add column file_sha256 text check (file_sha256 is null or file_sha256 ~ '^[0-9a-f]{64}$'),
        add column file_storage_key text,
        add column file_uploaded_at timestamptz,
        add constraint file_all_or_none check (
          (file_storage_key is null) = (file_name is null) and (file_storage_key is null) = (file_sha256 is null)
          and (file_storage_key is null) = (file_size is null) and (file_storage_key is null) = (file_kind is null)
          and (file_storage_key is null) = (file_media_type is null) and (file_storage_key is null) = (file_uploaded_at is null))
    $f$, t);
    execute format('drop trigger audit on %s', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row(%L)', t, 'file_storage_key');
  end loop;
end $$;

alter table hrm.leave_types
  add column document_after_days numeric(5, 1) check (document_after_days is null or document_after_days between 0 and 365);

-- Attaches a file to a leave request, replacing any before, and returns the replaced storage key.
-- The API has checked that the caller may: the staff member for their own request, or HR.
create or replace function hrm.attach_leave_file(p_id uuid, p_self boolean, p_name text, p_kind text, p_media text, p_size int, p_sha text, p_key text)
returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r hrm.leave_requests;
  v_user uuid;
begin
  select * into r from hrm.leave_requests where id = p_id for update;
  if not found or not app.can_see(r.group_id, r.institution_id) then
    raise exception 'leave request not found' using errcode = 'P0002';
  end if;
  if p_self then
    select user_id into v_user from hrm.staff where id = r.staff_id;
    if v_user is distinct from app.current_user_id() then
      raise exception 'leave request not found' using errcode = 'P0002';
    end if;
  end if;
  if r.status not in ('pending', 'approved') then
    raise exception 'a document can be added only to pending or approved leave' using errcode = '55000';
  end if;
  update hrm.leave_requests
     set file_name = p_name, file_kind = p_kind, file_media_type = p_media, file_size = p_size, file_sha256 = p_sha,
         file_storage_key = p_key, file_uploaded_at = now()
   where id = p_id;
  return r.file_storage_key;
end $$;
revoke execute on function hrm.attach_leave_file(uuid, boolean, text, text, text, int, text, text) from public;
grant execute on function hrm.attach_leave_file(uuid, boolean, text, text, text, int, text, text) to ucmaqs_app;

-- The storage key of a leave request's file, for a caller who can see the request.
create or replace function hrm.leave_file(p_id uuid) returns table (storage_key text, media_type text, name text, staff_user uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select r.file_storage_key, r.file_media_type, r.file_name, s.user_id
    from hrm.leave_requests r join hrm.staff s on s.id = r.staff_id
   where r.id = p_id and app.can_see(r.group_id, r.institution_id) and r.file_storage_key is not null
$$;
revoke execute on function hrm.leave_file(uuid) from public;
grant execute on function hrm.leave_file(uuid) to ucmaqs_app;
