-- EXM: sections in an online exam paper. A paper can be split into sections (for example "Section
-- A: objective questions", "Section B: answer any two"), each with a title, instructions and,
-- optionally, a choice: answer any N of its questions, where only the best N count. Every item
-- on a sectioned paper names its section; sections keep their order for the student and questions
-- are shuffled only within a section. A section with a choice has questions of equal marks, so the
-- paper is worth the sum of each section's counted marks. Sections are fixed once published.

alter table onl.exams add column if not exists sections jsonb not null default '[]' check (jsonb_typeof(sections) = 'array');
alter table onl.attempt_questions add column if not exists section_no int check (section_no >= 1);

-- Each section with the number of questions it draws and the marks it counts.
create or replace function onl.section_summary(p_exam onl.exams) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'title', s.value ->> 'title', 'instructions', coalesce(s.value ->> 'instructions', ''),
           'answerAny', (s.value ->> 'answerAny')::int,
           'questions', coalesce((select sum(case when i ? 'draw' then (i #>> '{draw,count}')::int else 1 end)
                                    from jsonb_array_elements(p_exam.paper) i where (i ->> 'section')::int = s.n), 0)
         ) order by s.n), '[]'::jsonb)
    from jsonb_array_elements(p_exam.sections) with ordinality as s(value, n)
$$;

-- Checks a paper against the bank, its sections and the component: every fixed question is approved
-- and in the subject, every draw has enough approved questions, and the counted marks add up to the
-- component's maximum.
create or replace function onl.check_paper(p_exam onl.exams) returns void
language plpgsql stable as $$
declare
  v_subject uuid := onl.subject_of(p_exam.component_id);
  v_sections int := jsonb_array_length(p_exam.sections);
  v_max numeric;
  v_total numeric := 0;
  v_item jsonb;
  v_q record;
  v_fixed uuid[] := '{}';
  v_n int;
  v_s int;
  v_any int;
  v_sec int[] := '{}';
  v_cnt int[] := '{}';
  v_mk numeric[] := '{}';
  v_r record;
begin
  select max_marks into v_max from exm.scheme_components where id = p_exam.component_id;
  if jsonb_array_length(p_exam.paper) = 0 then
    raise exception 'add questions to the paper first' using errcode = '55000';
  end if;
  for v_item in select * from jsonb_array_elements(p_exam.paper) loop
    v_s := (v_item ->> 'section')::int;
    if v_sections = 0 and v_s is not null then
      raise exception 'the paper has no sections, so its questions cannot name one' using errcode = '55000';
    end if;
    if v_sections > 0 and (v_s is null or v_s < 1 or v_s > v_sections) then
      raise exception 'every question on the paper must be in one of its sections' using errcode = '55000';
    end if;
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
      v_sec := v_sec || coalesce(v_s, 0);
      v_cnt := v_cnt || 1;
      v_mk := v_mk || v_q.marks;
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
      v_sec := v_sec || coalesce((v_item ->> 'section')::int, 0);
      v_cnt := v_cnt || (v_item #>> '{draw,count}')::int;
      v_mk := v_mk || (v_item #>> '{draw,marks}')::numeric;
    end if;
  end loop;
  if v_sections = 0 then
    select coalesce(sum(c * m), 0) into v_total from unnest(v_cnt, v_mk) as t(c, m);
  else
    for v_s in 1 .. v_sections loop
      v_any := (p_exam.sections -> (v_s - 1) ->> 'answerAny')::int;
      select coalesce(sum(c), 0) as n, coalesce(sum(c * m), 0) as marks, count(distinct m) as kinds, max(m) as each into v_r
        from unnest(v_sec, v_cnt, v_mk) as t(s, c, m) where s = v_s;
      if v_r.n = 0 then
        raise exception 'section % has no questions', v_s using errcode = '55000';
      end if;
      if v_any is null then
        v_total := v_total + v_r.marks;
      else
        if v_r.kinds > 1 then
          raise exception 'the questions of section % must carry equal marks, as only the best % count', v_s, v_any using errcode = '55000';
        end if;
        if v_any < 1 or v_any >= v_r.n then
          raise exception 'section % has % questions, so "answer any" must be from 1 to %', v_s, v_r.n, v_r.n - 1 using errcode = '55000';
        end if;
        v_total := v_total + v_any * v_r.each;
      end if;
    end loop;
  end if;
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
  if old.status <> 'draft' and (new.paper, new.sections, new.duration_minutes, new.attempts_allowed, new.score_policy, new.shuffle_questions, new.shuffle_options, new.opens_at)
       is distinct from (old.paper, old.sections, old.duration_minutes, old.attempts_allowed, old.score_policy, old.shuffle_questions, old.shuffle_options, old.opens_at) then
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

-- Totals of an attempt: auto plus manual marks, never below zero, once nothing waits for a teacher.
-- In a section where students answer any N, only the best N count.
create or replace function onl.total(p_attempt uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  update onl.attempts a set
    auto_marks = t.auto, manual_marks = t.manual, pending_manual = t.pending,
    total_marks = case when t.pending = 0 then greatest(0, t.auto + t.manual) end
    from (
      select coalesce(sum(x.auto_marks) filter (where x.counted), 0) as auto, coalesce(sum(x.manual_marks) filter (where x.counted), 0) as manual,
             count(*) filter (where x.auto_marks is null and x.manual_marks is null)::int as pending
        from onl.counted_answers(p_attempt) x
    ) t
   where a.id = p_attempt;
end $$;

-- Each answer of an attempt and whether it counts (always, unless its section's choice leaves it out).
create or replace function onl.counted_answers(p_attempt uuid)
returns table (question_id uuid, section_no int, auto_marks numeric, manual_marks numeric, counted boolean)
language sql stable set search_path = pg_catalog, pg_temp as $$
  select r.question_id, r.section_no, r.auto_marks, r.manual_marks, r.any_n is null or r.rn <= r.any_n
    from (
      select aq.question_id, aq.section_no, aq.auto_marks, aq.manual_marks,
             (e.sections -> (aq.section_no - 1) ->> 'answerAny')::int as any_n,
             row_number() over (partition by aq.section_no order by coalesce(aq.manual_marks, aq.auto_marks) desc nulls last, aq.position) as rn
        from onl.attempt_questions aq join onl.attempts a on a.id = aq.attempt_id join onl.exams e on e.id = a.exam_id
       where aq.attempt_id = p_attempt
    ) r
$$;
revoke execute on function onl.counted_answers(uuid) from public;
grant execute on function onl.counted_answers(uuid) to ucmaqs_app;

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
  v_sec int[] := '{}';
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
  return v_id;
end $$;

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
    'sections', e.sections,
    'totalMarks', case when v_review then a.total_marks end,
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'position', aq.position, 'type', q.type, 'body', q.body, 'marks', q.marks, 'negativeMarks', q.negative_marks,
        'hasImage', q.image_file_id is not null, 'imageAlt', q.image_alt, 'section', aq.section_no,
        'options', (select coalesce(jsonb_agg(jsonb_build_object('key', k, 'text', (select o ->> 'text' from jsonb_array_elements(q.options) o where o ->> 'key' = k)) order by n), '[]')
                      from unnest(aq.option_order) with ordinality as t(k, n)),
        'response', aq.response, 'markedForReview', aq.marked_for_review,
        'awarded', case when v_review then coalesce(aq.manual_marks, aq.auto_marks) end,
        'counts', case when v_review then (select c.counted from onl.counted_answers(a.id) c where c.question_id = q.id) end,
        'feedback', case when v_review then aq.feedback end,
        'answer', case when v_review and e.show_answers then q.answer end,
        'explanation', case when v_review and e.show_answers then q.explanation end
      ) order by aq.position)
        from onl.attempt_questions aq join qbk.questions q on q.id = aq.question_id where aq.attempt_id = a.id
    ), '[]'::jsonb)
  );
end $$;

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
      'questionCount', onl.question_count(e.paper), 'maxMarks', c.max_marks, 'sections', onl.section_summary(e), 'subjectCode', sub.code, 'subjectName', sub.name,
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
