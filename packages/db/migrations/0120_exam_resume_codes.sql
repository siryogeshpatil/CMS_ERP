-- EXM-05: resume codes from the invigilator. An online exam can ask that an attempt continues
-- only on the device and sign-in it started on. Opening it anywhere else (another phone, or after
-- signing in again) needs a six-digit code that the exam's teacher gives out for that attempt: it
-- works once, within 15 minutes, and five wrong tries spend it. Only a hash of the code is kept.
-- Giving, using and refusing a code are logged with the attempt.

alter table onl.exams add column resume_code_required boolean not null default false;

alter table onl.events drop constraint events_kind_check;
alter table onl.events add constraint events_kind_check check (kind in (
  'start', 'resume', 'autosave', 'blur', 'focus', 'ip_change', 'session_change', 'submit', 'auto_submit', 'late_save_refused',
  'resume_code_issued', 'resume_code_used', 'resume_code_refused'));

create table onl.resume_codes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  attempt_id uuid not null,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  issued_by uuid not null references iam.users (id),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  failed_tries int not null default 0,
  used_at timestamptz,
  used_session_id uuid,
  foreign key (attempt_id, institution_id) references onl.attempts (id, institution_id)
);
create index resume_codes_attempt_idx on onl.resume_codes (attempt_id, issued_at desc);
alter table onl.resume_codes enable row level security;
create policy read on onl.resume_codes for select using (app.can_see(group_id, institution_id));
grant select on onl.resume_codes to ucmaqs_app;
create trigger audit after insert on onl.resume_codes for each row execute function ops.audit_row();

-- Refuses an attempt's use from another device or sign-in when the exam asks for resume codes.
create or replace function onl.assert_device(a onl.attempts, p_session uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if a.status = 'in_progress' and a.session_id is distinct from p_session
     and (select resume_code_required from onl.exams where id = a.exam_id) then
    raise exception 'this attempt is open on another device or sign-in; ask your invigilator for a resume code' using errcode = '55000';
  end if;
end $$;
revoke execute on function onl.assert_device(onl.attempts, uuid) from public;

-- The same check for reading an attempt: the student's own attempt from this sign-in.
create or replace function portal.check_attempt_device(p_enrolment uuid, p_attempt uuid, p_session uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform onl.assert_device(portal.attempt_for(p_enrolment, p_attempt), p_session);
end $$;

-- Gives a new code for an open attempt (any earlier unused code stops working). The API checks the
-- caller manages the exam, makes the code and sends only its hash.
create or replace function onl.issue_resume_code(p_attempt uuid, p_code_hash text) returns timestamptz
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
  e onl.exams;
  v_expires timestamptz := now() + interval '15 minutes';
begin
  select * into a from onl.attempts where id = p_attempt for update;
  if a.id is null or not app.can_see(a.group_id, a.institution_id) then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  select * into e from onl.exams where id = a.exam_id;
  if not e.resume_code_required then
    raise exception 'this exam does not ask for resume codes' using errcode = '55000';
  end if;
  if a.status <> 'in_progress' then
    raise exception 'only an attempt in progress can be continued' using errcode = '55000';
  end if;
  update onl.resume_codes set expires_at = least(expires_at, now()) where attempt_id = a.id and used_at is null;
  insert into onl.resume_codes (group_id, institution_id, attempt_id, code_hash, issued_by, expires_at)
  values (a.group_id, a.institution_id, a.id, p_code_hash, app.current_user_id(), v_expires);
  insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id, detail)
  values (a.group_id, a.institution_id, a.id, 'resume_code_issued', nullif(current_setting('app.ip', true), ''), null,
          jsonb_build_object('issuedBy', app.current_user_id()));
  return v_expires;
end $$;
revoke execute on function onl.issue_resume_code(uuid, text) from public;
grant execute on function onl.issue_resume_code(uuid, text) to ucmaqs_app;

drop function portal.start_attempt(uuid, uuid, uuid, text);
create or replace function portal.start_attempt(p_enrolment uuid, p_exam uuid, p_session uuid, p_ip text, p_code_hash text) returns jsonb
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
  v_sec int[] := '{}';
  v_code onl.resume_codes;
begin
  e := portal.exam_for(p_enrolment, p_exam);
  perform onl.expire(e.id);
  select * into a from onl.attempts where exam_id = e.id and enrolment_id = p_enrolment and status = 'in_progress';
  if a.id is not null then
    -- Continuing on another device or sign-in may need a code from the invigilator.
    if e.resume_code_required and a.session_id is distinct from p_session then
      if p_code_hash is null then
        return jsonb_build_object('refused', 'code_required', 'attemptId', a.id);
      end if;
      select * into v_code from onl.resume_codes
       where attempt_id = a.id and used_at is null and expires_at > now() and failed_tries < 5
       order by issued_at desc limit 1;
      if v_code.id is null or v_code.code_hash <> p_code_hash then
        if v_code.id is not null then
          update onl.resume_codes set failed_tries = failed_tries + 1 where id = v_code.id;
        end if;
        insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id)
        values (a.group_id, a.institution_id, a.id, 'resume_code_refused', p_ip, p_session);
        return jsonb_build_object('refused', 'code_wrong', 'attemptId', a.id);
      end if;
      update onl.resume_codes set used_at = now(), used_session_id = p_session where id = v_code.id;
      insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id, detail)
      values (a.group_id, a.institution_id, a.id, 'resume_code_used', p_ip, p_session, jsonb_build_object('issuedBy', v_code.issued_by));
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
    insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (a.group_id, a.institution_id, a.id, 'resume', p_ip, p_session);
    return jsonb_build_object('attemptId', a.id);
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
      v_sec := v_sec || coalesce((v_item ->> 'section')::int, 0);
    else
      select v_picked || coalesce(array_agg(d.id order by d.n), '{}'), v_seq || coalesce(array_agg(v_pos * 1000 + d.n::int order by d.n), '{}'),
             v_sec || coalesce(array_agg(coalesce((v_item ->> 'section')::int, 0) order by d.n), '{}')
        into v_picked, v_seq, v_sec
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

  -- Sections keep their order; questions are shuffled within each.
  insert into onl.attempt_questions (group_id, institution_id, attempt_id, position, question_id, section_no, option_order)
  select e.group_id, e.institution_id, v_id,
         row_number() over (order by p.sec, case when e.shuffle_questions then md5(v_id::text || p.question_id::text || 'q') end, p.seq),
         p.question_id, nullif(p.sec, 0),
         coalesce((select array_agg(o ->> 'key' order by case when e.shuffle_options then md5(v_id::text || p.question_id::text || (o ->> 'key')) end, n)
                     from jsonb_array_elements(q.options) with ordinality as t(o, n)), '{}')
    from unnest(v_picked, v_seq, v_sec) as p(question_id, seq, sec) join qbk.questions q on q.id = p.question_id;

  insert into onl.events (group_id, institution_id, attempt_id, kind, ip, session_id) values (e.group_id, e.institution_id, v_id, 'start', p_ip, p_session);
  return jsonb_build_object('attemptId', v_id);
end $$;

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
  perform onl.assert_device(a, p_session);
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
    perform onl.assert_device(a, p_session);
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
  perform onl.assert_device(a, p_session);
  perform set_config('app.ip', coalesce(p_ip, ''), true);
  perform set_config('app.session_id', coalesce(p_session::text, ''), true);
  -- After the deadline (the student's screen submits when the timer runs out) it counts as automatic.
  perform onl.finish(a.id, now() > a.deadline_at or e.status = 'closed');
end $$;

revoke execute on all functions in schema portal from public;
grant execute on all functions in schema portal to ucmaqs_app;
