-- QA: metrics filled from the modules' data.
--
-- A metric can be linked to a data source (students admitted, pass percentage, teaching staff with
-- a doctorate, and so on; the list lives in the API). "Fill from data" works each linked metric out
-- for an institution and academic year and writes it as a draft value, saying how it was worked
-- out; a final value is never overwritten. The link can be set on a published manual too, since it
-- changes how values are gathered, not what the manual asks.

alter table qa.metrics add column source text check (source is null or source ~ '^[a-z][a-z0-9_.]{2,60}$');

create or replace function qa.check_metric() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    perform qa.assert_draft(old.version_id);
    return old;
  end if;
  select version_id, group_id, institution_id into new.version_id, new.group_id, new.institution_id from qa.criteria where id = new.criterion_id;
  if new.version_id is null then
    raise exception 'criterion not found' using errcode = 'P0002';
  end if;
  if tg_op = 'UPDATE' and new.version_id <> old.version_id then
    raise exception 'a metric cannot move to another version' using errcode = '55000';
  end if;
  -- Only the data source may change once the version is published.
  if tg_op = 'UPDATE' and (to_jsonb(new) - 'source' - 'updated_at' - 'updated_by' - 'version') = (to_jsonb(old) - 'source' - 'updated_at' - 'updated_by' - 'version') then
    if exists (select 1 from qa.framework_versions v where v.id = new.version_id and v.status = 'retired') then
      raise exception 'a retired version cannot change' using errcode = '55000';
    end if;
    return new;
  end if;
  perform qa.assert_draft(new.version_id);
  return new;
end $$;

create or replace function qa.copy_version(p_from uuid, p_label text) returns uuid
language plpgsql as $$
declare
  src qa.framework_versions;
  v_id uuid;
  c record;
  map jsonb := '{}';
  v_new uuid;
begin
  select * into src from qa.framework_versions where id = p_from;
  if src.id is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  insert into qa.framework_versions (framework_id, label, copied_from) values (src.framework_id, p_label, src.id) returning id into v_id;
  for c in select * from qa.criteria where version_id = src.id order by (parent_id is not null), seq, code loop
    insert into qa.criteria (version_id, parent_id, code, title, seq)
    values (v_id, (map ->> c.parent_id::text)::uuid, c.code, c.title, c.seq) returning id into v_new;
    map := map || jsonb_build_object(c.id::text, v_new);
  end loop;
  insert into qa.metrics (criterion_id, code, title, kind, value_type, unit, weightage, description, seq, source)
  select (map ->> x.criterion_id::text)::uuid, x.code, x.title, x.kind, x.value_type, x.unit, x.weightage, x.description, x.seq, x.source
    from qa.metrics x where x.version_id = src.id;
  return v_id;
end $$;

-- The figures behind each data source. They count the whole institution, whatever parts of it
-- the person filling the values may see, and give only totals and shares, never a person's
-- record. The API checks the right to record accreditation data first; this checks the caller
-- can see the institution at all.
-- $1 institution, $2 year start, $3 year end, $4 programme (or null), $5 source.
create or replace function qa.source_value(p_inst uuid, p_start date, p_end date, p_prog uuid, p_key text)
returns table (value numeric, detail text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
#variable_conflict use_column
begin
  if not exists (select 1 from org.institutions i where i.id = p_inst and app.can_see(i.group_id, i.id)) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  if p_key = 'students.admitted' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' enrolments admitted between ' || to_char($2::date, 'DD Mon YYYY') || ' and ' || to_char($3::date, 'DD Mon YYYY') as detail from stu.enrolments e join acad.programme_versions pv on pv.id = e.programme_version_id
      where e.institution_id = $1 and e.admitted_on between $2 and $3 and ($4::uuid is null or pv.programme_id = $4::uuid)
    ) x;
  elsif p_key = 'students.admitted_female_percent' then
    return query select x.value::numeric, x.detail::text from (
      select case when (count(*)) = 0 then 0 else round(100.0 * (count(*) filter (where s.gender = 'female')) / (count(*)), 2) end as value,
      count(*) filter (where s.gender = 'female') || ' of ' || count(*) || ' admitted' as detail
      from stu.enrolments e join stu.students s on s.id = e.student_id join acad.programme_versions pv on pv.id = e.programme_version_id
      where e.institution_id = $1 and e.admitted_on between $2 and $3 and ($4::uuid is null or pv.programme_id = $4::uuid)
    ) x;
  elsif p_key = 'results.declared' then
    return query select x.value::numeric, x.detail::text from (
      select count(distinct (r.enrolment_id, rr.period_seq)) as value, count(distinct r.enrolment_id) || ' students, ' || count(distinct (r.enrolment_id, rr.period_seq)) || ' period results' as detail from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
      join stu.enrolments e on e.id = r.enrolment_id join acad.programme_versions pv on pv.id = e.programme_version_id
      join acad.academic_years y on y.id = rr.academic_year_id and y.institution_id = $1 and y.start_date = $2 and y.end_date = $3
      where rr.institution_id = $1 and ($4::uuid is null or pv.programme_id = $4::uuid)
    ) x;
  elsif p_key = 'results.pass_percent' then
    return query select x.value::numeric, x.detail::text from (
      with latest as (select distinct on (r.enrolment_id, rr.batch_id, rr.period_seq) r.status from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
      join stu.enrolments e on e.id = r.enrolment_id join acad.programme_versions pv on pv.id = e.programme_version_id
      join acad.academic_years y on y.id = rr.academic_year_id and y.institution_id = $1 and y.start_date = $2 and y.end_date = $3
      where rr.institution_id = $1 and ($4::uuid is null or pv.programme_id = $4::uuid) order by r.enrolment_id, rr.batch_id, rr.period_seq, rr.revision desc)
      select case when (count(*) filter (where status <> 'withheld')) = 0 then 0 else round(100.0 * (count(*) filter (where status = 'pass')) / (count(*) filter (where status <> 'withheld')), 2) end as value,
      count(*) filter (where status = 'pass') || ' passed of ' || count(*) filter (where status <> 'withheld') || ' results' as detail from latest
    ) x;
  elsif p_key = 'staff.teaching' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' teaching staff, ' || count(*) filter (where s.employment = 'permanent') || ' permanent' as detail from hrm.staff s where s.institution_id = $1 and s.category = 'teaching' and s.joined_on <= $3
      and (s.relieved_on is null or s.relieved_on >= $2)
    ) x;
  elsif p_key = 'staff.teaching_doctorate_percent' then
    return query select x.value::numeric, x.detail::text from (
      select case when (count(*)) = 0 then 0 else round(100.0 * (count(*) filter (where exists (select 1 from hrm.qualifications q where q.staff_id = s.id and q.level = 'doctorate'))) / (count(*)), 2) end as value,
      count(*) filter (where exists (select 1 from hrm.qualifications q where q.staff_id = s.id and q.level = 'doctorate')) || ' of ' || count(*) || ' teaching staff' as detail from hrm.staff s where s.institution_id = $1 and s.category = 'teaching' and s.joined_on <= $3
      and (s.relieved_on is null or s.relieved_on >= $2)
    ) x;
  elsif p_key = 'research.journal_articles' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' articles published in ' || extract(year from $2::date) || case when extract(year from $3::date) <> extract(year from $2::date) then ' or ' || extract(year from $3::date) else '' end as detail
      from hrm.research x where x.institution_id = $1 and x.kind = 'journal_article' and x.year between extract(year from $2::date) and extract(year from $3::date)
    ) x;
  elsif p_key = 'development.staff_programmes' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' programmes by ' || count(distinct x.staff_id) || ' staff' as detail
      from hrm.development x where x.institution_id = $1 and x.start_date between $2 and $3
    ) x;
  elsif p_key = 'placements.students_placed' then
    return query select x.value::numeric, x.detail::text from (
      select count(distinct a.enrolment_id) as value, count(distinct a.enrolment_id) || ' students, ' || count(*) || ' accepted offers' as detail
      from plc.offers o join plc.applications a on a.id = o.application_id join stu.enrolments e on e.id = a.enrolment_id
      join acad.programme_versions pv on pv.id = e.programme_version_id
      where o.institution_id = $1 and o.status = 'accepted' and o.created_at::date between $2 and $3 and ($4::uuid is null or pv.programme_id = $4::uuid)
    ) x;
  elsif p_key = 'grievances.received' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' received, ' || count(*) filter (where g.outcome = 'resolved') || ' resolved' as detail
      from grv.grievances g where g.institution_id = $1 and g.created_at::date between $2 and $3
    ) x;
  elsif p_key = 'grievances.resolved_percent' then
    return query select x.value::numeric, x.detail::text from (
      select case when (count(*)) = 0 then 0 else round(100.0 * (count(*) filter (where g.outcome is not null)) / (count(*)), 2) end as value,
      count(*) filter (where g.outcome is not null) || ' decided of ' || count(*) || ' received' as detail
      from grv.grievances g where g.institution_id = $1 and g.created_at::date between $2 and $3
    ) x;
  elsif p_key = 'feedback.responses' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' responses' as detail from fbk.responses x where x.institution_id = $1 and x.submitted_on between $2 and $3
    ) x;
  elsif p_key = 'library.titles' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' titles' as detail from lib.titles x where x.institution_id = $1 and x.created_at::date <= $3
    ) x;
  elsif p_key = 'admissions.applications' then
    return query select x.value::numeric, x.detail::text from (
      select count(*) as value, count(*) || ' applications to ' || count(distinct c.id) || ' cycles' as detail
      from adm.applications a join adm.cycles c on c.id = a.cycle_id join acad.programme_versions pv on pv.id = c.programme_version_id
      where c.institution_id = $1 and c.opens_on between $2 and $3 and ($4::uuid is null or pv.programme_id = $4::uuid)
    ) x;
  else
    raise exception 'unknown data source %', p_key using errcode = '22023';
  end if;
end $$;

revoke all on function qa.source_value(uuid, date, date, uuid, text) from public;
grant execute on function qa.source_value(uuid, date, date, uuid, text) to ucmaqs_app;
