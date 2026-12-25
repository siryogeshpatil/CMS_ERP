-- STU: documents kept on a student's record.
--
-- Each institution lists the document types it keeps (a transfer certificate, a caste or income
-- certificate, a gap affidavit), marks which are required of every student, and which students may
-- upload themselves on the portal. The office uploads files too, and verifies or turns down each
-- one with a reason; a turned-down or unverified file can be replaced, a verified one cannot. When
-- an admission application becomes an enrolment, the documents the admissions office accepted
-- carry over to the record under the type with the same code, already verified.
--
-- Documents are held by the institution: another college of the group does not see them, even
-- for a student it also enrols. Files are checked by their content and kept with a SHA-256.

create table stu.document_types (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  label text not null check (length(label) between 2 and 100),
  required boolean not null default false,
  student_upload boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on stu.document_types for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.document_types for each row execute function ops.audit_row();
alter table stu.document_types enable row level security;
create policy rw on stu.document_types for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, code, label, required, student_upload, active, created_by, updated_by),
      update (label, required, student_upload, active, updated_by) on stu.document_types to ucmaqs_app;

create table stu.student_documents (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  student_id uuid not null,
  type_id uuid not null references stu.document_types (id),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null,
  media_type text not null,
  size_bytes int not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null,
  uploaded_via text not null check (uploaded_via in ('student', 'office', 'admission')),
  application_document_id uuid references adm.application_documents (id),
  status adm.document_status not null default 'uploaded',
  note text check (note is null or length(note) between 3 and 500),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (status <> 'rejected' or note is not null),
  foreign key (student_id, group_id) references stu.students (id, group_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create unique index student_documents_live on stu.student_documents (student_id, type_id) where status <> 'replaced';
create index student_documents_inst on stu.student_documents (institution_id, status);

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
    if exists (select 1 from stu.student_documents x where x.student_id = new.student_id and x.type_id = t.id and x.status = 'accepted') then
      raise exception 'this document is already verified' using errcode = '55000';
    end if;
    update stu.student_documents set status = 'replaced', updated_by = new.created_by
     where student_id = new.student_id and type_id = t.id and status in ('uploaded', 'rejected');
    new.group_id := t.group_id;
    new.institution_id := t.institution_id;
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
  if new.status = old.status then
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
  new.decided_by := app.current_user_id();
  new.decided_at := now();
  return new;
end $$;
create trigger check_row before insert or update on stu.student_documents for each row execute function stu.check_document();
create trigger touch before update on stu.student_documents for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.student_documents for each row execute function ops.audit_row('storage_key');
alter table stu.student_documents enable row level security;
create policy rw on stu.student_documents for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, student_id, type_id, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_via, created_by, updated_by),
      update (status, note, updated_by) on stu.student_documents to ucmaqs_app;

-- A student's documents at one institution: every active type, with its live file.
create or replace function stu.documents_json(p_student uuid, p_inst uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', t.id, 'typeCode', t.code, 'label', t.label, 'required', t.required, 'studentUpload', t.student_upload,
           'file', case when d.id is not null then jsonb_build_object(
             'id', d.id, 'version', d.version, 'name', d.original_name, 'sizeBytes', d.size_bytes, 'status', d.status, 'note', d.note,
             'uploadedAt', d.created_at, 'uploadedVia', d.uploaded_via, 'decidedAt', d.decided_at) end)
         order by t.required desc, t.label), '[]')
    from stu.document_types t
    left join stu.student_documents d on d.type_id = t.id and d.student_id = p_student and d.status <> 'replaced'
   where t.institution_id = p_inst and (t.active or d.id is not null)
$$;
revoke execute on function stu.documents_json(uuid, uuid) from public;
grant execute on function stu.documents_json(uuid, uuid) to ucmaqs_app;

-- Accepted admission documents carry over when the application becomes an enrolment, and when a
-- document type is added later, for students already enrolled through admissions.
create or replace function adm.carry_documents(p_application uuid, p_type uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  insert into stu.student_documents (group_id, institution_id, student_id, type_id, original_name, kind, media_type, size_bytes, sha256, storage_key,
                                     uploaded_via, application_document_id, decided_by, created_by, updated_by)
  select t.group_id, t.institution_id, e.student_id, t.id, d.original_name, d.kind, d.media_type, d.size_bytes, d.sha256, d.storage_key,
         'admission', d.id, d.decided_by, app.current_user_id(), app.current_user_id()
    from adm.applications a
    join stu.enrolments e on e.id = a.enrolment_id
    join adm.application_documents d on d.application_id = a.id and d.status = 'accepted'
    join stu.document_types t on t.institution_id = d.institution_id and t.code = d.code and t.active
   where (p_application is null or a.id = p_application)
     and (p_type is null or t.id = p_type)
     and not exists (select 1 from stu.student_documents x where x.student_id = e.student_id and x.type_id = t.id and x.status <> 'replaced')
$$;
revoke execute on function adm.carry_documents(uuid, uuid) from public;

create or replace function adm.carry_on_enrol() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.enrolment_id is not null and old.enrolment_id is null then
    perform adm.carry_documents(new.id, null);
  end if;
  return new;
end $$;
create trigger carry_documents after update of enrolment_id on adm.applications for each row execute function adm.carry_on_enrol();

create or replace function stu.carry_on_new_type() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.active and (tg_op = 'INSERT' or not old.active) then
    perform adm.carry_documents(null, new.id);
  end if;
  return new;
end $$;
create trigger carry_documents after insert or update of active on stu.document_types for each row execute function stu.carry_on_new_type();

-- The student's own documents, through the portal.
create or replace function portal.my_documents(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return stu.documents_json(e.student_id, e.institution_id);
end $$;

create or replace function portal.add_document(p_enrolment uuid, p_type uuid, p_name text, p_kind text, p_media text, p_size int, p_sha text, p_key text)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  if not exists (select 1 from stu.document_types t where t.id = p_type and t.institution_id = e.institution_id) then
    raise exception 'document type not found' using errcode = 'P0002';
  end if;
  insert into stu.student_documents (group_id, institution_id, student_id, type_id, original_name, kind, media_type, size_bytes, sha256, storage_key,
                                     uploaded_via, created_by, updated_by)
  values (e.group_id, e.institution_id, e.student_id, p_type, p_name, p_kind, p_media, p_size, p_sha, p_key, 'student', app.current_user_id(), app.current_user_id());
end $$;

create or replace function portal.document_file(p_enrolment uuid, p_document uuid)
returns table (storage_key text, media_type text, original_name text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return query select d.storage_key, d.media_type, d.original_name from stu.student_documents d
                where d.id = p_document and d.student_id = e.student_id and d.institution_id = e.institution_id;
end $$;

revoke execute on function portal.my_documents(uuid), portal.add_document(uuid, uuid, text, text, text, int, text, text), portal.document_file(uuid, uuid) from public;
grant execute on function portal.my_documents(uuid), portal.add_document(uuid, uuid, text, text, text, int, text, text), portal.document_file(uuid, uuid) to ucmaqs_app;

-- Documents are personal data: viewing them is its own permission, apart from the student record.
insert into iam.permissions (code, module, description, requires_mfa) values
  ('stu.document.view', 'stu', 'View and download the documents on student records', false),
  ('stu.document.manage', 'stu', 'Set the document types kept, upload documents, and verify or turn them down', false);

with grants (role_code, perms) as (values
  ('super_admin', array['stu.document.view', 'stu.document.manage']),
  ('group_admin', array['stu.document.view', 'stu.document.manage']),
  ('institution_admin', array['stu.document.view', 'stu.document.manage']),
  ('admission_officer', array['stu.document.view', 'stu.document.manage']),
  ('principal', array['stu.document.view']),
  ('student_support', array['stu.document.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
