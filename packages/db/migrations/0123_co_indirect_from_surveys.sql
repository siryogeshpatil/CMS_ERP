-- QAC-03: indirect CO attainment from course-end surveys. A rating question of a feedback form can
-- name the course outcome it asks about (by its code, such as CO1). For a subject in a year, the
-- answers to those questions in feedback sent for that subject to batches of the programme version,
-- opening within the academic year, count: a respondent attains the outcome by rating it at or above
-- the target percentage of the scale. Results stay hidden, as in the feedback reports, until a form
-- has its minimum number and share of responses. The institution chooses how much direct
-- attainment weighs against this indirect attainment (for example 80:20); without a weight, CO
-- attainment stays direct only.

alter table obe.settings add column co_direct_weight numeric(5, 2) check (co_direct_weight between 0 and 100);

create or replace function obe.co_survey(p_scheme uuid, p_target numeric)
returns table (co_code text, respondents int, attained int, average_percent numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with s as (
    select sc.subject_id, sc.programme_version_id, y.start_date, y.end_date, n.timezone
      from exm.schemes sc join acad.academic_years y on y.id = sc.academic_year_id join org.institutions n on n.id = sc.institution_id
     where sc.id = p_scheme and app.can_see(sc.group_id, sc.institution_id)
  ), inst as (
    select i.id, i.form_id, i.version_id
      from fbk.instances i join s on s.subject_id = i.subject_id
      join acad.batches b on b.id = i.batch_id and b.programme_version_id = s.programme_version_id
     where (i.opens_at at time zone s.timezone)::date between s.start_date and s.end_date
  ), shown as (
    -- Each form's pooled responses must reach its threshold, as in its reports.
    select x.form_id
      from (select inst.form_id,
                   (select count(*) from fbk.eligibility e where e.instance_id in (select id from inst i2 where i2.form_id = inst.form_id)) as eligible,
                   (select count(*) from fbk.responses r where r.instance_id in (select id from inst i2 where i2.form_id = inst.form_id)) as received
              from inst group by inst.form_id) x
      join fbk.forms f on f.id = x.form_id
     where x.received >= greatest(f.min_responses, ceil(f.min_share_pct * x.eligible / 100.0))
  ), tagged as (
    select v.id as version_id, q ->> 'code' as question_code, q ->> 'outcome' as co_code,
           (select min((p ->> 'value')::numeric) from jsonb_array_elements(q -> 'scale') p) as lo,
           (select max((p ->> 'value')::numeric) from jsonb_array_elements(q -> 'scale') p) as hi
      from fbk.versions v cross join lateral jsonb_array_elements(v.questions) q
     where v.id in (select version_id from inst where form_id in (select form_id from shown))
       and q ->> 'type' = 'rating' and q ? 'outcome'
  ), rated as (
    -- One rating per respondent and outcome: the mean of their answers to the questions on it.
    select upper(t.co_code) as co_code, r.id, avg((a.value_num - t.lo) * 100 / nullif(t.hi - t.lo, 0)) as pct
      from inst
      join fbk.responses r on r.instance_id = inst.id
      join tagged t on t.version_id = r.version_id
      join fbk.answers a on a.response_id = r.id and a.question_code = t.question_code and a.value_num is not null
     where inst.form_id in (select form_id from shown)
     group by upper(t.co_code), r.id
  )
  select co_code, count(*)::int, count(*) filter (where pct >= p_target)::int, round(avg(pct), 2)
    from rated group by co_code
$$;
grant execute on function obe.co_survey(uuid, numeric) to ucmaqs_app;
