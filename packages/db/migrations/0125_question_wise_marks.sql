-- QAC-03: question-wise marks for papers that assess several outcomes. An assessment can be split
-- into its questions (parts), each with its marks and the course outcomes it assesses; teachers then
-- enter each student's marks per question with the total. CO attainment then counts each student's
-- marks on the questions of a CO out of those questions' marks, instead of the whole assessment.
-- As with the total, absence counts as zero and exempt students are left out; an unanswered
-- question counts as zero. Only approved mark sheets count.

create table obe.component_parts (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  component_id uuid not null references exm.scheme_components (id) on delete cascade,
  seq int not null check (seq between 1 and 100),
  label text not null check (length(label) between 1 and 20),
  max_marks numeric(6, 2) not null check (max_marks > 0),
  co_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (component_id, seq),
  unique (component_id, label)
);

create or replace function obe.check_component_part() returns trigger
language plpgsql as $$
declare
  c record;
begin
  select sc.max_marks, sc.group_id, sc.institution_id, t.mode, s.subject_id, s.programme_version_id into c
    from exm.scheme_components sc join exm.exam_types t on t.id = sc.exam_type_id join exm.schemes s on s.id = sc.scheme_id
   where sc.id = new.component_id;
  if c.mode = 'online' then
    raise exception 'an online exam counts by its questions'' outcome tags instead' using errcode = '55000';
  end if;
  if new.max_marks > c.max_marks then
    raise exception 'question % is worth more than the assessment''s % marks', new.label, c.max_marks using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.co_ids) x where not exists (
               select 1 from acad.course_outcomes o where o.id = x and o.subject_id = c.subject_id and o.programme_version_id = c.programme_version_id)) then
    raise exception 'a question can assess only the subject''s own course outcomes' using errcode = '55000';
  end if;
  new.group_id := c.group_id;
  new.institution_id := c.institution_id;
  return new;
end $$;
create trigger check_component_part before insert on obe.component_parts for each row execute function obe.check_component_part();
create trigger not_frozen before insert or delete on obe.component_parts for each row execute function obe.check_component_not_frozen();
create trigger audit after insert or delete on obe.component_parts for each row execute function ops.audit_row();
alter table obe.component_parts enable row level security;
create policy rw on obe.component_parts for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, delete on obe.component_parts to ucmaqs_app;

create table obe.part_marks (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  sheet_id uuid not null references exm.mark_sheets (id) on delete cascade,
  enrolment_id uuid not null references stu.enrolments (id),
  part_id uuid not null references obe.component_parts (id),
  marks numeric(6, 2) not null check (marks >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  unique (sheet_id, enrolment_id, part_id)
);

-- Question-wise marks change only while the sheet is open, like the totals, and each fits its question.
create or replace function obe.check_part_mark() returns trigger
language plpgsql as $$
declare
  r obe.part_marks := case when tg_op = 'DELETE' then old else new end;
  sh record;
  p obe.component_parts;
begin
  select ms.status, ms.component_id, ms.group_id, ms.institution_id into sh from exm.mark_sheets ms where ms.id = r.sheet_id;
  if sh.status <> 'open' then
    raise exception 'the marks are %; they must be sent back before they can change', sh.status using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  select * into p from obe.component_parts where id = new.part_id;
  if p.component_id is distinct from sh.component_id then
    raise exception 'that question is not part of this assessment' using errcode = '55000';
  end if;
  if new.marks > p.max_marks then
    raise exception 'question % is out of %', p.label, p.max_marks using errcode = '55000';
  end if;
  new.group_id := sh.group_id;
  new.institution_id := sh.institution_id;
  new.updated_at := now();
  return new;
end $$;
create trigger check_part_mark before insert or update or delete on obe.part_marks for each row execute function obe.check_part_mark();
create trigger audit after insert or update or delete on obe.part_marks for each row execute function ops.audit_row();
alter table obe.part_marks enable row level security;
create policy rw on obe.part_marks for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update, delete on obe.part_marks to ucmaqs_app;

-- A question cannot be removed once marks are entered against it.
create or replace function obe.check_part_unused() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from obe.part_marks m where m.part_id = old.id) then
    raise exception 'question-wise marks are entered for this assessment, so its questions cannot change' using errcode = '55000';
  end if;
  return old;
end $$;
create trigger unused before delete on obe.component_parts for each row execute function obe.check_part_unused();

-- CO attainment, now also from question-wise marks: a component split into questions adds, for each
-- CO, the marks of its questions on that CO.
drop function obe.co_tally(uuid, numeric, text);
create function obe.co_tally(p_scheme uuid, p_target numeric, p_head text default null)
returns table (co_id uuid, components int, students int, attained int, average_percent numeric)
language sql stable as $$
  with comps as (
    select c.id, c.max_marks,
           exists (select 1 from obe.question_tag_components g where g.component_id = c.id) as tagged,
           exists (select 1 from obe.component_parts p where p.component_id = c.id) as parted
      from exm.scheme_components c join exm.exam_types et on et.id = c.exam_type_id and (p_head is null or et.head = p_head)
     where c.scheme_id = p_scheme
  ), whole as (
    select x.co_id, m.enrolment_id, coalesce(m.marks, 0) as got, c.max_marks as out_of, c.id as component_id
      from obe.component_outcomes x
      join comps c on c.id = x.component_id and not c.tagged and not c.parted
      join exm.mark_sheets sh on sh.component_id = c.id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
  ), tagged as (
    select qm.co_id, qm.enrolment_id, qm.got, qm.out_of, c.id as component_id
      from comps c cross join lateral obe.question_tag_marks(c.id) qm
     where c.tagged
  ), parted as (
    select t.co, m.enrolment_id, coalesce(pm.marks, 0) as got, p.max_marks as out_of, c.id as component_id
      from comps c
      join obe.component_parts p on p.component_id = c.id
      cross join lateral unnest(p.co_ids) as t(co)
      join exm.mark_sheets sh on sh.component_id = c.id and sh.status = 'approved'
      join exm.marks m on m.sheet_id = sh.id and m.attendance <> 'exempt'
      left join obe.part_marks pm on pm.sheet_id = sh.id and pm.enrolment_id = m.enrolment_id and pm.part_id = p.id
     where c.parted and not c.tagged
  ), evidence as (
    select * from whole union all select * from tagged union all select * from parted
  ), per as (
    select e.co_id, e.enrolment_id, sum(e.got) as got, sum(e.out_of) as out_of from evidence e group by e.co_id, e.enrolment_id
  )
  select o.id,
         ((select count(*) from obe.component_outcomes x join comps c on c.id = x.component_id and not c.tagged and not c.parted where x.co_id = o.id)
          + (select count(distinct t.component_id) from tagged t where t.co_id = o.id)
          + (select count(distinct p.component_id) from obe.component_parts p join comps c on c.id = p.component_id and c.parted and not c.tagged
              where o.id = any (p.co_ids)))::int,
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
