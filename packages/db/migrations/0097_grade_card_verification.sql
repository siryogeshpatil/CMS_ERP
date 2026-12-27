-- EXM: checking a grade card online. Every result gets a random check code; the grade card PDF
-- prints it with a QR code beside the student's details, and the reference already printed on it
-- (the result's id) is the number to check. The check page shows the programme and period, whom
-- it was issued to, when it was published, and the result, SGPA and CGPA, which is what anyone
-- holding a grade card needs to confirm; a card from a revision since replaced says so.

alter table exm.results add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));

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
           'subjects', r.subjects, 'verifyCode', r.verify_code)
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

create or replace function ops.verify_document(p_number text, p_code text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v jsonb;
begin
  if length(v_code) <> 12 then
    return null;
  end if;
  -- A grade card's reference is its result's id, printed on the card.
  select jsonb_build_object('kind', 'grade card', 'number', r.id, 'title',
                            'Grade card, ' || p.code || ' ' || p.name || ', ' || coalesce(pp.label, 'Period ' || rr.period_seq)
                              || case when rr.revision > 1 then ' (revision ' || rr.revision || ')' else '' end,
                            'issuedTo', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                            'institution', i.name, 'issuedOn', (rr.published_at at time zone i.timezone)::date,
                            'cancelled', false, 'cancelledOn', null, 'superseded', rr.status = 'superseded',
                            'details', case when r.status = 'withheld' then jsonb_build_object('Result', 'Withheld')
                                            else jsonb_build_object('Result', case r.status when 'pass' then 'Pass' when 'atkt' then 'Allowed to keep terms (ATKT)' else 'Fail' end,
                                                                    'SGPA', coalesce(r.sgpa::text, '-'), 'CGPA', coalesce(r.cgpa::text, '-')) end)
    into v
    from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status in ('published', 'superseded') and rr.published_at is not null
    join stu.enrolments e on e.id = r.enrolment_id join stu.students s on s.id = e.student_id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
    join org.institutions i on i.id = rr.institution_id
    left join acad.programme_periods pp on pp.programme_version_id = pv.id and pp.seq_no = rr.period_seq
   where r.id::text = lower(btrim(p_number)) and r.verify_code = v_code;
  if v is not null then
    return v;
  end if;
  select jsonb_build_object('kind', 'certificate', 'number', c.number, 'title', c.title,
                            'issuedTo', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                            'institution', c.institution_name, 'issuedOn', c.issued_on,
                            'cancelled', c.cancelled_at is not null,
                            'cancelledOn', (c.cancelled_at at time zone i.timezone)::date, 'superseded', false, 'details', null)
    into v
    from stu.certificates c join stu.enrolments e on e.id = c.enrolment_id join stu.students s on s.id = e.student_id
    join org.institutions i on i.id = c.institution_id
   where c.number = btrim(p_number) and c.verify_code = v_code;
  if v is not null then
    return v;
  end if;
  select jsonb_build_object('kind', 'letter', 'number', l.number, 'title', l.title,
                            'issuedTo', coalesce((select concat_ws(' ', s.first_name, s.middle_name, s.last_name) from stu.students s
                                                   where s.user_id = q.requester_id and s.group_id = l.group_id limit 1), u.display_name),
                            'institution', l.institution_name, 'issuedOn', l.issued_on, 'cancelled', false, 'cancelledOn', null, 'superseded', false, 'details', null)
    into v
    from wfl.letters l join wfl.requests q on q.id = l.request_id join iam.users u on u.id = q.requester_id
   where l.number = btrim(p_number) and l.verify_code = v_code;
  return v;
end $$;
