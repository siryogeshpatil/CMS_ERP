-- QBK: a picture in a question (a diagram, a graph, a circuit). A question can carry one PNG or
-- JPEG image, kept in files.objects like other uploads, with a description for screen readers.
-- The image is part of the question's content: once students have seen the question it cannot
-- change, and a new version starts with the same image. Students see it only through their own
-- attempt.

alter table qbk.questions
  add column image_file_id uuid references files.objects (id),
  add column image_alt text check (length(image_alt) <= 500);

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

  if new.image_file_id is not null and not exists (
    select 1 from files.objects where id = new.image_file_id and institution_id = new.institution_id and kind in ('png', 'jpg')) then
    raise exception 'the image is not a picture stored for this institution' using errcode = '55000';
  end if;
  if new.image_file_id is null then
    new.image_alt := null;
  end if;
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
                        new.bloom_level, new.co_ids, new.explanation, new.image_file_id, new.image_alt)
    is distinct from (old.unit_id, old.topic_id, old.type, old.body, old.options, old.answer, old.marks, old.negative_marks, old.difficulty,
                      old.bloom_level, old.co_ids, old.explanation, old.image_file_id, old.image_alt);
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

-- Stores an uploaded picture's record for a question the caller can see. The API checks the
-- caller may change the question and sets it in the same transaction.
create or replace function qbk.store_image(p_question uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  q qbk.questions;
  v_id uuid;
begin
  select * into q from qbk.questions where id = p_question;
  if q.id is null or not app.can_see(q.group_id, q.institution_id) then
    raise exception 'question not found' using errcode = 'P0002';
  end if;
  if p_kind not in ('png', 'jpg') then
    raise exception 'a question''s image must be a PNG or JPEG picture' using errcode = '22023';
  end if;
  insert into files.objects (group_id, institution_id, uploaded_by, original_name, kind, media_type, size_bytes, sha256, storage_key)
  values (q.group_id, q.institution_id, app.current_user_id(), p_name, p_kind, p_media_type, p_size, p_sha256, p_key)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function qbk.store_image(uuid, text, text, text, bigint, text, text) from public;
grant execute on function qbk.store_image(uuid, text, text, text, bigint, text, text) to ucmaqs_app;

-- The stored picture of a question as the teacher or office sees it.
create or replace function qbk.image_of(p_question uuid) returns table (storage_key text, media_type text, size_bytes bigint)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select f.storage_key, f.media_type, f.size_bytes
    from qbk.questions q join files.objects f on f.id = q.image_file_id
   where q.id = p_question and app.can_see(q.group_id, q.institution_id)
$$;
revoke execute on function qbk.image_of(uuid) from public;
grant execute on function qbk.image_of(uuid) to ucmaqs_app;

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
        'hasImage', q.image_file_id is not null, 'imageAlt', q.image_alt,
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

-- The picture of a question in the student's own attempt.
create or replace function portal.my_question_image(p_enrolment uuid, p_attempt uuid, p_question uuid)
returns table (storage_key text, media_type text, size_bytes bigint)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a onl.attempts;
begin
  a := portal.attempt_for(p_enrolment, p_attempt);
  return query
    select f.storage_key, f.media_type, f.size_bytes
      from onl.attempt_questions aq join qbk.questions q on q.id = aq.question_id join files.objects f on f.id = q.image_file_id
     where aq.attempt_id = a.id and aq.question_id = p_question;
  if not found then
    raise exception 'image not found' using errcode = 'P0002';
  end if;
end $$;
revoke execute on function portal.my_question_image(uuid, uuid, uuid) from public;
grant execute on function portal.my_question_image(uuid, uuid, uuid) to ucmaqs_app;
