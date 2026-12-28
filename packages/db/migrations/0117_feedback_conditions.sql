-- FB-01: questions shown only on a condition. A question can carry showIf: the code of an earlier
-- choice, yes/no or rating question and the answers that show it (for a several-choice question,
-- any of them chosen). The student sees it only then; a hidden question is never required and may
-- not be answered, and a question that depends on a hidden one is hidden too. The API checks the
-- condition when the form is saved; the database applies it to every answer.

-- Whether a question is shown, given the answers accepted for the questions before it.
create or replace function fbk.question_shown(p_question jsonb, p_given jsonb) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case
    when p_question -> 'showIf' is null or p_question -> 'showIf' = 'null'::jsonb then true
    else coalesce((
      select case jsonb_typeof(g)
               when 'array' then exists (select 1 from jsonb_array_elements(g) x where (p_question -> 'showIf' -> 'answers') @> jsonb_build_array(x))
               when 'string' then (p_question -> 'showIf' -> 'answers') @> jsonb_build_array(g)
               when 'number' then exists (select 1 from jsonb_array_elements(p_question -> 'showIf' -> 'answers') x
                                           where jsonb_typeof(x) = 'number' and (x #>> '{}')::numeric = (g #>> '{}')::numeric)
               else false end
        from (select p_given -> (p_question -> 'showIf' ->> 'code') as g) s
       where s.g is not null), false)
  end
$$;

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
  -- The answers accepted so far, which decide whether a later question is shown.
  v_given jsonb := '{}'::jsonb;
  v_shown boolean;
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
    v_shown := fbk.question_shown(q, v_given);
    if not v_shown then
      if not (a is null or a = 'null'::jsonb or a = '""'::jsonb or a = '[]'::jsonb) then
        raise exception 'an answer is for a question that is not shown for your earlier answers' using errcode = '22023';
      end if;
      continue;
    end if;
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
    v_given := v_given || jsonb_build_object(q ->> 'code', a);
  end loop;
  update fbk.eligibility set used_at = now() where id = x.id;
  return now();
end $$;
