-- EXM: exam sessions for re-exam rounds: a timetable, hall tickets and seating for re-exams and
-- improvement attempts.
--
-- An exam session may belong to a re-exam round. Its papers still name a subject and the batches it
-- is set for, but they may come from any period of the batch's curriculum, and only the students
-- registered in the round for that subject write them (not withdrawn). Hall tickets go to those
-- students, whether or not they are still on the roll, and are withheld while a fee for the round
-- is unpaid, rather than for attendance. Seating, duty lists, the student's timetable and the
-- printed ticket follow the same rule.

alter table exm.exam_sessions add column reexam_round_id uuid references exm.reexam_rounds (id);

create or replace function exm.check_session_round() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.reexam_round_id is not null
     and not exists (select 1 from exm.reexam_rounds r where r.id = new.reexam_round_id and r.institution_id = new.institution_id) then
    raise exception 'the re-exam round belongs to another institution' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.reexam_round_id is distinct from old.reexam_round_id
     and (old.status = 'published' or exists (select 1 from exm.exam_papers p where p.session_id = old.id)) then
    raise exception 'the re-exam round cannot change once the session has papers' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_round before insert or update on exm.exam_sessions for each row execute function exm.check_session_round();

-- Whether a student writes a paper: in one of its batches, and for a re-exam session, registered in
-- the round for its subject.
create or replace function exm.is_candidate(p_paper uuid, p_enrolment uuid) returns boolean
language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from exm.exam_papers p join exm.exam_sessions s on s.id = p.session_id
      join exm.paper_batches b on b.paper_id = p.id join stu.enrolments e on e.id = p_enrolment and e.batch_id = b.batch_id
     where p.id = p_paper
       and (s.reexam_round_id is null
            or exists (select 1 from exm.reattempts a where a.round_id = s.reexam_round_id and a.enrolment_id = e.id
                                                      and a.subject_id = p.subject_id and a.status <> 'withdrawn')))
$$;
revoke execute on function exm.is_candidate(uuid, uuid) from public;
grant execute on function exm.is_candidate(uuid, uuid) to ucmaqs_app;

create or replace function exm.check_paper_batch() returns trigger
language plpgsql as $$
declare
  p exm.exam_papers;
  s exm.exam_sessions;
  t acad.academic_terms;
  b acad.batches;
begin
  select * into p from exm.exam_papers where id = coalesce(new.paper_id, old.paper_id);
  s := exm.session_of(p.session_id);
  if s.status = 'published' then
    raise exception 'the papers are fixed once the session is published' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  select * into b from acad.batches where id = new.batch_id;
  if b.institution_id <> p.institution_id then
    raise exception 'the batch belongs to another institution' using errcode = '22023';
  end if;
  select * into t from acad.academic_terms where id = s.term_id;
  -- A re-exam session examines papers of earlier periods, so only the curriculum is checked.
  if s.reexam_round_id is null and t.programme_version_id is not null and t.programme_version_id <> b.programme_version_id then
    raise exception 'the batch % is not in the session''s term', b.code using errcode = '22023';
  end if;
  if not exists (
    select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
     where cs.subject_id = p.subject_id and pp.programme_version_id = b.programme_version_id
       and (s.reexam_round_id is not null or t.period_seq is null or pp.seq_no = t.period_seq)
  ) then
    raise exception 'the subject is not in the curriculum of batch % for this term', b.code using errcode = '22023';
  end if;
  perform exm.assert_no_clash(p.id, new.batch_id, p.exam_date, p.starts_at, p.ends_at);
  new.group_id := p.group_id;
  new.institution_id := p.institution_id;
  return new;
end $$;

create or replace function portal.my_exam_sessions(p_enrolment uuid)
returns table (session_id uuid, session_name text, instructions text, ticket_id uuid, ticket_number text, ticket_status exm.ticket_status,
               withheld_reason text, papers jsonb)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
  select s.id, s.name, s.instructions, t.id, t.number, t.status, t.withheld_reason,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'date', p.exam_date, 'startsAt', to_char(p.starts_at, 'HH24:MI'), 'endsAt', to_char(p.ends_at, 'HH24:MI'),
                    'subjectCode', sub.code, 'subjectName', sub.name,
                    'room', case when t.status = 'issued' then r.code end, 'roomName', case when t.status = 'issued' then r.name end,
                    'seat', case when t.status = 'issued' then x.seat_no end)
                  order by p.exam_date, p.starts_at)
             from exm.exam_papers p join acad.subjects sub on sub.id = p.subject_id
             left join exm.seats x on x.paper_id = p.id and x.ticket_id = t.id left join tt.rooms r on r.id = x.room_id
            where p.session_id = s.id and exm.is_candidate(p.id, t.enrolment_id)), '[]')
    from exm.hall_tickets t join exm.exam_sessions s on s.id = t.session_id
   where t.enrolment_id = p_enrolment and s.status = 'published'
   order by s.published_at desc;
end $$;
