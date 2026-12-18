-- Module 10: student feedback (SRS FBK-01 to FBK-04, section 13).
--
-- A form (lecture, subject, faculty, course or institutional) has numbered versions; a version's
-- questions are frozen once it is published, and editing a published form starts version n+1.
-- A feedback instance sends one published version to the students of a class: automatically
-- when a lecture is completed (if the institution has chosen a lecture form), or by hand for a
-- batch, optionally about one subject and teacher. Each eligible student may answer once.
--
-- Privacy (section 13.4): who was eligible and whether they answered (fbk.eligibility) and what
-- was answered (fbk.responses, fbk.answers) are separate tables with no link between them for
-- confidential forms: responses carry a random id and only the date. Staff never read these
-- tables directly; they get aggregates through fbk.summary(), which hides everything below the
-- form's minimum response count. Text comments reach teachers only after moderation.

create schema fbk;
grant usage on schema fbk to ucmaqs_app;

create type fbk.form_kind as enum ('lecture', 'subject', 'faculty', 'course', 'institutional');
create type fbk.version_status as enum ('draft', 'published', 'retired');
create type fbk.comment_status as enum ('pending', 'approved', 'hidden');

create table fbk.forms (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code citext not null check (code ~ '^[A-Za-z0-9_-]{2,20}$'),
  name text not null check (length(name) between 2 and 200),
  kind fbk.form_kind not null,
  -- Confidential forms keep no link from an answer to the student who gave it.
  confidential boolean not null default true,
  -- Results are shown only with at least this many responses and this share of those eligible.
  min_responses int not null default 5 check (min_responses between 1 and 1000),
  min_share_pct int not null default 30 check (min_share_pct between 0 and 100),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  unique (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);

create table fbk.versions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  form_id uuid not null,
  version_no int not null check (version_no > 0),
  status fbk.version_status not null default 'draft',
  -- [{code, text, type, mandatory, help?, options?: [text], scale?: [{value, label}]}]; checked by the API.
  questions jsonb not null default '[]' check (jsonb_typeof(questions) = 'array'),
  published_at timestamptz,
  published_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (form_id, version_no),
  foreign key (form_id, institution_id) references fbk.forms (id, institution_id)
);
create unique index versions_one_draft on fbk.versions (form_id) where status = 'draft';
create unique index versions_one_published on fbk.versions (form_id) where status = 'published';

create or replace function fbk.check_version() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'draft' and new.questions is distinct from old.questions then
      raise exception 'a published form cannot change; start a new version' using errcode = '55000';
    end if;
    if old.status = 'retired' and new.status <> 'retired' then
      raise exception 'a retired version stays retired' using errcode = '55000';
    end if;
    if old.status = 'draft' and new.status = 'published' then
      if jsonb_array_length(new.questions) = 0 then
        raise exception 'add at least one question before publishing' using errcode = '55000';
      end if;
      new.published_at := now();
      new.published_by := app.current_user_id();
    end if;
  end if;
  return new;
end $$;

-- Per institution: which form opens after each completed lecture, for how long, and for whom.
create table fbk.settings (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null unique,
  lecture_form_id uuid,
  window_hours int not null default 48 check (window_hours between 1 and 720),
  -- 'present': students not marked absent; 'all': everyone on the class roll.
  eligibility text not null default 'present' check (eligibility in ('present', 'all')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (lecture_form_id, institution_id) references fbk.forms (id, institution_id)
);

create or replace function fbk.check_settings() returns trigger
language plpgsql as $$
begin
  if new.lecture_form_id is not null and (select kind from fbk.forms where id = new.lecture_form_id) <> 'lecture' then
    raise exception 'choose a form of the lecture kind' using errcode = '55000';
  end if;
  return new;
end $$;

create table fbk.instances (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  form_id uuid not null,
  version_id uuid not null references fbk.versions (id),
  title text not null check (length(title) between 2 and 200),
  lecture_id uuid unique references tt.lectures (id),
  batch_id uuid not null references acad.batches (id),
  division_id uuid,
  subject_id uuid references acad.subjects (id),
  faculty_user_id uuid references iam.users (id),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (closes_at > opens_at),
  foreign key (form_id, institution_id) references fbk.forms (id, institution_id)
);
create index instances_batch_idx on fbk.instances (batch_id, opens_at);
create index instances_faculty_idx on fbk.instances (faculty_user_id, subject_id);

create or replace function fbk.check_instance() returns trigger
language plpgsql as $$
declare
  v fbk.versions;
begin
  select * into v from fbk.versions where id = new.version_id;
  if v.form_id is distinct from new.form_id then
    raise exception 'the version belongs to another form' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' and v.status <> 'published' then
    raise exception 'only a published form can be sent' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.form_id, new.version_id, new.batch_id, new.division_id, new.subject_id, new.faculty_user_id, new.lecture_id)
       is distinct from (old.form_id, old.version_id, old.batch_id, old.division_id, old.subject_id, old.faculty_user_id, old.lecture_id) then
    raise exception 'only the title and dates of sent feedback can change' using errcode = '55000';
  end if;
  if not exists (select 1 from acad.batches b where b.id = new.batch_id and b.institution_id = new.institution_id) then
    raise exception 'batch not found' using errcode = '55000';
  end if;
  return new;
end $$;

-- Who may answer, and whether they have. Staff cannot read this table.
create table fbk.eligibility (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  instance_id uuid not null references fbk.instances (id),
  enrolment_id uuid not null references stu.enrolments (id),
  used_at timestamptz,
  unique (instance_id, enrolment_id)
);

-- What was answered. Random ids and a date only, so rows cannot be lined up with eligibility by time.
create table fbk.responses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  institution_id uuid not null,
  instance_id uuid not null references fbk.instances (id),
  version_id uuid not null references fbk.versions (id),
  submitted_on date not null default current_date,
  -- Only for forms that are not confidential.
  enrolment_id uuid references stu.enrolments (id)
);
create index responses_instance_idx on fbk.responses (instance_id);

create table fbk.answers (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  institution_id uuid not null,
  response_id uuid not null references fbk.responses (id),
  question_code text not null,
  value_num numeric,
  value_options text[],
  value_text text check (value_text is null or length(value_text) <= 5000),
  comment_status fbk.comment_status,
  moderated_by uuid references iam.users (id),
  moderated_at timestamptz,
  unique (response_id, question_code)
);

-- ---------------------------------------------------------------------------
-- Opening lecture feedback when a lecture is completed (FBK-01)

create or replace function fbk.open_for(p_lecture uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l tt.lectures;
  s fbk.settings;
  v fbk.versions;
  v_id uuid;
begin
  select * into l from tt.lectures where id = p_lecture;
  select * into s from fbk.settings where institution_id = l.institution_id;
  if s.lecture_form_id is null or exists (select 1 from fbk.instances where lecture_id = l.id) then
    return null;
  end if;
  select * into v from fbk.versions where form_id = s.lecture_form_id and status = 'published';
  if v.id is null then
    return null;
  end if;
  insert into fbk.instances (group_id, institution_id, form_id, version_id, title, lecture_id, batch_id, division_id, subject_id,
                             faculty_user_id, opens_at, closes_at, created_by)
  select l.group_id, l.institution_id, v.form_id, v.id,
         sub.code || ' lecture on ' || to_char(l.lecture_date, 'DD Mon YYYY'), l.id, l.batch_id, l.division_id, l.subject_id,
         l.faculty_user_id, now(), now() + make_interval(hours => s.window_hours), app.current_user_id()
    from acad.subjects sub where sub.id = l.subject_id
  returning id into v_id;
  insert into fbk.eligibility (group_id, institution_id, instance_id, enrolment_id)
  select l.group_id, l.institution_id, v_id, e.id
    from stu.enrolments e
   where e.batch_id = l.batch_id and (l.division_id is null or e.division_id = l.division_id)
     and e.status in ('admitted', 'active')
     and (s.eligibility = 'all' or not exists (
       select 1 from att.marks m join att.status_codes c on c.id = m.status_code_id
        where m.lecture_id = l.id and m.enrolment_id = e.id and c.kind = 'absent'));
  return v_id;
end $$;
revoke execute on function fbk.open_for(uuid) from public;

create or replace function fbk.on_lecture_completed() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform fbk.open_for(new.id);
  return null;
end $$;

create trigger open_feedback after update of status on tt.lectures
  for each row when (new.status = 'completed' and old.status is distinct from 'completed')
  execute function fbk.on_lecture_completed();

-- Eligibility for feedback sent by hand: everyone on the class roll now.
create or replace function fbk.enrol_instance(p_instance uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  i fbk.instances;
  n int;
begin
  select * into i from fbk.instances where id = p_instance;
  if i.id is null or not app.can_see(i.group_id, i.institution_id) then
    raise exception 'feedback not found' using errcode = 'P0002';
  end if;
  insert into fbk.eligibility (group_id, institution_id, instance_id, enrolment_id)
  select i.group_id, i.institution_id, i.id, e.id from stu.enrolments e
   where e.batch_id = i.batch_id and (i.division_id is null or e.division_id = i.division_id) and e.status in ('admitted', 'active')
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Aggregates (FBK-04). Pools the given instances (all of one form); below the threshold only
-- the counts come back. Comments are only the approved ones.

create or replace function fbk.summary(p_instances uuid[]) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  f fbk.forms;
  v_form uuid;
  v_forms int;
  v_eligible int;
  v_received int;
  v_needed int;
  v_questions jsonb;
begin
  if exists (select 1 from fbk.instances i where i.id = any (p_instances) and not app.can_see(i.group_id, i.institution_id)) then
    raise exception 'feedback not found' using errcode = 'P0002';
  end if;
  select count(distinct form_id), min(form_id::text)::uuid into v_forms, v_form from fbk.instances where id = any (p_instances);
  if v_forms = 0 then
    return jsonb_build_object('eligible', 0, 'received', 0, 'needed', null, 'shown', false, 'questions', '[]'::jsonb, 'comments', '[]'::jsonb);
  end if;
  if v_forms > 1 then
    raise exception 'feedback of different forms cannot be pooled' using errcode = '22023';
  end if;
  select * into f from fbk.forms where id = v_form;
  select count(*) into v_eligible from fbk.eligibility where instance_id = any (p_instances);
  select count(*) into v_received from fbk.responses where instance_id = any (p_instances);
  v_needed := greatest(f.min_responses, ceil(f.min_share_pct * v_eligible / 100.0)::int);
  if v_received < v_needed then
    return jsonb_build_object('eligible', v_eligible, 'received', v_received, 'needed', v_needed, 'shown', false,
                              'questions', '[]'::jsonb, 'comments', '[]'::jsonb);
  end if;
  -- Question wording from the newest version used.
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', q ->> 'code', 'text', q ->> 'text', 'type', q ->> 'type', 'scale', q -> 'scale', 'options', q -> 'options',
           'n', (select count(*) from fbk.answers a join fbk.responses r on r.id = a.response_id
                  where r.instance_id = any (p_instances) and a.question_code = q ->> 'code'
                    and (a.value_num is not null or a.value_options is not null or a.value_text is not null)),
           'mean', (select round(avg(a.value_num), 2) from fbk.answers a join fbk.responses r on r.id = a.response_id
                     where r.instance_id = any (p_instances) and a.question_code = q ->> 'code' and q ->> 'type' = 'rating'),
           'counts', (select coalesce(jsonb_object_agg(k, c), '{}'::jsonb) from (
                        select coalesce(a.value_num::text, o) as k, count(*) as c
                          from fbk.answers a join fbk.responses r on r.id = a.response_id
                          left join lateral unnest(a.value_options) o on true
                         where r.instance_id = any (p_instances) and a.question_code = q ->> 'code'
                           and q ->> 'type' in ('rating', 'single', 'multi', 'yesno')
                           and (a.value_num is not null or o is not null)
                         group by 1) x)
         ) order by ord), '[]'::jsonb)
    into v_questions
    from (select questions from fbk.versions where id in (select version_id from fbk.instances where id = any (p_instances))
           order by version_no desc limit 1) v,
         jsonb_array_elements(v.questions) with ordinality as t(q, ord);
  return jsonb_build_object(
    'eligible', v_eligible, 'received', v_received, 'needed', v_needed, 'shown', true, 'questions', v_questions,
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object('questionCode', a.question_code, 'text', a.value_text) order by a.value_text)
        from fbk.answers a join fbk.responses r on r.id = a.response_id
       where r.instance_id = any (p_instances) and a.comment_status = 'approved'), '[]'::jsonb));
end $$;

-- Counts for lists: eligible and received per instance, no identities.
create or replace function fbk.counts(p_instances uuid[]) returns table (instance_id uuid, eligible int, received int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select i.id,
         (select count(*)::int from fbk.eligibility e where e.instance_id = i.id),
         (select count(*)::int from fbk.responses r where r.instance_id = i.id)
    from fbk.instances i
   where i.id = any (p_instances) and app.can_see(i.group_id, i.institution_id)
$$;

-- Comments waiting for moderation, with their class but never the student.
create or replace function fbk.comments(p_status text) returns table (
  id uuid, instance_id uuid, title text, question_code text, text text, status text, submitted_on date
)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id, r.instance_id, i.title, a.question_code, a.value_text, a.comment_status::text, r.submitted_on
    from fbk.answers a join fbk.responses r on r.id = a.response_id join fbk.instances i on i.id = r.instance_id
   where a.comment_status::text = p_status and app.can_see(i.group_id, i.institution_id)
   order by r.submitted_on desc, a.id
   limit 500
$$;

-- Where a comment belongs, so the API can check the moderator's permission there.
create or replace function fbk.comment_scope(p_answer uuid) returns table (group_id uuid, institution_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.group_id, a.institution_id from fbk.answers a
   where a.id = p_answer and a.comment_status is not null and app.can_see(a.group_id, a.institution_id)
$$;

create or replace function fbk.moderate(p_answer uuid, p_status text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_ok boolean;
begin
  if p_status not in ('approved', 'hidden') then
    raise exception 'unknown decision' using errcode = '22023';
  end if;
  select app.can_see(a.group_id, a.institution_id) into v_ok from fbk.answers a where a.id = p_answer and a.comment_status is not null;
  if not coalesce(v_ok, false) then
    raise exception 'comment not found' using errcode = 'P0002';
  end if;
  update fbk.answers set comment_status = p_status::fbk.comment_status, moderated_by = app.current_user_id(), moderated_at = now()
   where id = p_answer;
end $$;

-- ---------------------------------------------------------------------------
-- Touch, audit, RLS, grants

create trigger check_version before insert or update on fbk.versions for each row execute function fbk.check_version();
create trigger check_settings before insert or update on fbk.settings for each row execute function fbk.check_settings();
create trigger check_instance before insert or update on fbk.instances for each row execute function fbk.check_instance();

do $$
declare t text;
begin
  foreach t in array array['fbk.forms', 'fbk.versions', 'fbk.settings', 'fbk.instances'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
    execute format('alter table %s enable row level security', t);
    execute format($p$create policy rw on %s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
-- Moderation decisions are audited; submissions are not, so the log cannot tie an answer to a student.
create trigger audit after update of comment_status on fbk.answers for each row execute function ops.audit_row();
alter table fbk.eligibility enable row level security;
alter table fbk.responses enable row level security;
alter table fbk.answers enable row level security;

grant select, insert, update on fbk.forms, fbk.versions, fbk.settings, fbk.instances to ucmaqs_app;
revoke execute on function fbk.summary(uuid[]), fbk.counts(uuid[]), fbk.comments(text), fbk.comment_scope(uuid), fbk.moderate(uuid, text), fbk.enrol_instance(uuid) from public;
grant execute on function fbk.summary(uuid[]), fbk.counts(uuid[]), fbk.comments(text), fbk.comment_scope(uuid), fbk.moderate(uuid, text), fbk.enrol_instance(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('fbk.form.view',        'fbk', 'View feedback forms and sent feedback', false),
  ('fbk.form.manage',      'fbk', 'Build, publish and send feedback forms; feedback settings', false),
  ('fbk.report.view',      'fbk', 'See feedback results (aggregates above the threshold) in scope', false),
  ('fbk.report.own',       'fbk', 'See feedback results about your own teaching', false),
  ('fbk.comment.moderate', 'fbk', 'Approve or hide feedback comments before teachers see them', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'fbk';

with grants (role_code, perms) as (values
  -- Admins hold every feedback permission so that they can grant the roles that carry them.
  ('group_admin', array['fbk.form.view', 'fbk.form.manage', 'fbk.report.view', 'fbk.report.own', 'fbk.comment.moderate']),
  ('institution_admin', array['fbk.form.view', 'fbk.form.manage', 'fbk.report.view', 'fbk.report.own', 'fbk.comment.moderate']),
  ('principal', array['fbk.form.view', 'fbk.report.view']),
  ('vice_principal', array['fbk.form.view', 'fbk.report.view']),
  ('iqac_coordinator', array['fbk.form.view', 'fbk.form.manage', 'fbk.report.view', 'fbk.comment.moderate']),
  ('hod', array['fbk.form.view', 'fbk.report.view', 'fbk.report.own']),
  ('faculty', array['fbk.report.own'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;

-- ---------------------------------------------------------------------------
-- Student portal: feedback open to me, the form, and answering once.

create or replace function portal.feedback_for(p_enrolment uuid, p_instance uuid) returns fbk.eligibility
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  x fbk.eligibility;
begin
  perform portal.assert_mine(p_enrolment);
  select * into x from fbk.eligibility where instance_id = p_instance and enrolment_id = p_enrolment;
  if x.id is null then
    raise exception 'feedback not found' using errcode = 'P0002';
  end if;
  return x;
end $$;

create or replace function portal.my_feedback(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'title', i.title, 'formName', f.name, 'kind', f.kind, 'confidential', f.confidential,
      'subjectCode', sub.code, 'subjectName', sub.name, 'teacherName', u.display_name,
      'opensAt', i.opens_at, 'closesAt', i.closes_at, 'submittedAt', e.used_at
    ) order by i.closes_at desc)
      from fbk.eligibility e join fbk.instances i on i.id = e.instance_id join fbk.forms f on f.id = i.form_id
      left join acad.subjects sub on sub.id = i.subject_id left join iam.users u on u.id = i.faculty_user_id
     where e.enrolment_id = p_enrolment and i.opens_at <= now()
       and (e.used_at is not null or i.closes_at > now() - interval '30 days')
  ), '[]'::jsonb);
end $$;

create or replace function portal.my_feedback_form(p_enrolment uuid, p_instance uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  x fbk.eligibility;
begin
  x := portal.feedback_for(p_enrolment, p_instance);
  return (
    select jsonb_build_object(
      'id', i.id, 'title', i.title, 'formName', f.name, 'confidential', f.confidential, 'questions', v.questions,
      'subjectCode', sub.code, 'subjectName', sub.name, 'teacherName', u.display_name,
      'opensAt', i.opens_at, 'closesAt', i.closes_at, 'submittedAt', x.used_at, 'now', now())
      from fbk.instances i join fbk.forms f on f.id = i.form_id join fbk.versions v on v.id = i.version_id
      left join acad.subjects sub on sub.id = i.subject_id left join iam.users u on u.id = i.faculty_user_id
     where i.id = p_instance);
end $$;

-- p_answers: {code: value}; value is a number (rating), text (single, yesno as 'yes'/'no', short,
-- long) or an array of texts (multi). Checked against the version's questions.
create or replace function portal.submit_feedback(p_enrolment uuid, p_instance uuid, p_answers jsonb) returns timestamptz
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  x fbk.eligibility;
  i fbk.instances;
  f fbk.forms;
  v fbk.versions;
  q jsonb;
  a jsonb;
  v_resp uuid;
  v_type text;
begin
  x := portal.feedback_for(p_enrolment, p_instance);
  select * into x from fbk.eligibility where id = x.id for update;
  if x.used_at is not null then
    raise exception 'you have already given this feedback' using errcode = '55000';
  end if;
  select * into i from fbk.instances where id = p_instance;
  if now() < i.opens_at or now() >= i.closes_at then
    raise exception 'this feedback is closed' using errcode = '55000';
  end if;
  select * into f from fbk.forms where id = i.form_id;
  select * into v from fbk.versions where id = i.version_id;
  if jsonb_typeof(p_answers) <> 'object' then
    raise exception 'answers must be an object' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_answers) k where not exists (select 1 from jsonb_array_elements(v.questions) qq where qq ->> 'code' = k)) then
    raise exception 'an answer is for a question not on the form' using errcode = '22023';
  end if;
  insert into fbk.responses (group_id, institution_id, instance_id, version_id, enrolment_id)
  values (i.group_id, i.institution_id, i.id, v.id, case when f.confidential then null else p_enrolment end)
  returning id into v_resp;
  for q in select * from jsonb_array_elements(v.questions) loop
    a := p_answers -> (q ->> 'code');
    v_type := q ->> 'type';
    if a is null or a = 'null'::jsonb or a = '""'::jsonb or a = '[]'::jsonb then
      if coalesce((q ->> 'mandatory')::boolean, false) then
        raise exception 'answer every required question' using errcode = '22023';
      end if;
      continue;
    end if;
    if v_type = 'rating' then
      if jsonb_typeof(a) <> 'number' or not exists (select 1 from jsonb_array_elements(q -> 'scale') p where (p ->> 'value')::numeric = (a #>> '{}')::numeric) then
        raise exception 'a rating is not on its scale' using errcode = '22023';
      end if;
      insert into fbk.answers (group_id, institution_id, response_id, question_code, value_num)
      values (i.group_id, i.institution_id, v_resp, q ->> 'code', (a #>> '{}')::numeric);
    elsif v_type in ('single', 'yesno') then
      if jsonb_typeof(a) <> 'string'
         or (v_type = 'single' and not (q -> 'options') ? (a #>> '{}'))
         or (v_type = 'yesno' and (a #>> '{}') not in ('yes', 'no')) then
        raise exception 'a choice is not one of the options' using errcode = '22023';
      end if;
      insert into fbk.answers (group_id, institution_id, response_id, question_code, value_options)
      values (i.group_id, i.institution_id, v_resp, q ->> 'code', array[a #>> '{}']);
    elsif v_type = 'multi' then
      if jsonb_typeof(a) <> 'array' or exists (select 1 from jsonb_array_elements(a) o where jsonb_typeof(o) <> 'string' or not (q -> 'options') ? (o #>> '{}')) then
        raise exception 'a choice is not one of the options' using errcode = '22023';
      end if;
      insert into fbk.answers (group_id, institution_id, response_id, question_code, value_options)
      values (i.group_id, i.institution_id, v_resp, q ->> 'code', array(select distinct jsonb_array_elements_text(a)));
    else
      if jsonb_typeof(a) <> 'string' or length(a #>> '{}') > 5000 then
        raise exception 'a written answer is too long' using errcode = '22023';
      end if;
      insert into fbk.answers (group_id, institution_id, response_id, question_code, value_text, comment_status)
      values (i.group_id, i.institution_id, v_resp, q ->> 'code', btrim(a #>> '{}'), 'pending');
    end if;
  end loop;
  update fbk.eligibility set used_at = now() where id = x.id;
  return now();
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
