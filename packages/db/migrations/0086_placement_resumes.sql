-- PLC-01: student resumes. A student keeps up to three resumes (PDF or Word, checked by their
-- contents) in the portal, and picks one when applying to a drive, or changes it while the
-- application is waiting. DPDP: applying with a resume adds it to what the student agrees to share
-- with the employer, and the placement office sees a resume only through an application to one of
-- its drives. A removed resume stays readable through applications that already carry it.

create table plc.resumes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  label text not null check (length(label) between 2 and 80),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null check (kind in ('pdf', 'docx')),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  uploaded_by uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
alter table plc.applications add column resume_id uuid references plc.resumes (id);
create index resumes_enrolment_idx on plc.resumes (enrolment_id) where removed_at is null;
create trigger audit after insert or update or delete on plc.resumes for each row execute function ops.audit_row();
alter table plc.resumes enable row level security;
-- Staff see a resume only when it is on an application they can see.
create policy read on plc.resumes for select
  using (exists (select 1 from plc.applications a where a.resume_id = resumes.id and app.can_see(a.group_id, a.institution_id)));
grant select on plc.resumes to ucmaqs_app;


create or replace function portal.add_resume(p_enrolment uuid, p_label text, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  if p_kind not in ('pdf', 'docx') then
    raise exception 'a resume must be a PDF or a Word file' using errcode = '22023';
  end if;
  if (select count(*) from plc.resumes where enrolment_id = p_enrolment and removed_at is null) >= 3 then
    raise exception 'you can keep at most 3 resumes; remove one first' using errcode = '55000';
  end if;
  insert into plc.resumes (group_id, institution_id, enrolment_id, label, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_by)
  values (e.group_id, e.institution_id, p_enrolment, btrim(p_label), p_name, p_kind, p_media_type, p_size, p_sha256, p_key, app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function portal.add_resume(uuid, text, text, text, text, bigint, text, text) from public;
grant execute on function portal.add_resume(uuid, text, text, text, text, bigint, text, text) to ucmaqs_app;

create or replace function portal.remove_resume(p_enrolment uuid, p_resume uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  update plc.resumes set removed_at = now() where id = p_resume and enrolment_id = p_enrolment and removed_at is null;
  if not found then
    raise exception 'resume not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function portal.remove_resume(uuid, uuid) from public;
grant execute on function portal.remove_resume(uuid, uuid) to ucmaqs_app;

-- The student's resumes, and which one each application carries.
create or replace function portal.my_resumes(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return jsonb_build_object(
    'resumes', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'label', r.label, 'name', r.original_name, 'kind', r.kind, 'sizeBytes', r.size_bytes, 'uploadedAt', r.created_at)
                       order by r.created_at desc)
        from plc.resumes r where r.enrolment_id = p_enrolment and r.removed_at is null), '[]'::jsonb),
    'applications', coalesce((
      select jsonb_object_agg(a.id, jsonb_build_object('resumeId', r.id, 'label', r.label))
        from plc.applications a join plc.resumes r on r.id = a.resume_id where a.enrolment_id = p_enrolment), '{}'::jsonb));
end $$;
revoke execute on function portal.my_resumes(uuid) from public;
grant execute on function portal.my_resumes(uuid) to ucmaqs_app;

-- One of the student's own resumes, to download.
create or replace function portal.my_resume_file(p_enrolment uuid, p_resume uuid)
returns table (storage_key text, media_type text, original_name text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query select r.storage_key, r.media_type, r.original_name from plc.resumes r where r.id = p_resume and r.enrolment_id = p_enrolment;
end $$;
revoke execute on function portal.my_resume_file(uuid, uuid) from public;
grant execute on function portal.my_resume_file(uuid, uuid) to ucmaqs_app;

create or replace function plc.check_resume(p_enrolment uuid, p_resume uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if p_resume is not null and not exists (select 1 from plc.resumes where id = p_resume and enrolment_id = p_enrolment and removed_at is null) then
    raise exception 'resume not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function plc.check_resume(uuid, uuid) from public;

drop function portal.placement_apply(uuid, uuid, boolean);
create function portal.placement_apply(p_enrolment uuid, p_drive uuid, p_consent boolean, p_resume uuid default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  e stu.enrolments;
  v jsonb;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into d from plc.drives where id = p_drive and institution_id = e.institution_id and status <> 'draft' for share;
  if d.id is null then
    raise exception 'drive not found' using errcode = 'P0002';
  end if;
  if d.status <> 'open' or now() not between d.apply_from and d.apply_until then
    raise exception 'applications for this drive are not open' using errcode = '55000';
  end if;
  if not coalesce(p_consent, false) then
    raise exception 'agree to share your details with the employer to apply' using errcode = '22023';
  end if;
  perform plc.check_resume(p_enrolment, p_resume);
  v := plc.eligibility(d.id, p_enrolment);
  if not (v ->> 'eligible')::boolean then
    raise exception 'you are not eligible: %', (select string_agg(x, '; ') from jsonb_array_elements_text(v -> 'reasons') x) using errcode = '55000';
  end if;
  insert into plc.applications (group_id, institution_id, drive_id, enrolment_id, cgpa, backlogs, secondary_pct, higher_secondary_pct, consent_text, resume_id, updated_by)
  values (d.group_id, d.institution_id, d.id, p_enrolment, (v ->> 'cgpa')::numeric, (v ->> 'backlogs')::int, (v ->> 'secondaryPct')::numeric,
          (v ->> 'higherSecondaryPct')::numeric,
          'I agree that the placement office may share my name, enrolment number, programme, email, mobile, CGPA, backlogs and Class 10 and 12 percentages'
            || case when p_resume is not null then ' and my resume' else '' end || ' with '
            || (select name from plc.employers where id = d.employer_id) || ' for this drive.',
          p_resume, app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function portal.placement_apply(uuid, uuid, boolean, uuid) from public;
grant execute on function portal.placement_apply(uuid, uuid, boolean, uuid) to ucmaqs_app;

-- Changing the resume on an application that is still waiting; sharing it is agreed again.
create or replace function portal.placement_set_resume(p_enrolment uuid, p_application uuid, p_resume uuid, p_consent boolean) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a plc.applications;
begin
  perform portal.assert_mine(p_enrolment);
  select * into a from plc.applications where id = p_application and enrolment_id = p_enrolment for update;
  if a.id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  if a.status not in ('applied', 'in_process') then
    raise exception 'this application is %; its resume can no longer change', a.status using errcode = '55000';
  end if;
  if p_resume is not null and not coalesce(p_consent, false) then
    raise exception 'agree to share your resume with the employer' using errcode = '22023';
  end if;
  perform plc.check_resume(p_enrolment, p_resume);
  update plc.applications set resume_id = p_resume, updated_by = app.current_user_id(),
         consent_text = case when p_resume is not null and consent_text not like '% and my resume %'
                             then replace(consent_text, ' percentages with ', ' percentages and my resume with ') else consent_text end
   where id = a.id;
end $$;
revoke execute on function portal.placement_set_resume(uuid, uuid, uuid, boolean) from public;
grant execute on function portal.placement_set_resume(uuid, uuid, uuid, boolean) to ucmaqs_app;
