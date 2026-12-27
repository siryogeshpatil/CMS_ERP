-- PRV with HRM: staff are data principals too. A member of staff asks, from My HR, for a copy of
-- the personal data their institution holds about them, a correction, erasure, a nominee, or raises
-- a privacy grievance. The same officers handle it with the same deadline. Nothing about staff is
-- erased automatically: employment, payroll and statutory records must be kept, so the officer
-- records in the resolution what was removed or why it was kept.

alter table prv.requests alter column student_id drop not null;
alter table prv.requests alter column enrolment_id drop not null;
alter table prv.requests add column staff_id uuid references hrm.staff (id);
alter table prv.requests add constraint requests_one_person check (
  (student_id is not null and enrolment_id is not null and staff_id is null)
  or (student_id is null and enrolment_id is null and staff_id is not null));
alter table prv.requests add constraint requests_staff_not_erased check (staff_id is null or erased = '{}');
create index requests_staff on prv.requests (staff_id, created_at desc) where staff_id is not null;

create or replace function prv.check_request() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if old.status <> 'open' then
    raise exception 'this request is already decided' using errcode = '55000';
  end if;
  if (new.kind, new.details, new.student_id, new.enrolment_id, new.staff_id, new.requester_id, new.due_at, new.institution_id)
     is distinct from (old.kind, old.details, old.student_id, old.enrolment_id, old.staff_id, old.requester_id, old.due_at, old.institution_id) then
    raise exception 'a request cannot be rewritten' using errcode = '55000';
  end if;
  return new;
end $$;

-- Tells the person about a decision; staff are sent to My HR, students to the portal.
create or replace function prv.tell_student(p_request uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests where id = p_request and status <> 'open' and app.can_see(group_id, institution_id);
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  perform ntf.send(array[r.requester_id], r.group_id, r.institution_id, 'privacy.decision',
                   prv.kind_label(r.kind) || ': ' || case r.status when 'completed' then 'completed' else 'declined' end,
                   r.resolution, case when r.staff_id is null then '/portal/privacy' else '/my-hr/privacy' end, null);
end $$;

update ntf.event_types set label = 'New privacy request from a student or member of staff' where kind = 'privacy.request';
update ntf.event_types set recipients = 'The student or member of staff' where kind = 'privacy.decision';

-- The member of staff's own staff record, or not found.
create or replace function prv.my_staff(p_staff uuid) returns hrm.staff
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff;
begin
  select * into s from hrm.staff where id = p_staff and user_id = app.current_user_id();
  if s.id is null then
    raise exception 'staff record not found' using errcode = 'P0002';
  end if;
  return s;
end $$;
revoke execute on function prv.my_staff(uuid) from public;

-- The institution's privacy contact and deadline, and the member of staff's requests there.
create or replace function prv.my_staff_privacy(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
begin
  return jsonb_build_object(
    'institutionName', (select name from org.institutions where id = s.institution_id),
    'settings', (select jsonb_build_object('officerName', p.officer_name, 'officerEmail', p.officer_email, 'officerPhone', p.officer_phone,
                                           'responseDays', p.response_days, 'noticeUrl', p.notice_url)
                   from prv.settings p where p.institution_id = s.institution_id),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'details', r.details, 'status', r.status,
                                                             'dueAt', r.due_at, 'resolution', r.resolution, 'createdAt', r.created_at,
                                                             'decidedAt', r.decided_at, 'canDownload', r.kind = 'access' and r.status = 'completed')
                                          order by r.created_at desc)
                            from prv.requests r where r.staff_id = s.id), '[]'));
end $$;
revoke execute on function prv.my_staff_privacy(uuid) from public;
grant execute on function prv.my_staff_privacy(uuid) to ucmaqs_app;

create or replace function prv.staff_request(p_staff uuid, p_kind prv.request_kind, p_details text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  st hrm.staff := prv.my_staff(p_staff);
  s prv.settings;
  v_id uuid;
begin
  select * into s from prv.settings where institution_id = st.institution_id;
  if not found then
    raise exception 'your college has not set up its privacy contact yet; please write to the college office' using errcode = '55000';
  end if;
  if exists (select 1 from prv.requests where staff_id = st.id and kind = p_kind and status = 'open') then
    raise exception 'you already have an open request of this kind' using errcode = '55000';
  end if;
  if (select count(*) from prv.requests where staff_id = st.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'you have made several requests today; please wait before making another' using errcode = '55000';
  end if;
  insert into prv.requests (group_id, institution_id, staff_id, requester_id, kind, details, due_at, created_by, updated_by)
  values (st.group_id, st.institution_id, st.id, app.current_user_id(), p_kind, p_details,
          now() + make_interval(days => s.response_days), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  perform ntf.send(array(select unnest(prv.handlers(st.institution_id)) except select app.current_user_id()), st.group_id, st.institution_id, 'privacy.request',
                   'Privacy request from staff: ' || prv.kind_label(p_kind),
                   'Respond by ' || ntf.local_time(st.institution_id, now() + make_interval(days => s.response_days)),
                   '/privacy-requests/' || v_id, null);
  return v_id;
end $$;
revoke execute on function prv.staff_request(uuid, prv.request_kind, text) from public;
grant execute on function prv.staff_request(uuid, prv.request_kind, text) to ucmaqs_app;

-- A copy of the personal data an institution holds about a member of staff. Bank account: last four
-- digits only. Payslips are summarised; the full slips are in My HR.
create or replace function prv.staff_personal_data(p_staff uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'institution', (select name from org.institutions where id = s.institution_id),
    'account', (select jsonb_build_object('name', u.display_name, 'email', u.email, 'createdAt', u.created_at) from iam.users u where u.id = s.user_id),
    'profile', jsonb_build_object('employeeCode', s.employee_code, 'department', (select name from org.departments where id = s.department_id),
                                  'category', s.category, 'employment', s.employment, 'designation', s.designation, 'joinedOn', s.joined_on,
                                  'approvalRef', s.approval_ref, 'weeklyHours', s.expected_weekly_hours, 'priorExperienceMonths', s.prior_experience_months,
                                  'specialisation', s.specialisation, 'bio', s.bio, 'orcid', s.orcid, 'scholarUrl', s.scholar_url,
                                  'status', s.status, 'relievedOn', s.relieved_on, 'recordCreatedAt', s.created_at),
    'qualifications', coalesce((select jsonb_agg(jsonb_build_object('level', q.level, 'degree', q.degree, 'subject', q.subject, 'awardedBy', q.awarded_by,
                                                                    'year', q.year, 'grade', q.grade, 'verified', q.verified_at is not null) order by q.year)
                                  from hrm.qualifications q where q.staff_id = s.id), '[]'),
    'research', coalesce((select jsonb_agg(jsonb_build_object('kind', r.kind, 'title', r.title, 'venue', r.venue, 'year', r.year) order by r.year)
                            from hrm.research r where r.staff_id = s.id), '[]'),
    'development', coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'title', d.title, 'organiser', d.organiser, 'from', d.start_date,
                                                                 'to', d.end_date) order by d.start_date)
                               from hrm.development d where d.staff_id = s.id), '[]'),
    'leave', coalesce((select jsonb_agg(jsonb_build_object('type', t.name, 'from', l.from_date, 'to', l.to_date, 'days', l.days, 'reason', l.reason,
                                                           'status', l.status) order by l.from_date)
                         from hrm.leave_requests l join hrm.leave_types t on t.id = l.leave_type_id where l.staff_id = s.id), '[]'),
    'payrollAccount', (select jsonb_build_object('pan', a.pan, 'uan', a.uan, 'esiNumber', a.esi_ip, 'accountHolder', a.account_holder,
                                                 'bankAccount', case when a.bank_account_last4 is null then null else 'XXXX' || a.bank_account_last4 end,
                                                 'ifsc', a.ifsc)
                         from pay.staff_accounts a where a.staff_id = s.id),
    'payslips', coalesce((select jsonb_agg(jsonb_build_object('month', to_char(r.month, 'YYYY-MM'), 'payableDays', p.payable_days,
                                                              'gross', p.gross, 'deductions', p.deductions, 'net', p.net)
                                           order by r.month)
                            from pay.payslips p join pay.runs r on r.id = p.run_id and r.status = 'finalised' where p.staff_id = s.id), '[]'),
    'privacyRequests', coalesce((select jsonb_agg(jsonb_build_object('kind', q.kind, 'status', q.status, 'createdAt', q.created_at,
                                                                     'decidedAt', q.decided_at, 'resolution', q.resolution) order by q.created_at)
                                   from prv.requests q where q.staff_id = s.id), '[]'),
    'note', 'This is the personal data this institution holds about you as a member of staff in UCMAQS. Attendance, timetables and '
            || 'appraisals are in their own sections. Write to the privacy contact for anything else.')
    from hrm.staff s where s.id = p_staff
$$;
revoke execute on function prv.staff_personal_data(uuid) from public;

create or replace function prv.my_staff_personal_data(p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select q.* into r from prv.requests q join hrm.staff s on s.id = q.staff_id
   where q.id = p_request and s.user_id = app.current_user_id() and q.kind = 'access' and q.status = 'completed';
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  return prv.staff_personal_data(r.staff_id);
end $$;
revoke execute on function prv.my_staff_personal_data(uuid) from public;
grant execute on function prv.my_staff_personal_data(uuid) to ucmaqs_app;

-- The officer's preview, now for staff requests as well.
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
  return prv.personal_data(r.student_id, r.institution_id);
end $$;
