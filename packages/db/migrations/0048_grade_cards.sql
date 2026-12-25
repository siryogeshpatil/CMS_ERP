-- EXM: grade cards (marksheets) as PDF, from published results.
--
-- A grade card is drawn from a published result only, never a draft. The office prints one for a
-- student or the whole batch; the student downloads their own on the portal. The data comes from
-- one function so both read the same thing; the API draws the PDF and audits each download.

create or replace function exm.grade_cards(p_run uuid, p_enrolment uuid)
returns setof jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
           'resultId', r.id, 'institution', i.name, 'programme', p.code || ' ' || p.name, 'versionLabel', pv.version_label,
           'batch', b.code, 'periodSeq', rr.period_seq, 'periodLabel', coalesce(pp.label, 'Period ' || rr.period_seq),
           'revision', rr.revision, 'publishedAt', rr.published_at,
           'enrolmentNo', e.enrolment_no, 'name', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
           'status', r.status, 'sgpa', r.sgpa::float8, 'cgpa', r.cgpa::float8,
           'creditsAttempted', r.credits_attempted::float8, 'creditsEarned', r.credits_earned::float8, 'backlogs', r.backlogs,
           'subjects', r.subjects)
    from exm.results r
    join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
    join stu.enrolments e on e.id = r.enrolment_id
    join stu.students s on s.id = e.student_id
    join acad.batches b on b.id = rr.batch_id
    join acad.programme_versions pv on pv.id = e.programme_version_id
    join acad.programmes p on p.id = pv.programme_id
    join org.institutions i on i.id = rr.institution_id
    left join acad.programme_periods pp on pp.programme_version_id = pv.id and pp.seq_no = rr.period_seq
   where r.run_id = p_run and (p_enrolment is null or r.enrolment_id = p_enrolment)
   order by e.enrolment_no
$$;
revoke execute on function exm.grade_cards(uuid, uuid) from public;
grant execute on function exm.grade_cards(uuid, uuid) to ucmaqs_app;

-- The student's own grade card for a period: the latest published revision.
create or replace function portal.my_grade_card(p_enrolment uuid, p_period int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_run uuid;
begin
  perform portal.assert_mine(p_enrolment);
  select rr.id into v_run
    from exm.results r join exm.result_runs rr on rr.id = r.run_id
   where r.enrolment_id = p_enrolment and rr.period_seq = p_period and rr.status = 'published'
   order by rr.revision desc limit 1;
  if v_run is null then
    raise exception 'no published result for that period' using errcode = 'P0002';
  end if;
  return (select x from exm.grade_cards(v_run, p_enrolment) x limit 1);
end $$;
revoke execute on function portal.my_grade_card(uuid, int) from public;
grant execute on function portal.my_grade_card(uuid, int) to ucmaqs_app;
