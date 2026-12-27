-- PRV with ADM: applicants are data principals too. With the application number and tracking link
-- (they have no account), an applicant asks for a copy of the personal data the institution holds
-- about their application, a correction, erasure, a nominee, or raises a privacy grievance. The same
-- officers handle it with the same deadline. Decisions are shown on the tracking page. Nothing about
-- an application is erased automatically: the officer records what was removed or why it was kept.

alter table prv.requests alter column requester_id drop not null;
alter table prv.requests add column application_id uuid references adm.applications (id);
alter table prv.requests drop constraint requests_one_person;
alter table prv.requests add constraint requests_one_person check (
  (student_id is not null and enrolment_id is not null and staff_id is null and application_id is null)
  or (student_id is null and enrolment_id is null and staff_id is not null and application_id is null)
  or (student_id is null and enrolment_id is null and staff_id is null and application_id is not null));
alter table prv.requests add constraint requests_applicant_not_erased check (application_id is null or erased = '{}');
-- Only an applicant (who has no account) makes a request without a requester.
alter table prv.requests add constraint requests_requester check ((requester_id is null) = (application_id is not null));
create index requests_application on prv.requests (application_id, created_at desc) where application_id is not null;

create or replace function prv.check_request() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if old.status <> 'open' then
    raise exception 'this request is already decided' using errcode = '55000';
  end if;
  if (new.kind, new.details, new.student_id, new.enrolment_id, new.staff_id, new.application_id, new.requester_id, new.due_at, new.institution_id)
     is distinct from (old.kind, old.details, old.student_id, old.enrolment_id, old.staff_id, old.application_id, old.requester_id, old.due_at, old.institution_id) then
    raise exception 'a request cannot be rewritten' using errcode = '55000';
  end if;
  return new;
end $$;

-- Tells the person about a decision; staff are sent to My HR, students to the portal. Applicants
-- have no account: they see the decision on the tracking page.
create or replace function prv.tell_student(p_request uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests where id = p_request and status <> 'open' and app.can_see(group_id, institution_id);
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if r.requester_id is null then
    return;
  end if;
  perform ntf.send(array[r.requester_id], r.group_id, r.institution_id, 'privacy.decision',
                   prv.kind_label(r.kind) || ': ' || case r.status when 'completed' then 'completed' else 'declined' end,
                   r.resolution, case when r.staff_id is null then '/portal/privacy' else '/my-hr/privacy' end, null);
end $$;

update ntf.event_types set label = 'New privacy request from a student, member of staff or applicant' where kind = 'privacy.request';

-- The institution's privacy contact and deadline, and the applicant's requests.
create or replace function prv.applicant_privacy(p_no text, p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications;
begin
  select * into a from adm.applications where id = adm.public_application(p_no, p_token_hash);
  if a.id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'institutionName', (select name from org.institutions where id = a.institution_id),
    'settings', (select jsonb_build_object('officerName', p.officer_name, 'officerEmail', p.officer_email, 'officerPhone', p.officer_phone,
                                           'responseDays', p.response_days, 'noticeUrl', p.notice_url)
                   from prv.settings p where p.institution_id = a.institution_id),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'details', r.details, 'status', r.status,
                                                             'dueAt', r.due_at, 'resolution', r.resolution, 'createdAt', r.created_at,
                                                             'decidedAt', r.decided_at, 'canDownload', r.kind = 'access' and r.status = 'completed')
                                          order by r.created_at desc)
                            from prv.requests r where r.application_id = a.id), '[]'));
end $$;
revoke execute on function prv.applicant_privacy(text, text) from public;
grant execute on function prv.applicant_privacy(text, text) to ucmaqs_app;

create or replace function prv.applicant_request(p_no text, p_token_hash text, p_kind prv.request_kind, p_details text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications;
  s prv.settings;
  v_id uuid;
begin
  select * into a from adm.applications where id = adm.public_application(p_no, p_token_hash);
  if a.id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  select * into s from prv.settings where institution_id = a.institution_id;
  if not found then
    raise exception 'the college has not set up its privacy contact yet; please write to the admissions office' using errcode = '55000';
  end if;
  if exists (select 1 from prv.requests where application_id = a.id and kind = p_kind and status = 'open') then
    raise exception 'you already have an open request of this kind' using errcode = '55000';
  end if;
  if (select count(*) from prv.requests where application_id = a.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'you have made several requests today; please wait before making another' using errcode = '55000';
  end if;
  insert into prv.requests (group_id, institution_id, application_id, requester_id, kind, details, due_at)
  values (a.group_id, a.institution_id, a.id, null, p_kind, p_details, now() + make_interval(days => s.response_days))
  returning id into v_id;
  perform ntf.send(prv.handlers(a.institution_id), a.group_id, a.institution_id, 'privacy.request',
                   'Privacy request from an applicant: ' || prv.kind_label(p_kind),
                   'Respond by ' || ntf.local_time(a.institution_id, now() + make_interval(days => s.response_days)),
                   '/privacy-requests/' || v_id, null);
  return v_id;
end $$;
revoke execute on function prv.applicant_request(text, text, prv.request_kind, text) from public;
grant execute on function prv.applicant_request(text, text, prv.request_kind, text) to ucmaqs_app;

-- A copy of the personal data an institution holds about an application. Aadhaar: last four digits only.
create or replace function prv.applicant_personal_data(p_application uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'institution', (select name from org.institutions where id = a.institution_id),
    'application', jsonb_build_object('applicationNo', a.application_no, 'cycle', (select name from adm.cycles where id = a.cycle_id),
                                      'firstName', a.first_name, 'middleName', a.middle_name, 'lastName', a.last_name,
                                      'dateOfBirth', a.date_of_birth, 'gender', a.gender,
                                      'category', (select name from stu.reservation_categories where id = a.category_id),
                                      'email', a.email, 'mobile', a.mobile,
                                      'aadhaar', case when a.aadhaar_last4 is null then null else 'XXXX XXXX ' || a.aadhaar_last4 end,
                                      'details', a.inputs, 'status', a.status, 'statusNote', a.status_note,
                                      'meritScore', a.merit_score, 'meritRank', a.merit_rank, 'submittedAt', a.created_at),
    'consent', jsonb_build_object('givenBy', a.consent_given_by, 'guardianName', a.consent_guardian_name, 'noticeVersion', a.consent_notice_version),
    'documents', coalesce((select jsonb_agg(jsonb_build_object('code', d.code, 'name', d.original_name, 'status', d.status, 'note', d.note,
                                                               'uploadedAt', d.created_at) order by d.created_at)
                             from adm.application_documents d where d.application_id = a.id), '[]'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('status', h.to_status, 'reason', h.reason, 'at', h.changed_at) order by h.changed_at)
                           from adm.application_history h where h.application_id = a.id), '[]'),
    'admissionFee', (select jsonb_build_object('number', i.number, 'amount', i.total, 'paid', i.paid, 'dueDate', i.due_date)
                       from fin.invoices i where i.id = a.fee_invoice_id),
    'privacyRequests', coalesce((select jsonb_agg(jsonb_build_object('kind', q.kind, 'status', q.status, 'createdAt', q.created_at,
                                                                     'decidedAt', q.decided_at, 'resolution', q.resolution) order by q.created_at)
                                   from prv.requests q where q.application_id = a.id), '[]'),
    'note', 'This is the personal data this institution holds about your application in UCMAQS. The uploaded files themselves can be '
            || 'downloaded from the tracking page. Write to the privacy contact for anything else.')
    from adm.applications a where a.id = p_application
$$;
revoke execute on function prv.applicant_personal_data(uuid) from public;

create or replace function prv.applicant_data(p_no text, p_token_hash text, p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests
   where id = p_request and application_id = adm.public_application(p_no, p_token_hash) and kind = 'access' and status = 'completed';
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  return prv.applicant_personal_data(r.application_id);
end $$;
revoke execute on function prv.applicant_data(text, text, uuid) from public;
grant execute on function prv.applicant_data(text, text, uuid) to ucmaqs_app;

-- The officer's preview, now for applicants as well.
create or replace function prv.request_data(p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests where id = p_request and app.can_see(group_id, institution_id);
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if r.staff_id is not null then
    return prv.staff_personal_data(r.staff_id);
  end if;
  if r.application_id is not null then
    return prv.applicant_personal_data(r.application_id);
  end if;
  return prv.personal_data(r.student_id, r.institution_id);
end $$;
