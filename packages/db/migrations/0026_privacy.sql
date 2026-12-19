-- DPDP Act 2023 (NFR-11): data principal requests and the personal data breach register.
--
-- A student (the data principal) asks the institution, from the portal, for a copy of their
-- personal data, a correction, erasure of what the law does not require the institution to keep,
-- a nominee, or raises a privacy grievance. Each request has a response deadline set by the
-- institution. Staff holding prv.request.handle decide it; an access request, once completed,
-- lets the student download a copy of their personal data. Erasure removes only optional
-- identifiers and contact details: academic, examination and fee records are kept as the law and
-- the regulations require, and the decision says so.
--
-- The breach register records each personal data breach, when it was found, what data and how
-- many people it touched, what was done, and when the Data Protection Board and the people
-- affected were told. The Board is to be told within 72 hours of the breach becoming known.

create schema prv;
grant usage on schema prv to ucmaqs_app;

create type prv.request_kind as enum ('access', 'correction', 'erasure', 'nomination', 'grievance');
create type prv.request_status as enum ('open', 'completed', 'rejected');
create type prv.breach_status as enum ('open', 'contained', 'closed');

-- ---------------------------------------------------------------------------
-- Per-institution settings: who students write to, and how long a response may take.

create table prv.settings (
  institution_id uuid primary key,
  group_id uuid not null,
  officer_name text not null check (length(officer_name) between 2 and 120),
  officer_email citext not null check (officer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  officer_phone text check (officer_phone is null or officer_phone ~ '^\+?[0-9]{10,15}$'),
  response_days int not null default 30 check (response_days between 1 and 90),
  notice_url text check (notice_url is null or notice_url ~ '^https://'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

-- ---------------------------------------------------------------------------
-- Requests

create table prv.requests (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  student_id uuid not null references stu.students (id),
  enrolment_id uuid not null references stu.enrolments (id),
  requester_id uuid not null references iam.users (id),
  kind prv.request_kind not null,
  details text not null check (length(details) between 10 and 5000),
  status prv.request_status not null default 'open',
  due_at timestamptz not null,
  resolution text check (resolution is null or length(resolution) between 5 and 5000),
  -- For erasure: what was removed (aadhaar, abc_id, mobile, email, guardian_contacts, education).
  erased text[] not null default '{}',
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((status = 'open') = (decided_at is null)),
  check (status = 'open' or resolution is not null),
  check (erased <@ array['aadhaar', 'abc_id', 'mobile', 'email', 'guardian_contacts', 'education']::text[]),
  check (kind = 'erasure' or erased = '{}'),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index requests_inst on prv.requests (institution_id, status, due_at);
create index requests_student on prv.requests (student_id, created_at desc);

-- A decided request does not change again.
create or replace function prv.check_request() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if old.status <> 'open' then
    raise exception 'this request is already decided' using errcode = '55000';
  end if;
  if (new.kind, new.details, new.student_id, new.enrolment_id, new.requester_id, new.due_at, new.institution_id)
     is distinct from (old.kind, old.details, old.student_id, old.enrolment_id, old.requester_id, old.due_at, old.institution_id) then
    raise exception 'a request cannot be rewritten' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_request before update on prv.requests for each row execute function prv.check_request();

-- ---------------------------------------------------------------------------
-- Breach register

create table prv.breaches (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  title text not null check (length(title) between 5 and 200),
  description text not null check (length(description) between 10 and 5000),
  discovered_at timestamptz not null,
  occurred_from timestamptz,
  occurred_to timestamptz,
  data_categories text[] not null check (cardinality(data_categories) between 1 and 20),
  affected_count int check (affected_count is null or affected_count >= 0),
  severity text not null check (severity in ('low', 'medium', 'high')),
  status prv.breach_status not null default 'open',
  actions_taken text not null default '' check (length(actions_taken) <= 5000),
  board_notified_at timestamptz,
  principals_notified_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (occurred_from is null or occurred_to is null or occurred_from <= occurred_to),
  check (occurred_from is null or occurred_from <= discovered_at),
  check (discovered_at <= created_at + interval '1 minute'),
  check (board_notified_at is null or board_notified_at >= discovered_at),
  check (principals_notified_at is null or principals_notified_at >= discovered_at),
  check ((status = 'closed') = (closed_at is not null)),
  check (status <> 'closed' or (board_notified_at is not null and length(actions_taken) >= 10)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index breaches_inst on prv.breaches (institution_id, discovered_at desc);

-- ---------------------------------------------------------------------------
-- Who handles requests, and telling people

create or replace function prv.handlers(p_inst uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(array_agg(distinct u.id), '{}')
    from iam.user_role_assignments a
    join iam.role_permissions rp on rp.role_id = a.role_id and rp.permission_code = 'prv.request.handle'
    join iam.roles r on r.id = a.role_id and r.deleted_at is null
    join iam.users u on u.id = a.user_id and u.status = 'active'
    join org.institutions i on i.id = p_inst
   where a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
     and (a.institution_id = p_inst or (a.scope_type = 'group' and a.group_id = i.group_id))
$$;
revoke execute on function prv.handlers(uuid) from public;

create or replace function prv.kind_label(k prv.request_kind) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case k when 'access' then 'Copy of my personal data' when 'correction' then 'Correct my personal data'
                when 'erasure' then 'Erase my personal data' when 'nomination' then 'Nominate someone'
                else 'Privacy grievance' end
$$;

-- Tells the student about a decision (the API calls this after deciding, in the same transaction).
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
                   r.resolution, '/portal/privacy', null);
end $$;
revoke execute on function prv.tell_student(uuid) from public;
grant execute on function prv.tell_student(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

-- The institution's privacy contact and deadline, the student's consents and their requests.
create or replace function portal.my_privacy(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return jsonb_build_object(
    'settings', (select jsonb_build_object('officerName', s.officer_name, 'officerEmail', s.officer_email, 'officerPhone', s.officer_phone,
                                           'responseDays', s.response_days, 'noticeUrl', s.notice_url)
                   from prv.settings s where s.institution_id = e.institution_id),
    'consents', coalesce((select jsonb_agg(jsonb_build_object('purpose', c.purpose, 'noticeVersion', c.notice_version, 'givenBy', c.given_by,
                                                             'guardianName', c.guardian_name, 'givenAt', c.given_at, 'withdrawnAt', c.withdrawn_at)
                                          order by c.given_at desc)
                            from stu.consents c where c.student_id = e.student_id), '[]'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'details', r.details, 'status', r.status,
                                                             'dueAt', r.due_at, 'resolution', r.resolution, 'erased', r.erased,
                                                             'createdAt', r.created_at, 'decidedAt', r.decided_at,
                                                             'canDownload', r.kind = 'access' and r.status = 'completed')
                                          order by r.created_at desc)
                            from prv.requests r where r.student_id = e.student_id and r.institution_id = e.institution_id), '[]')
  );
end $$;
revoke execute on function portal.my_privacy(uuid) from public;
grant execute on function portal.my_privacy(uuid) to ucmaqs_app;

create or replace function portal.privacy_request(p_enrolment uuid, p_kind prv.request_kind, p_details text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  s prv.settings;
  v_id uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into s from prv.settings where institution_id = e.institution_id;
  if not found then
    raise exception 'your college has not set up its privacy contact yet; please write to the college office' using errcode = '55000';
  end if;
  if exists (select 1 from prv.requests where student_id = e.student_id and kind = p_kind and status = 'open') then
    raise exception 'you already have an open request of this kind' using errcode = '55000';
  end if;
  if (select count(*) from prv.requests where student_id = e.student_id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'you have made several requests today; please wait before making another' using errcode = '55000';
  end if;
  insert into prv.requests (group_id, institution_id, student_id, enrolment_id, requester_id, kind, details, due_at, created_by, updated_by)
  values (e.group_id, e.institution_id, e.student_id, e.id, app.current_user_id(), p_kind, p_details,
          now() + make_interval(days => s.response_days), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  perform ntf.send(prv.handlers(e.institution_id), e.group_id, e.institution_id, 'privacy.request',
                   'Privacy request: ' || prv.kind_label(p_kind),
                   'Respond by ' || ntf.local_time(e.institution_id, now() + make_interval(days => s.response_days)),
                   '/privacy-requests/' || v_id, null);
  return v_id;
end $$;
revoke execute on function portal.privacy_request(uuid, prv.request_kind, text) from public;
grant execute on function portal.privacy_request(uuid, prv.request_kind, text) to ucmaqs_app;

-- A copy of the personal data held about the student, for a completed access request of theirs.
-- Identifiers are shown as the institution holds them for display (Aadhaar: last four digits).
create or replace function prv.personal_data(p_student uuid, p_institution uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'generatedAt', now(),
    'institution', (select name from org.institutions where id = p_institution),
    'profile', (select jsonb_build_object('studentNo', s.student_no, 'firstName', s.first_name, 'middleName', s.middle_name, 'lastName', s.last_name,
                                          'dateOfBirth', s.date_of_birth, 'gender', s.gender, 'category', c.name, 'email', s.email, 'mobile', s.mobile,
                                          'aadhaar', case when s.aadhaar_last4 is null then null else 'XXXX XXXX ' || s.aadhaar_last4 end,
                                          'abcId', s.abc_id, 'recordCreatedAt', s.created_at)
                  from stu.students s left join stu.reservation_categories c on c.id = s.category_id where s.id = p_student),
    'guardians', coalesce((select jsonb_agg(jsonb_build_object('relation', g.relation, 'name', g.name, 'mobile', g.mobile, 'email', g.email,
                                                               'occupation', g.occupation, 'primary', g.is_primary) order by g.is_primary desc, g.name)
                             from stu.guardians g where g.student_id = p_student), '[]'),
    'education', coalesce((select jsonb_agg(jsonb_build_object('level', h.level, 'qualification', h.qualification, 'boardOrUniversity', h.board_or_university,
                                                               'institution', h.institution_name, 'yearOfPassing', h.year_of_passing,
                                                               'marksObtained', h.marks_obtained, 'marksMax', h.marks_max, 'grade', h.grade)
                                            order by h.year_of_passing)
                             from stu.education_history h where h.student_id = p_student), '[]'),
    'consents', coalesce((select jsonb_agg(jsonb_build_object('purpose', k.purpose, 'noticeVersion', k.notice_version, 'givenBy', k.given_by,
                                                              'givenAt', k.given_at, 'withdrawnAt', k.withdrawn_at) order by k.given_at)
                            from stu.consents k where k.student_id = p_student), '[]'),
    'enrolments', coalesce((select jsonb_agg(jsonb_build_object('enrolmentNo', e.enrolment_no, 'prn', e.prn, 'programme', pr.code || ' ' || v.version_label,
                                                                'batch', b.code, 'division', d.code, 'admittedOn', e.admitted_on, 'status', e.status)
                                             order by e.admitted_on)
                              from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id
                              join acad.programmes pr on pr.id = v.programme_id join acad.batches b on b.id = e.batch_id
                              left join acad.divisions d on d.id = e.division_id
                             where e.student_id = p_student and e.institution_id = p_institution), '[]'),
    'publishedResults', coalesce((select jsonb_agg(jsonb_build_object('period', rr.period_seq, 'status', r.status, 'sgpa', r.sgpa, 'cgpa', r.cgpa,
                                                                      'creditsEarned', r.credits_earned, 'backlogs', r.backlogs, 'publishedAt', rr.published_at)
                                                   order by rr.period_seq, rr.revision)
                                    from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
                                    join stu.enrolments e on e.id = r.enrolment_id
                                   where e.student_id = p_student and e.institution_id = p_institution), '[]'),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('number', i.number, 'issuedOn', i.issued_on, 'dueDate', i.due_date, 'status', i.status,
                                                              'total', i.total, 'concession', i.concession, 'paid', i.paid, 'refunded', i.refunded)
                                           order by i.issued_on)
                            from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id
                           where e.student_id = p_student and e.institution_id = p_institution), '[]'),
    'privacyRequests', coalesce((select jsonb_agg(jsonb_build_object('kind', q.kind, 'status', q.status, 'createdAt', q.created_at,
                                                                     'decidedAt', q.decided_at, 'resolution', q.resolution) order by q.created_at)
                                   from prv.requests q where q.student_id = p_student and q.institution_id = p_institution), '[]'),
    'note', 'This is the personal data this institution holds about you in UCMAQS. Attendance marks, marks per assessment, '
            || 'library loans and other activity records are available in the portal sections. Write to the privacy contact for anything else.'
  )
$$;
revoke execute on function prv.personal_data(uuid, uuid) from public;

create or replace function portal.my_personal_data(p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests
   where id = p_request and student_id in (select portal.my_student_ids()) and kind = 'access' and status = 'completed';
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  return prv.personal_data(r.student_id, r.institution_id);
end $$;
revoke execute on function portal.my_personal_data(uuid) from public;
grant execute on function portal.my_personal_data(uuid) to ucmaqs_app;

-- Staff preview of the same copy, before completing an access request.
create or replace function prv.request_data(p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.requests;
begin
  select * into r from prv.requests where id = p_request and app.can_see(group_id, institution_id);
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  return prv.personal_data(r.student_id, r.institution_id);
end $$;
revoke execute on function prv.request_data(uuid) from public;
grant execute on function prv.request_data(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Notifications, permissions, touch, audit, row-level security, grants

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('privacy.request', 'New privacy request from a student', 'Staff who handle privacy requests', false),
  ('privacy.decision', 'Your privacy request decided', 'The student', false);

insert into iam.permissions (code, module, description, requires_mfa) values
  ('prv.request.handle', 'prv', 'Decide data principal requests (access, correction, erasure, nomination, grievance) and set the privacy contact', false),
  ('prv.breach.manage', 'prv', 'Record personal data breaches and their notifications', false),
  ('prv.record.view', 'prv', 'See privacy requests and the breach register', false);

with grants (role_code, perms) as (values
  ('super_admin', array['prv.request.handle', 'prv.breach.manage', 'prv.record.view']),
  ('group_admin', array['prv.request.handle', 'prv.breach.manage', 'prv.record.view']),
  ('institution_admin', array['prv.request.handle', 'prv.breach.manage', 'prv.record.view']),
  ('principal', array['prv.request.handle', 'prv.record.view']),
  ('auditor', array['prv.record.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;

create trigger touch before update on prv.settings for each row execute function app.touch_row();
create trigger touch before update on prv.requests for each row execute function app.touch_row();
create trigger touch before update on prv.breaches for each row execute function app.touch_row();
create trigger audit after insert or update or delete on prv.settings for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on prv.requests for each row execute function ops.audit_row();
create trigger audit after insert or update or delete on prv.breaches for each row execute function ops.audit_row();

alter table prv.settings enable row level security;
alter table prv.requests enable row level security;
alter table prv.breaches enable row level security;
create policy rw on prv.settings for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on prv.requests for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy rw on prv.breaches for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));

grant select, insert, update on prv.settings, prv.breaches to ucmaqs_app;
grant select, update on prv.requests to ucmaqs_app;
