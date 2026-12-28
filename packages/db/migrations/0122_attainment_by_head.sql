-- QAC-03: separate internal and external CO attainment. An institution may give each assessment
-- head (internal, external, or any other head its schemes name) a weight; each CO's level is then
-- worked out per head and blended by those weights, as many universities ask (for example 40:60).
-- Without weights, all of a CO's marks are pooled as before.

alter table obe.settings add column head_weights jsonb
  check (head_weights is null or jsonb_typeof(head_weights) = 'object');

drop function obe.co_tally(uuid, numeric);
-- Direct CO attainment of one assessment scheme: for each CO, the students assessed on it and how
-- many reached the target percentage of its marks. A component mapped as a whole adds its mark
-- (exempt entries do not count, absence counts as zero); a component counted by question tags adds
-- the marks of its questions tagged with the CO. With p_head, only that head's components count
-- (internal, external or any other head the scheme names).
create function obe.co_tally(p_scheme uuid, p_target numeric, p_head text default null)
returns table (co_id uuid, components int, students int, attained int, average_percent numeric)
language sql stable as $$
  with whole as (
    select x.co_id, m.enrolment_id, coalesce(m.marks, 0) as got, c.max_marks as out_of, c.id as component_id
      from obe.component_outcomes x
      join exm.scheme_components c on c.id = x.component_id and c.scheme_id = p_scheme
      join exm.exam_types et on et.id = c.exam_type_id and (p_head is null or et.head = p_head)
      join exm.mark_sheets sh on sh.component_id = c.id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
     where not exists (select 1 from obe.question_tag_components g where g.component_id = c.id)
  ), tagged as (
    select qm.co_id, qm.enrolment_id, qm.got, qm.out_of, c.id as component_id
      from obe.question_tag_components g
      join exm.scheme_components c on c.id = g.component_id and c.scheme_id = p_scheme
      join exm.exam_types et on et.id = c.exam_type_id and (p_head is null or et.head = p_head)
      cross join lateral obe.question_tag_marks(c.id) qm
  ), evidence as (
    select * from whole union all select * from tagged
  ), per as (
    select e.co_id, e.enrolment_id, sum(e.got) as got, sum(e.out_of) as out_of from evidence e group by e.co_id, e.enrolment_id
  )
  select o.id,
         ((select count(*) from obe.component_outcomes x join exm.scheme_components c on c.id = x.component_id
             join exm.exam_types et on et.id = c.exam_type_id and (p_head is null or et.head = p_head)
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
grant execute on function obe.co_tally(uuid, numeric, text) to ucmaqs_app;
