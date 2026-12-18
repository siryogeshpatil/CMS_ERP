-- Module 9: question bank (QBK-01 to QBK-03) and online exams (EXM-03 to EXM-05, ALC-02).
--
-- Questions belong to a subject and carry their unit, topic, type, marks, negative marks,
-- difficulty, Bloom level and course outcomes. When the institution requires it, a question must
-- be approved before an exam can use it. A question that has been put in front of a student is
-- never edited: a change creates a new version and retires the old one.
--
-- An online exam is one component of an approved assessment scheme (its exam type's mode is
-- online) for one batch. Its paper lists fixed questions and random draws (count, marks each,
-- optional difficulty and unit). Each attempt freezes its own questions and option order, drawn
-- with the attempt's id as the seed. The server clock is the only clock. Objective answers are
-- marked automatically; the rest wait for the teacher. Totals go into the component's mark sheet,
-- where the usual submit, review and approval chain applies.
--
-- Students reach all of it only through portal.* functions; answer keys never leave the database
-- through them.

create schema qbk;
create schema onl;
grant usage on schema qbk, onl to ucmaqs_app;

create type qbk.question_type as enum ('mcq', 'msq', 'tf', 'fib', 'numerical', 'short', 'long', 'descriptive', 'case', 'practical');
create type qbk.difficulty as enum ('easy', 'medium', 'hard');
create type qbk.question_status as enum ('draft', 'approved', 'retired');
create type onl.exam_status as enum ('draft', 'published', 'closed');
create type onl.score_policy as enum ('best', 'last');
create type onl.attempt_status as enum ('in_progress', 'submitted');

-- QBK-03: whether questions need approval before use, per institution.
alter table exm.settings add column question_approval_required boolean not null default true;

-- ---------------------------------------------------------------------------
-- Questions

create or replace function qbk.objective(t qbk.question_type) returns boolean
language sql immutable as $$ select t in ('mcq', 'msq', 'tf', 'fib', 'numerical') $$;

-- Lower case, punctuation stripped, spaces collapsed (the SRS duplicate rule).
create or replace function qbk.normalise(t text) returns text
language sql immutable as $$
  select btrim(regexp_replace(regexp_replace(lower(t), '[^[:alnum:][:space:]]', '', 'g'), '\s+', ' ', 'g'))
$$;

create table qbk.questions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  subject_id uuid not null,
  unit_id uuid,
  topic_id uuid references acad.topics (id),
  type qbk.question_type not null,
  body text not null check (length(body) between 1 and 5000),
  -- [{"key": "A", "text": "..."}, ...] for mcq and msq; empty otherwise.
  options jsonb not null default '[]' check (jsonb_typeof(options) = 'array'),
  -- mcq: "A"; msq: ["A", "C"]; tf: true; fib: ["accepted", ...]; numerical: {"value": 12.5, "tolerance": 0.1};
  -- null for questions marked by a teacher.
  answer jsonb,
  marks numeric(6, 2) not null check (marks > 0),
  negative_marks numeric(6, 2) not null default 0 check (negative_marks >= 0),
  difficulty qbk.difficulty not null,
  bloom_level acad.bloom_level,
  co_ids uuid[] not null default '{}',
  explanation text check (length(explanation) <= 5000),
  status qbk.question_status not null default 'draft',
  approved_by uuid references iam.users (id),
  approved_at timestamptz,
  -- Versions: the first version's id, this version's number, and the version it replaced.
  root_id uuid not null,
  version_no int not null default 1,
  supersedes_id uuid references qbk.questions (id),
  norm_hash text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (id, institution_id),
  foreign key (subject_id, institution_id) references acad.subjects (id, institution_id),
  foreign key (unit_id, institution_id) references acad.syllabus_units (id, institution_id),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check (qbk.objective(type) = (answer is not null)),
  check (negative_marks <= marks)
);
create index questions_subject_idx on qbk.questions (subject_id, status, type);
-- Exact duplicates (same subject, type and normalised text) are refused.
create unique index questions_no_duplicates on qbk.questions (subject_id, type, norm_hash) where status <> 'retired';

create or replace function qbk.check_question() returns trigger
language plpgsql as $$
declare
  v_required boolean;
  v_content_changed boolean;
begin
  new.norm_hash := md5(qbk.normalise(new.body));
  if new.unit_id is not null and not exists (select 1 from acad.syllabus_units where id = new.unit_id and subject_id = new.subject_id) then
    raise exception 'the unit is not part of this subject''s syllabus' using errcode = '55000';
  end if;
  if new.topic_id is not null and not exists (select 1 from acad.topics where id = new.topic_id and unit_id = new.unit_id) then
    raise exception 'the topic is not part of the chosen unit' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.co_ids) c where not exists (select 1 from acad.course_outcomes o where o.id = c and o.subject_id = new.subject_id)) then
    raise exception 'a course outcome does not belong to this subject' using errcode = '55000';
  end if;
  select coalesce((select question_approval_required from exm.settings where institution_id = new.institution_id), true) into v_required;

  if tg_op = 'INSERT' then
    new.root_id := coalesce(new.root_id, new.id);
    new.status := case when v_required then 'draft' else 'approved' end;
    if new.status = 'approved' then
      new.approved_by := app.current_user_id();
      new.approved_at := now();
    end if;
    return new;
  end if;

  if (new.subject_id, new.root_id, new.version_no) is distinct from (old.subject_id, old.root_id, old.version_no) then
    raise exception 'a question cannot move to another subject or version' using errcode = '55000';
  end if;
  v_content_changed := (new.unit_id, new.topic_id, new.type, new.body, new.options, new.answer, new.marks, new.negative_marks, new.difficulty,
                        new.bloom_level, new.co_ids, new.explanation)
    is distinct from (old.unit_id, old.topic_id, old.type, old.body, old.options, old.answer, old.marks, old.negative_marks, old.difficulty,
                      old.bloom_level, old.co_ids, old.explanation);
  if old.status = 'retired' and (v_content_changed or new.status <> 'retired') then
    raise exception 'a retired question cannot change' using errcode = '55000';
  end if;
  if v_content_changed and exists (select 1 from onl.attempt_questions where question_id = old.id) then
    raise exception 'this question has been used in an exam; create a new version instead of editing it' using errcode = '55000';
  end if;
  -- An edited approved question goes back for approval when approval is required.
  if v_content_changed and old.status = 'approved' and v_required then
    new.status := 'draft';
  end if;
  if new.status = 'approved' and old.status = 'draft' then
    new.approved_by := app.current_user_id();
    new.approved_at := now();
  elsif new.status = 'draft' then
    new.approved_by := null;
    new.approved_at := null;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Online exams

create table onl.exams (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  component_id uuid not null,
  batch_id uuid not null,
  title text not null check (length(title) between 2 and 200),
  instructions text not null default '' check (length(instructions) <= 10000),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  duration_minutes int not null check (duration_minutes between 1 and 600),
  attempts_allowed int not null default 1 check (attempts_allowed between 1 and 5),
  score_policy onl.score_policy not null default 'best',
  -- Answers saved up to this long after an attempt's deadline (a slow network) are accepted and flagged late.
  late_grace_minutes int not null default 0 check (late_grace_minutes between 0 and 30),
  shuffle_questions boolean not null default true,
  shuffle_options boolean not null default true,
  show_answers boolean not null default false,
  -- [{"questionId": "..."}, {"draw": {"count": 5, "marks": 1, "difficulty": "easy", "unitId": null}}]
  paper jsonb not null default '[]' check (jsonb_typeof(paper) = 'array'),
  status onl.exam_status not null default 'draft',
  published_at timestamptz,
  results_released_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (component_id, batch_id),
  unique (id, institution_id),
  foreign key (component_id, institution_id) references exm.scheme_components (id, institution_id),
  foreign key (batch_id, institution_id) references acad.batches (id, institution_id),
  check (closes_at > opens_at)
);

-- The subject an exam's questions must come from.
create or replace function onl.subject_of(p_component uuid) returns uuid
language sql stable as $$
  select s.subject_id from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = p_component
$$;

-- Checks a paper against the bank and the component: every fixed question is approved and in the
-- subject, every draw has enough approved questions, and the marks add up to the component's maximum.
create or replace function onl.check_paper(p_exam onl.exams) returns void
language plpgsql stable as $$
declare
  v_subject uuid := onl.subject_of(p_exam.component_id);
  v_max numeric;
  v_total numeric := 0;
  v_item jsonb;
  v_q record;
  v_fixed uuid[] := '{}';
  v_n int;
begin
  select max_marks into v_max from exm.scheme_components where id = p_exam.component_id;
  if jsonb_array_length(p_exam.paper) = 0 then
    raise exception 'add questions to the paper first' using errcode = '55000';
  end if;
  for v_item in select * from jsonb_array_elements(p_exam.paper) loop
    if v_item ? 'questionId' then
      select id, subject_id, status, marks into v_q from qbk.questions where id = (v_item ->> 'questionId')::uuid;
      if v_q.id is null or v_q.subject_id <> v_subject then
        raise exception 'a question on the paper is not from this subject' using errcode = '55000';
      end if;
      if v_q.status <> 'approved' then
        raise exception 'every question on the paper must be approved' using errcode = '55000';
      end if;
      if v_q.id = any (v_fixed) then
        raise exception 'a question is on the paper twice' using errcode = '55000';
      end if;
      v_fixed := v_fixed || v_q.id;
      v_total := v_total + v_q.marks;
    end if;
  end loop;
  for v_item in select * from jsonb_array_elements(p_exam.paper) loop
    if v_item ? 'draw' then
      select count(*) into v_n from qbk.questions q
       where q.subject_id = v_subject and q.status = 'approved' and q.marks = (v_item #>> '{draw,marks}')::numeric
         and (v_item #>> '{draw,difficulty}' is null or q.difficulty = (v_item #>> '{draw,difficulty}')::qbk.difficulty)
         and (v_item #>> '{draw,unitId}' is null or q.unit_id = (v_item #>> '{draw,unitId}')::uuid)
         and not q.id = any (v_fixed);
      if v_n < (v_item #>> '{draw,count}')::int then
        raise exception 'a random draw needs % approved questions of % marks but the bank has %',
          (v_item #>> '{draw,count}'), (v_item #>> '{draw,marks}')::float8, v_n using errcode = '55000';
      end if;
      v_total := v_total + (v_item #>> '{draw,count}')::int * (v_item #>> '{draw,marks}')::numeric;
    end if;
  end loop;
  if v_total <> v_max then
    raise exception 'the paper is worth % marks but the component is out of %', v_total::float8, v_max::float8 using errcode = '55000';
  end if;
end $$;

create or replace function onl.check_exam() returns trigger
language plpgsql as $$
declare
  c record;
begin
  if tg_op = 'INSERT' then
    select s.status, t.mode, s.programme_version_id into c
      from exm.scheme_components sc join exm.schemes s on s.id = sc.scheme_id join exm.exam_types t on t.id = sc.exam_type_id
     where sc.id = new.component_id;
    if c.status <> 'approved' then
      raise exception 'online exams can only be set for components of an approved assessment scheme' using errcode = '55000';
    end if;
    if c.mode <> 'online' then
      raise exception 'this component''s exam type is not an online exam' using errcode = '55000';
    end if;
    if (select programme_version_id from acad.batches where id = new.batch_id) <> c.programme_version_id then
      raise exception 'the batch is on another programme version' using errcode = '55000';
    end if;
    if new.status <> 'draft' then
      raise exception 'an online exam starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.component_id, new.batch_id) is distinct from (old.component_id, old.batch_id) then
    raise exception 'an online exam cannot move to another component or batch' using errcode = '55000';
  end if;
  if old.status <> 'draft' and (new.paper, new.duration_minutes, new.attempts_allowed, new.score_policy, new.shuffle_questions, new.shuffle_options, new.opens_at)
       is distinct from (old.paper, old.duration_minutes, old.attempts_allowed, old.score_policy, old.shuffle_questions, old.shuffle_options, old.opens_at) then
    raise exception 'once published, only the title, instructions, closing time, late grace and answer display can change' using errcode = '55000';
  end if;
  if old.status <> 'draft' and new.status = 'draft' then
    raise exception 'a published exam cannot go back to draft' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'published' then
    perform onl.check_paper(new);
    new.published_at := now();
  end if;
  if new.results_released_at is not null and old.results_released_at is null and new.status <> 'closed' then
    raise exception 'close the exam before releasing results' using errcode = '55000';
  end if;
  return new;
end $$;

create table onl.attempts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  exam_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  attempt_no int not null check (attempt_no >= 1),
  session_id uuid,
  ip text,
  started_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  submitted_at timestamptz,
  status onl.attempt_status not null default 'in_progress',
  auto_submitted boolean not null default false,
  is_late boolean not null default false,
  -- Totals: filled when submitted; total_marks waits until every answer needing a teacher is marked.
  auto_marks numeric(7, 2),
  manual_marks numeric(7, 2),
  total_marks numeric(7, 2),
  pending_manual int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (exam_id, enrolment_id, attempt_no),
  unique (id, institution_id),
  foreign key (exam_id, institution_id) references onl.exams (id, institution_id)
);
create unique index attempts_one_open on onl.attempts (exam_id, enrolment_id) where status = 'in_progress';

create table onl.attempt_questions (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  attempt_id uuid not null,
  position int not null,
  question_id uuid not null references qbk.questions (id),
  -- The option keys in the order this student sees them.
  option_order text[] not null default '{}',
  response jsonb,
  saved_at timestamptz,
  marked_for_review boolean not null default false,
  auto_marks numeric(6, 2),
  manual_marks numeric(6, 2),
  feedback text check (length(feedback) <= 5000),
  evaluated_by uuid references iam.users (id),
  evaluated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (attempt_id, position),
  unique (attempt_id, question_id),
  foreign key (attempt_id, institution_id) references onl.attempts (id, institution_id)
);

-- EXM-05: start, resume, autosave, focus loss, IP change and submission.
create table onl.events (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  attempt_id uuid not null,
  kind text not null check (kind in ('start', 'resume', 'autosave', 'blur', 'focus', 'ip_change', 'session_change', 'submit', 'auto_submit', 'late_save_refused')),
  at timestamptz not null default clock_timestamp(),
  ip text,
  session_id uuid,
  detail jsonb,
  foreign key (attempt_id, institution_id) references onl.attempts (id, institution_id)
);
create index events_attempt_idx on onl.events (attempt_id, at);

-- Marks for one answer. Null: a teacher marks it. Unanswered: 0. Wrong objective answer: minus the
-- negative marks.
create or replace function onl.grade(q qbk.questions, p_response jsonb) returns numeric
language plpgsql immutable as $$
declare
  v_ok boolean;
begin
  if p_response is null or p_response = 'null'::jsonb or p_response = '""'::jsonb or p_response = '[]'::jsonb then
    return 0;
  end if;
  if not qbk.objective(q.type) then
    return null;
  end if;
  v_ok := case q.type
    when 'mcq' then p_response = q.answer
    when 'tf' then p_response = q.answer
    when 'msq' then jsonb_typeof(p_response) = 'array'
      and (select coalesce(array_agg(x order by x), '{}') from (select distinct jsonb_array_elements_text(p_response) x) a)
        = (select coalesce(array_agg(x order by x), '{}') from (select distinct jsonb_array_elements_text(q.answer) x) b)
    when 'fib' then jsonb_typeof(p_response) = 'string'
      and exists (select 1 from jsonb_array_elements_text(q.answer) a
                   where lower(regexp_replace(btrim(a), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(p_response #>> '{}'), '\s+', ' ', 'g')))
    when 'numerical' then jsonb_typeof(p_response) = 'number'
      and abs((p_response #>> '{}')::numeric - (q.answer ->> 'value')::numeric) <= (q.answer ->> 'tolerance')::numeric
  end;
  return case when v_ok then q.marks else -q.negative_marks end;
end $$;

-- Totals of an attempt: auto plus manual marks, never below zero, once nothing waits for a teacher.
create or replace function onl.total(p_attempt uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update onl.attempts a set
    auto_marks = t.auto, manual_marks = t.manual, pending_manual = t.pending,
    total_marks = case when t.pending = 0 then greatest(0, t.auto + t.manual) end
    from (
      select coalesce(sum(auto_marks), 0) as auto, coalesce(sum(manual_marks), 0) as manual,
             count(*) filter (where auto_marks is null and manual_marks is null)::int as pending
        from onl.attempt_questions where attempt_id = p_attempt
    ) t
   where a.id = p_attempt;
end $$;

-- Submits an attempt (by the student, or automatically once its time is up) and marks what it can.
create or replace function onl.finish(p_attempt uuid, p_auto boolean) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
  e onl.exams;
begin
  select * into a from onl.attempts where id = p_attempt for update;
  if a.status <> 'in_progress' then
    return;
  end if;
  select * into e from onl.exams where id = a.exam_id;
  update onl.attempt_questions aq set auto_marks = onl.grade(q, aq.response)
    from qbk.questions q where q.id = aq.question_id and aq.attempt_id = p_attempt;
  update onl.attempts set status = 'submitted', auto_submitted = p_auto,
         submitted_at = case when p_auto then least(now(), deadline_at) else now() end,
         -- Late: an answer was saved in the grace period after the deadline.
         is_late = exists (select 1 from onl.attempt_questions aq where aq.attempt_id = p_attempt and aq.saved_at > a.deadline_at)
   where id = p_attempt;
  perform onl.total(p_attempt);
  insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id)
  values (a.group_id, a.institution_id, a.id, case when p_auto then 'auto_submit' else 'submit' end,
          nullif(current_setting('app.ip', true), ''), nullif(current_setting('app.session_id', true), '')::uuid);
end $$;

-- Attempts whose time (and grace) has run out are submitted automatically when anyone next looks.
create or replace function onl.expire(p_exam uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r record;
begin
  for r in
    select a.id from onl.attempts a join onl.exams e on e.id = a.exam_id
     where a.exam_id = p_exam and a.status = 'in_progress'
       and (now() > a.deadline_at + make_interval(mins => e.late_grace_minutes) or e.status = 'closed')
  loop
    perform onl.finish(r.id, true);
  end loop;
end $$;

-- Staff screens call this to submit timed-out attempts of an exam they can see.
create or replace function onl.expire_visible(p_exam uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if exists (select 1 from onl.exams where id = p_exam and app.can_see(group_id, institution_id)) then
    perform onl.expire(p_exam);
  end if;
end $$;

-- A teacher's marks for an answer that needs one.
create or replace function onl.check_answer_marks() returns trigger
language plpgsql as $$
declare
  q record;
begin
  if (new.response, new.question_id, new.option_order, new.position) is distinct from (old.response, old.question_id, old.option_order, old.position)
     and (select status from onl.attempts where id = new.attempt_id) <> 'in_progress' then
    raise exception 'a submitted answer cannot change' using errcode = '55000';
  end if;
  if new.manual_marks is distinct from old.manual_marks or new.feedback is distinct from old.feedback then
    select type, marks into q from qbk.questions where id = new.question_id;
    if qbk.objective(q.type) then
      raise exception 'this question is marked automatically' using errcode = '55000';
    end if;
    if (select status from onl.attempts where id = new.attempt_id) <> 'submitted' then
      raise exception 'the attempt has not been submitted yet' using errcode = '55000';
    end if;
    if new.manual_marks is not null and (new.manual_marks < 0 or new.manual_marks > q.marks) then
      raise exception 'marks must be between 0 and %', q.marks using errcode = '55000';
    end if;
    new.evaluated_by := app.current_user_id();
    new.evaluated_at := now();
  end if;
  return new;
end $$;

create or replace function onl.retotal() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.manual_marks is distinct from old.manual_marks then
    perform onl.total(new.attempt_id);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Triggers, audit, RLS, grants

create trigger check_question before insert or update on qbk.questions for each row execute function qbk.check_question();
create trigger check_exam before insert or update on onl.exams for each row execute function onl.check_exam();
create trigger check_answer_marks before update on onl.attempt_questions for each row execute function onl.check_answer_marks();
create trigger retotal after update on onl.attempt_questions for each row execute function onl.retotal();

do $$
declare t text;
begin
  foreach t in array array['qbk.questions', 'onl.exams'] loop
    execute format('create trigger touch before update on %s for each row execute function app.touch_row()', t);
    execute format('create trigger audit after insert or update or delete on %s for each row execute function ops.audit_row()', t);
  end loop;
  foreach t in array array['qbk.questions', 'onl.exams', 'onl.attempts', 'onl.attempt_questions', 'onl.events'] loop
    execute format('alter table %s enable row level security', t);
    execute format($p$create policy rw on %s for all
      using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id))$p$, t);
  end loop;
end $$;
-- Attempts change on every autosave, so only submissions and teachers' marks are audited.
create trigger audit after insert or delete on onl.attempts for each row execute function ops.audit_row();
create trigger audit_submit after update of status on onl.attempts for each row execute function ops.audit_row();
create trigger audit_marks after update of manual_marks, feedback on onl.attempt_questions for each row execute function ops.audit_row();

create or replace function onl.touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end $$;
create trigger touch before update on onl.attempts for each row execute function onl.touch();
create trigger touch before update on onl.attempt_questions for each row execute function onl.touch();

grant select, insert, update on qbk.questions, onl.exams to ucmaqs_app;
grant select on onl.attempts, onl.events to ucmaqs_app;
grant select, update (manual_marks, feedback) on onl.attempt_questions to ucmaqs_app;
-- Students act only through portal.*; staff submit timed-out attempts through onl.expire_visible.
revoke execute on function onl.total(uuid), onl.finish(uuid, boolean), onl.expire(uuid) from public;
grant execute on function onl.expire_visible(uuid) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Permissions

insert into iam.permissions (code, module, description, requires_mfa) values
  ('qbk.question.view',       'qbk', 'View the question bank, including answers', false),
  ('qbk.question.manage_own', 'qbk', 'Write questions for subjects you teach', false),
  ('qbk.question.manage_any', 'qbk', 'Write questions for any subject in scope', false),
  ('qbk.question.approve',    'qbk', 'Approve and retire questions', false);

insert into iam.role_permissions (role_id, permission_code)
select r.id, p.code from iam.roles r cross join iam.permissions p
 where r.code = 'super_admin' and r.group_id is null and p.module = 'qbk';

with grants (role_code, perms) as (values
  ('group_admin', array['qbk.question.view', 'qbk.question.manage_own', 'qbk.question.manage_any', 'qbk.question.approve']),
  ('institution_admin', array['qbk.question.view', 'qbk.question.manage_own', 'qbk.question.manage_any', 'qbk.question.approve']),
  ('exam_controller', array['qbk.question.view', 'qbk.question.manage_any', 'qbk.question.approve']),
  ('hod', array['qbk.question.view', 'qbk.question.manage_own', 'qbk.question.approve']),
  ('faculty', array['qbk.question.view', 'qbk.question.manage_own']),
  ('iqac_coordinator', array['qbk.question.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null;

-- ---------------------------------------------------------------------------
-- Student portal: own online exams. Each function checks the enrolment is the signed-in
-- student's, that the exam is for their batch and published, and uses the server's clock.

create or replace function portal.exam_for(p_enrolment uuid, p_exam uuid) returns onl.exams
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  x onl.exams;
begin
  perform portal.assert_mine(p_enrolment);
  select e.* into x from onl.exams e join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id
   where e.id = p_exam and e.status <> 'draft' and en.status in ('admitted', 'active');
  if x.id is null then
    raise exception 'exam not found' using errcode = 'P0002';
  end if;
  return x;
end $$;

create or replace function portal.attempt_for(p_enrolment uuid, p_attempt uuid) returns onl.attempts
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
begin
  perform portal.assert_mine(p_enrolment);
  select * into a from onl.attempts where id = p_attempt and enrolment_id = p_enrolment;
  if a.id is null then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  return a;
end $$;

-- The number of questions on a paper.
create or replace function onl.question_count(p_paper jsonb) returns int
language sql immutable as $$
  select coalesce(sum(case when i ? 'draw' then (i #>> '{draw,count}')::int else 1 end), 0)::int from jsonb_array_elements(p_paper) i
$$;

create or replace function portal.my_exams(p_enrolment uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r record;
begin
  perform portal.assert_mine(p_enrolment);
  for r in select e.id from onl.exams e join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id where e.status <> 'draft' loop
    perform onl.expire(r.id);
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id, 'title', e.title, 'subjectCode', sub.code, 'subjectName', sub.name, 'opensAt', e.opens_at, 'closesAt', e.closes_at,
      'durationMinutes', e.duration_minutes, 'attemptsAllowed', e.attempts_allowed, 'status', e.status,
      'attemptsUsed', (select count(*) from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment),
      'inProgress', exists (select 1 from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment and a.status = 'in_progress'),
      'released', e.results_released_at is not null,
      'score', case when e.results_released_at is not null then (
        select case when e.score_policy = 'best' then max(a.total_marks) else (array_agg(a.total_marks order by a.attempt_no desc))[1] end
          from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment and a.status = 'submitted') end,
      'maxMarks', c.max_marks
    ) order by e.opens_at desc)
      from onl.exams e
      join stu.enrolments en on en.id = p_enrolment and en.batch_id = e.batch_id and en.status in ('admitted', 'active')
      join exm.scheme_components c on c.id = e.component_id
      join exm.schemes s on s.id = c.scheme_id
      join acad.subjects sub on sub.id = s.subject_id
     where e.status <> 'draft'
  ), '[]'::jsonb);
end $$;

-- Pre-exam information and this student's attempts.
create or replace function portal.my_exam(p_enrolment uuid, p_exam uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e onl.exams;
begin
  e := portal.exam_for(p_enrolment, p_exam);
  perform onl.expire(e.id);
  return (
    select jsonb_build_object(
      'id', e.id, 'title', e.title, 'instructions', e.instructions, 'opensAt', e.opens_at, 'closesAt', e.closes_at,
      'durationMinutes', e.duration_minutes, 'attemptsAllowed', e.attempts_allowed, 'scorePolicy', e.score_policy, 'status', e.status,
      'questionCount', onl.question_count(e.paper), 'maxMarks', c.max_marks, 'subjectCode', sub.code, 'subjectName', sub.name,
      'negativeMarking', exists (
        select 1 from jsonb_array_elements(e.paper) i join qbk.questions q on q.id = (i ->> 'questionId')::uuid where q.negative_marks > 0
      ) or exists (
        select 1 from onl.attempts a join onl.attempt_questions aq on aq.attempt_id = a.id join qbk.questions q on q.id = aq.question_id
         where a.exam_id = e.id and q.negative_marks > 0
      ) or exists (
        select 1 from jsonb_array_elements(e.paper) i join qbk.questions q
          on i ? 'draw' and q.subject_id = sub.id and q.status = 'approved' and q.marks = (i #>> '{draw,marks}')::numeric
         where q.negative_marks > 0
      ),
      'released', e.results_released_at is not null,
      'now', now(),
      'attempts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', a.id, 'attemptNo', a.attempt_no, 'status', a.status, 'startedAt', a.started_at, 'deadlineAt', a.deadline_at,
          'submittedAt', a.submitted_at, 'autoSubmitted', a.auto_submitted, 'isLate', a.is_late,
          'totalMarks', case when e.results_released_at is not null then a.total_marks end
        ) order by a.attempt_no)
          from onl.attempts a where a.exam_id = e.id and a.enrolment_id = p_enrolment
      ), '[]'::jsonb)
    )
      from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id join acad.subjects sub on sub.id = s.subject_id
     where c.id = e.component_id
  );
end $$;

-- Starts a new attempt, or resumes the open one. Questions are drawn and ordered with the attempt id
-- as the seed, so a resumed attempt shows the same paper.
create or replace function portal.start_attempt(p_enrolment uuid, p_exam uuid, p_session uuid, p_ip text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e onl.exams;
  a onl.attempts;
  v_used int;
  v_id uuid;
  v_subject uuid;
  v_item jsonb;
  v_fixed uuid[] := '{}';
  v_pos int := 0;
  v_picked uuid[] := '{}';
  v_seq int[] := '{}';
begin
  e := portal.exam_for(p_enrolment, p_exam);
  perform onl.expire(e.id);
  select * into a from onl.attempts where exam_id = e.id and enrolment_id = p_enrolment and status = 'in_progress';
  if a.id is not null then
    if a.session_id is distinct from p_session then
      insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, 'session_change', p_ip, p_session);
      update onl.attempts set session_id = p_session where id = a.id;
    end if;
    if a.ip is distinct from p_ip then
      insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id, detail)
      values (a.group_id, a.institution_id, a.id, 'ip_change', p_ip, p_session, jsonb_build_object('from', a.ip));
      update onl.attempts set ip = p_ip where id = a.id;
    end if;
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, 'resume', p_ip, p_session);
    return a.id;
  end if;
  if e.status <> 'published' or now() < e.opens_at or now() >= e.closes_at then
    raise exception 'this exam is not open now' using errcode = '55000';
  end if;
  select count(*) into v_used from onl.attempts where exam_id = e.id and enrolment_id = p_enrolment;
  if v_used >= e.attempts_allowed then
    raise exception 'you have used all % attempts', e.attempts_allowed using errcode = '55000';
  end if;

  v_id := app.uuid_v7();
  insert into onl.attempts (id, group_id, institution_id, exam_id, enrolment_id, attempt_no, session_id, ip, deadline_at)
  values (v_id, e.group_id, e.institution_id, e.id, p_enrolment, v_used + 1, p_session, p_ip,
          least(now() + make_interval(mins => e.duration_minutes), e.closes_at));

  v_subject := onl.subject_of(e.component_id);
  for v_item in select * from jsonb_array_elements(e.paper) loop
    if v_item ? 'questionId' then
      v_fixed := v_fixed || (v_item ->> 'questionId')::uuid;
    end if;
  end loop;
  for v_item in select value from jsonb_array_elements(e.paper) loop
    v_pos := v_pos + 1;
    if v_item ? 'questionId' then
      v_picked := v_picked || (v_item ->> 'questionId')::uuid;
      v_seq := v_seq || v_pos * 1000;
    else
      select v_picked || coalesce(array_agg(d.id order by d.n), '{}'), v_seq || coalesce(array_agg(v_pos * 1000 + d.n::int order by d.n), '{}')
        into v_picked, v_seq
        from (
          select q.id, row_number() over (order by md5(v_id::text || q.id::text)) as n
            from qbk.questions q
           where q.subject_id = v_subject and q.status = 'approved' and q.marks = (v_item #>> '{draw,marks}')::numeric
             and (v_item #>> '{draw,difficulty}' is null or q.difficulty = (v_item #>> '{draw,difficulty}')::qbk.difficulty)
             and (v_item #>> '{draw,unitId}' is null or q.unit_id = (v_item #>> '{draw,unitId}')::uuid)
             and not q.id = any (v_fixed)
             and not q.id = any (v_picked)
           order by md5(v_id::text || q.id::text)
           limit (v_item #>> '{draw,count}')::int
        ) d;
    end if;
  end loop;
  if coalesce(cardinality(v_picked), 0) <> onl.question_count(e.paper) then
    raise exception 'the question bank no longer has enough approved questions for this paper; tell your teacher' using errcode = '55000';
  end if;

  insert into onl.attempt_questions (group_id, institution_id, attempt_id, position, question_id, option_order)
  select e.group_id, e.institution_id, v_id,
         row_number() over (order by case when e.shuffle_questions then md5(v_id::text || p.question_id::text || 'q') end, p.seq),
         p.question_id,
         coalesce((select array_agg(o ->> 'key' order by case when e.shuffle_options then md5(v_id::text || p.question_id::text || (o ->> 'key')) end, n)
                     from jsonb_array_elements(q.options) with ordinality as t(o, n)), '{}')
    from unnest(v_picked, v_seq) as p(question_id, seq) join qbk.questions q on q.id = p.question_id;

  insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (e.group_id, e.institution_id, v_id, 'start', p_ip, p_session);
  return v_id;
end $$;

-- The questions of an attempt, without answers, in the student's order.
create or replace function portal.my_attempt(p_enrolment uuid, p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
  e onl.exams;
  v_review boolean;
begin
  a := portal.attempt_for(p_enrolment, p_attempt);
  perform onl.expire(a.exam_id);
  select * into a from onl.attempts where id = a.id;
  select * into e from onl.exams where id = a.exam_id;
  v_review := a.status = 'submitted' and e.results_released_at is not null;
  return jsonb_build_object(
    'id', a.id, 'examId', e.id, 'title', e.title, 'attemptNo', a.attempt_no, 'status', a.status, 'startedAt', a.started_at,
    'deadlineAt', a.deadline_at, 'submittedAt', a.submitted_at, 'autoSubmitted', a.auto_submitted, 'isLate', a.is_late, 'now', now(),
    'released', e.results_released_at is not null,
    'totalMarks', case when v_review then a.total_marks end,
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'position', aq.position, 'type', q.type, 'body', q.body, 'marks', q.marks, 'negativeMarks', q.negative_marks,
        'options', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'text', (select o ->> 'text' from jsonb_array_elements(q.options) o where o ->> 'key' = k)) order by n), '[]')
                      from unnest(aq.option_order) with ordinality as t(k, n)),
        'response', aq.response, 'markedForReview', aq.marked_for_review,
        'awarded', case when v_review then coalesce(aq.manual_marks, aq.auto_marks) end,
        'feedback', case when v_review then aq.feedback end,
        'answer', case when v_review and e.show_answers then q.answer end,
        'explanation', case when v_review and e.show_answers then q.explanation end
      ) order by aq.position)
        from onl.attempt_questions aq join qbk.questions q on q.id = aq.question_id where aq.attempt_id = a.id
    ), '[]'::jsonb)
  );
end $$;

-- Autosave: the answers given so far. Refused after the deadline and grace.
create or replace function portal.save_answers(p_enrolment uuid, p_attempt uuid, p_answers jsonb, p_session uuid, p_ip text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
  e onl.exams;
  v_item jsonb;
  v_q record;
  v_resp jsonb;
begin
  a := portal.attempt_for(p_enrolment, p_attempt);
  select * into e from onl.exams where id = a.exam_id;
  if a.status <> 'in_progress' then
    raise exception 'this attempt has been submitted' using errcode = '55000';
  end if;
  if now() > a.deadline_at + make_interval(mins => e.late_grace_minutes) or e.status = 'closed' then
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, 'late_save_refused', p_ip, p_session);
    perform onl.finish(a.id, true);
    -- Not an exception: that would undo the automatic submission.
    return jsonb_build_object('closed', true);
  end if;
  if a.session_id is distinct from p_session then
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, 'session_change', p_ip, p_session);
    update onl.attempts set session_id = p_session where id = a.id;
  end if;
  if a.ip is distinct from p_ip then
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id, detail)
    values (a.group_id, a.institution_id, a.id, 'ip_change', p_ip, p_session, jsonb_build_object('from', a.ip));
    update onl.attempts set ip = p_ip where id = a.id;
  end if;
  for v_item in select * from jsonb_array_elements(p_answers) loop
    select q.type, aq.option_order into v_q
      from onl.attempt_questions aq join qbk.questions q on q.id = aq.question_id
     where aq.attempt_id = a.id and aq.question_id = (v_item ->> 'questionId')::uuid;
    if v_q.type is null then
      raise exception 'question not found' using errcode = 'P0002';
    end if;
    v_resp := v_item -> 'response';
    if v_resp is not null and v_resp <> 'null'::jsonb then
      -- The shape must fit the question type; option keys must be this question's.
      if (v_q.type in ('mcq') and not (jsonb_typeof(v_resp) = 'string' and (v_resp #>> '{}') = any (v_q.option_order)))
         or (v_q.type = 'msq' and not (jsonb_typeof(v_resp) = 'array'
               and not exists (select 1 from jsonb_array_elements(v_resp) x where jsonb_typeof(x) <> 'string' or not (x #>> '{}') = any (v_q.option_order))))
         or (v_q.type = 'tf' and jsonb_typeof(v_resp) <> 'boolean')
         or (v_q.type = 'numerical' and jsonb_typeof(v_resp) <> 'number')
         or (v_q.type not in ('mcq', 'msq', 'tf', 'numerical') and (jsonb_typeof(v_resp) <> 'string' or length(v_resp #>> '{}') > 20000)) then
        raise exception 'an answer does not fit its question' using errcode = '22023';
      end if;
    end if;
    update onl.attempt_questions set response = v_resp, saved_at = now(),
           marked_for_review = coalesce((v_item ->> 'markedForReview')::boolean, marked_for_review)
     where attempt_id = a.id and question_id = (v_item ->> 'questionId')::uuid
       and (response is distinct from v_resp or marked_for_review is distinct from coalesce((v_item ->> 'markedForReview')::boolean, marked_for_review));
  end loop;
  insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id, detail)
  values (a.group_id, a.institution_id, a.id, 'autosave', p_ip, p_session, jsonb_build_object('answers', jsonb_array_length(p_answers)));
  return jsonb_build_object('closed', false, 'savedAt', now(), 'deadlineAt', a.deadline_at);
end $$;

create or replace function portal.log_exam_event(p_enrolment uuid, p_attempt uuid, p_kind text, p_session uuid, p_ip text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
begin
  a := portal.attempt_for(p_enrolment, p_attempt);
  if p_kind not in ('blur', 'focus') then
    raise exception 'unknown event' using errcode = '22023';
  end if;
  if a.status = 'in_progress' then
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, p_kind, p_ip, p_session);
  end if;
end $$;

create or replace function portal.submit_attempt(p_enrolment uuid, p_attempt uuid, p_session uuid, p_ip text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
  e onl.exams;
begin
  a := portal.attempt_for(p_enrolment, p_attempt);
  select * into e from onl.exams where id = a.exam_id;
  if a.status <> 'in_progress' then
    raise exception 'this attempt has already been submitted' using errcode = '55000';
  end if;
  perform set_config('app.ip', coalesce(p_ip, ''), true);
  perform set_config('app.session_id', coalesce(p_session::text, ''), true);
  -- After the deadline (the student's screen submits when the timer runs out) it counts as automatic.
  perform onl.finish(a.id, now() > a.deadline_at or e.status = 'closed');
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
