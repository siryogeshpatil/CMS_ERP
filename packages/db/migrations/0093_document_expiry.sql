-- STU: documents that expire. A document type can be marked as expiring (an income certificate
-- valid for a year, a domicile or caste validity certificate). The office gives the date it is
-- valid until when it verifies one. The student's record and the portal show when a document
-- runs out, or will within 30 days, and an expired one counts as missing: the student or the
-- office uploads a new one, which takes its place once uploaded.

alter table stu.document_types add column expires boolean not null default false;
grant insert (expires), update (expires) on stu.document_types to ucmaqs_app;
alter table stu.student_documents add column valid_until date;
grant update (valid_until) on stu.student_documents to ucmaqs_app;

-- Today at the institution.
create or replace function stu.today_at(p_inst uuid) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (now() at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'))::date
$$;
revoke execute on function stu.today_at(uuid) from public;
grant execute on function stu.today_at(uuid) to ucmaqs_app;

create or replace function stu.check_document() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t stu.document_types;
begin
  if tg_op = 'INSERT' then
    select * into t from stu.document_types where id = new.type_id;
    if not t.active then
      raise exception 'this document type is no longer in use' using errcode = '22023';
    end if;
    if not exists (select 1 from stu.enrolments e where e.student_id = new.student_id and e.institution_id = t.institution_id) then
      raise exception 'the student is not enrolled in this institution' using errcode = '22023';
    end if;
    if new.uploaded_via = 'student' and not t.student_upload then
      raise exception 'the office adds this document; students cannot upload it' using errcode = '42501';
    end if;
    if exists (select 1 from stu.student_documents x where x.student_id = new.student_id and x.type_id = t.id and x.status = 'accepted'
                  and (x.valid_until is null or x.valid_until >= stu.today_at(t.institution_id))) then
      raise exception 'this document is already verified' using errcode = '55000';
    end if;
    -- A new upload takes the place of one waiting, turned down or expired.
    update stu.student_documents set status = 'replaced', updated_by = new.created_by
     where student_id = new.student_id and type_id = t.id and status in ('uploaded', 'rejected', 'accepted');
    new.group_id := t.group_id;
    new.institution_id := t.institution_id;
    new.valid_until := null;
    if new.uploaded_via = 'admission' then
      new.status := 'accepted';
      new.decided_at := now();
    else
      new.status := 'uploaded';
      new.note := null; new.decided_by := null; new.decided_at := null;
      new.application_document_id := null;
    end if;
    return new;
  end if;
  if (new.student_id, new.type_id, new.storage_key, new.sha256) is distinct from (old.student_id, old.type_id, old.storage_key, old.sha256) then
    raise exception 'a document cannot change; upload a new one' using errcode = '55000';
  end if;
  if new.status = 'replaced' and old.status = 'accepted' then
    if old.valid_until is null or old.valid_until >= stu.today_at(old.institution_id) then
      raise exception 'this document is already verified' using errcode = '55000';
    end if;
    return new;
  end if;
  if new.status = old.status then
    if new.valid_until is distinct from old.valid_until then
      raise exception 'the validity date is set when the document is verified' using errcode = '55000';
    end if;
    return new;
  end if;
  if new.status = 'replaced' and old.status in ('uploaded', 'rejected') then
    return new;
  end if;
  if old.status <> 'uploaded' or new.status not in ('accepted', 'rejected') then
    raise exception 'a document cannot go from % to %', old.status, new.status using errcode = '55000';
  end if;
  if new.status = 'rejected' and new.note is null then
    raise exception 'give the reason for turning it down' using errcode = '22023';
  end if;
  select * into t from stu.document_types where id = new.type_id;
  if new.status = 'accepted' and t.expires and new.valid_until is null then
    raise exception 'give the date this document is valid until' using errcode = '22023';
  end if;
  if new.status = 'accepted' and not t.expires then
    new.valid_until := null;
  end if;
  if new.status = 'accepted' and new.valid_until < stu.today_at(new.institution_id) then
    raise exception 'this document has already expired; ask for a current one' using errcode = '22023';
  end if;
  if new.status = 'rejected' then
    new.valid_until := null;
  end if;
  new.decided_by := app.current_user_id();
  new.decided_at := now();
  return new;
end $$;

-- A student's documents at one institution: every active type, with its live file and when it runs out.
create or replace function stu.documents_json(p_student uuid, p_inst uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', t.id, 'typeCode', t.code, 'label', t.label, 'required', t.required, 'studentUpload', t.student_upload, 'expires', t.expires,
           'file', case when d.id is not null then jsonb_build_object(
             'id', d.id, 'version', d.version, 'name', d.original_name, 'sizeBytes', d.size_bytes, 'status', d.status, 'note', d.note,
             'uploadedAt', d.created_at, 'uploadedVia', d.uploaded_via, 'decidedAt', d.decided_at, 'validUntil', d.valid_until,
             'expired', d.status = 'accepted' and d.valid_until < stu.today_at(p_inst),
             'expiresSoon', d.status = 'accepted' and d.valid_until between stu.today_at(p_inst) and stu.today_at(p_inst) + 30) end)
         order by t.required desc, t.label), '[]')
    from stu.document_types t
    left join stu.student_documents d on d.type_id = t.id and d.student_id = p_student and d.status <> 'replaced'
   where t.institution_id = p_inst and (t.active or d.id is not null)
$$;
