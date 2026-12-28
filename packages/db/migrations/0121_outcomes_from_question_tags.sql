-- QAC-03: course outcome attainment from the outcome tags of online exam questions. An online
-- component can count by question instead of as a whole: each student's marks on the questions
-- tagged with a CO (in the attempt that counts, and only the answers that count where a section
-- lets students choose) out of those questions' marks. The component's mark sheet must still be
-- approved and the exam's results released. A student with no attempt has no tagged questions, so
-- is left out for those outcomes rather than counted as zero; exempt students are left out too.

create table obe.question_tag_components (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  component_id uuid not null unique references exm.scheme_components (id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid
);

create or replace function obe.check_question_tag_component() returns trigger
language plpgsql as $$
begin
  if not exists (
    select 1 from exm.scheme_components c join exm.exam_types t on t.id = c.exam_type_id where c.id = new.component_id and t.mode = 'online'
  ) then
    raise exception 'only an online exam component can count by its questions'' outcome tags' using errcode = '55000';
  end if;
  select group_id, institution_id into new.group_id, new.institution_id from exm.scheme_components where id = new.component_id;
  return new;
end $$;
create trigger check_question_tag_component before insert on obe.question_tag_components for each row execute function obe.check_question_tag_component();
create trigger audit after insert or delete on obe.question_tag_components for each row execute function ops.audit_row();
alter table obe.question_tag_components enable row level security;
create policy rw on obe.question_tag_components for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on obe.question_tag_components to ucmaqs_app;

-- Each student's marks on the questions of a component's online exams tagged with each CO.
create or replace function obe.question_tag_marks(p_component uuid)
returns table (co_id uuid, enrolment_id uuid, got numeric, out_of numeric)
language sql stable set search_path = pg_catalog, pg_temp as $$
  with counted as (
    -- The attempt that counts for each student: the best total or the last, as the exam says.
    select distinct on (a.exam_id, a.enrolment_id) a.id, a.enrolment_id
      from onl.exams e
      join exm.mark_sheets sh on sh.component_id = e.component_id and sh.batch_id = e.batch_id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
      join onl.attempts a on a.exam_id = e.id and a.enrolment_id = m.enrolment_id and a.status = 'submitted'
     where e.component_id = p_component and e.results_released_at is not null
     order by a.exam_id, a.enrolment_id,
              case when e.score_policy = 'best' then a.total_marks else a.attempt_no::numeric end desc nulls last, a.attempt_no desc
  )
  select t.co, c.enrolment_id, sum(coalesce(x.manual_marks, x.auto_marks, 0)), sum(q.marks)
    from counted c
    cross join lateral onl.counted_answers(c.id) x
    join qbk.questions q on q.id = x.question_id
    cross join lateral unnest(q.co_ids) as t(co)
   where x.counted
   group by t.co, c.enrolment_id
$$;
grant execute on function obe.question_tag_marks(uuid) to ucmaqs_app;

-- Direct CO attainment of one assessment scheme: for each CO, the students assessed on it and how
-- many reached the target percentage of its marks. A component mapped as a whole adds its mark
-- (exempt entries do not count, absence counts as zero); a component counted by question tags adds
-- the marks of its questions tagged with the CO.
create or replace function obe.co_tally(p_scheme uuid, p_target numeric)
returns table (co_id uuid, components int, students int, attained int, average_percent numeric)
language sql stable as $$
  with whole as (
    select x.co_id, m.enrolment_id, coalesce(m.marks, 0) as got, c.max_marks as out_of, c.id as component_id
      from obe.component_outcomes x
      join exm.scheme_components c on c.id = x.component_id and c.scheme_id = p_scheme
      join exm.mark_sheets sh on sh.component_id = c.id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
     where not exists (select 1 from obe.question_tag_components g where g.component_id = c.id)
  ), tagged as (
    select qm.co_id, qm.enrolment_id, qm.got, qm.out_of, c.id as component_id
      from obe.question_tag_components g
      join exm.scheme_components c on c.id = g.component_id and c.scheme_id = p_scheme
      cross join lateral obe.question_tag_marks(c.id) qm
  ), evidence as (
    select * from whole union all select * from tagged
  ), per as (
    select e.co_id, e.enrolment_id, sum(e.got) as got, sum(e.out_of) as out_of from evidence e group by e.co_id, e.enrolment_id
  )
  select o.id,
         ((select count(*) from obe.component_outcomes x join exm.scheme_components c on c.id = x.component_id
            where x.co_id = o.id and c.scheme_id = p_scheme
              and not exists (select 1 from obe.question_tag_components g where g.component_id = c.id))
          + (select count(distinct t.component_id) from tagged t where t.co_id = o.id))::int,
         count(per.enrolment_id)::int,
         count(per.enrolment_id) filter (where per.out_of > 0 and per.got * 100 >= p_target * per.out_of)::int,
         round(avg(case when per.out_of > 0 then per.got * 100 / per.out_of end), 2)
    from exm.schemes s
    join acad.course_outcomes o on o.subject_id = s.subject_id and o.programme_version_id = s.programme_version_id
    left join per on per.co_id = o.id
   where s.id = p_scheme
   group by o.id
$$;
