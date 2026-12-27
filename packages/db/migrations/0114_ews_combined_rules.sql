-- DSH-02: early-warning rules on combined conditions. A combined rule flags a student only when
-- every one of its two to four conditions holds at once, for example attendance below 75% and fees
-- overdue. Each condition is one of the simple kinds with its own settings, checked exactly as a
-- simple rule is. The flag's detail lists what each condition found; its value is the first's.

alter type ews.rule_kind add value if not exists 'combined';

-- The settings of one simple condition, checked as a simple rule's are.
create or replace function ews.check_params(p_kind text, p jsonb) returns void
language plpgsql immutable as $$
declare
  allowed text[];
begin
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'each condition needs its settings' using errcode = '22023';
  end if;
  case p_kind
    when 'attendance_below' then
      allowed := array['percent', 'days', 'minLectures'];
      perform ews.num(p, 'percent', 1, 100), ews.num(p, 'days', 1, 366), ews.num(p, 'minLectures', 1, 1000);
    when 'marks_below' then
      allowed := array['percent', 'days', 'minAssessments'];
      perform ews.num(p, 'percent', 1, 100), ews.num(p, 'days', 1, 366), ews.num(p, 'minAssessments', 1, 100);
    when 'fees_overdue' then
      allowed := array['graceDays', 'minAmount'];
      perform ews.num(p, 'graceDays', 0, 366), ews.num(p, 'minAmount', 0, 100000000);
    when 'backlogs' then
      allowed := array['count'];
      perform ews.num(p, 'count', 1, 100);
    else
      raise exception 'a condition is one of attendance_below, marks_below, fees_overdue or backlogs' using errcode = '22023';
  end case;
  if exists (select 1 from jsonb_object_keys(p) k where not k = any (allowed)) then
    raise exception 'this kind of condition takes only: %', array_to_string(allowed, ', ') using errcode = '22023';
  end if;
end $$;

create or replace function ews.check_rule() returns trigger
language plpgsql as $$
declare
  c jsonb;
begin
  if jsonb_typeof(new.params) <> 'object' then
    raise exception 'the rule needs its settings' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.kind <> old.kind then
    raise exception 'a rule cannot change its kind; add a new rule instead' using errcode = '55000';
  end if;
  if new.kind::text = 'combined' then
    if exists (select 1 from jsonb_object_keys(new.params) k where k <> 'conditions')
       or jsonb_typeof(new.params -> 'conditions') is distinct from 'array'
       or jsonb_array_length(new.params -> 'conditions') not between 2 and 4 then
      raise exception 'a combined rule takes conditions: two to four of them' using errcode = '22023';
    end if;
    for c in select * from jsonb_array_elements(new.params -> 'conditions') loop
      if jsonb_typeof(c) <> 'object' or exists (select 1 from jsonb_object_keys(c) k where k not in ('kind', 'params')) then
        raise exception 'each condition has a kind and its settings' using errcode = '22023';
      end if;
      perform ews.check_params(c ->> 'kind', c -> 'params');
    end loop;
  else
    perform ews.check_params(new.kind::text, new.params);
  end if;
  return new;
end $$;

-- What each condition of each active rule measures, for students who meet it.
create or replace function ews.condition_matches(p_inst uuid)
returns table (rule_id uuid, part int, enrolment_id uuid, value numeric, detail text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with live as (
    select e.id, e.batch_id, coalesce((rv.rules -> 'attendance' ->> 'excusedCountsAsPresent')::boolean, false) as excused_counts
      from stu.enrolments e join acad.regulation_versions rv on rv.id = e.regulation_version_id
     where e.institution_id = p_inst and e.status in ('admitted', 'active')
  ),
  -- Each simple rule is one condition (part 0); a combined rule is each of its conditions (parts 1..n).
  r as (
    select x.id, 0 as part, x.kind::text as kind, x.params from ews.rules x
     where x.institution_id = p_inst and x.active and x.kind::text <> 'combined'
    union all
    select x.id, c.n::int, c.v ->> 'kind', c.v -> 'params' from ews.rules x
     cross join lateral jsonb_array_elements(x.params -> 'conditions') with ordinality as c(v, n)
     where x.institution_id = p_inst and x.active and x.kind::text = 'combined'
  )
  -- Attendance over lectures held in the last N days.
  select r.id, r.part, a.id, a.pct, format('Attendance %s%% over the last %s days (%s lectures)', trim_scale(a.pct), (r.params ->> 'days'), a.held)
    from r cross join lateral (
      select l.id, round(100.0 * (count(*) filter (where sc.kind = 'present') + case when l.excused_counts then count(*) filter (where sc.kind = 'excused') else 0 end)
                         / count(*), 2) as pct, count(*) as held
        from live l join att.marks m on m.enrolment_id = l.id
        join tt.lectures t on t.id = m.lecture_id and t.status <> 'cancelled'
         and t.lecture_date between lib.today(p_inst) - (r.params ->> 'days')::int and lib.today(p_inst)
        join att.status_codes sc on sc.id = m.status_code_id
       group by l.id, l.excused_counts
    ) a
   where r.kind = 'attendance_below' and a.held >= (r.params ->> 'minLectures')::int and a.pct < (r.params ->> 'percent')::numeric
  union all
  -- Marks in assessments approved in the last N days (absence counts as zero; exempt is left out).
  select r.id, r.part, a.id, a.pct, format('Marks %s%% in %s assessments approved in the last %s days', trim_scale(a.pct), a.n, (r.params ->> 'days'))
    from r cross join lateral (
      select l.id, round(100.0 * sum(coalesce(m.marks, 0)) / sum(c.max_marks), 2) as pct, count(*) as n
        from live l join exm.marks m on m.enrolment_id = l.id and m.attendance <> 'exempt'
        join exm.mark_sheets sh on sh.id = m.sheet_id and sh.status = 'approved' and sh.approved_at >= now() - make_interval(days => (r.params ->> 'days')::int)
        join exm.scheme_components c on c.id = sh.component_id
       group by l.id
    ) a
   where r.kind = 'marks_below' and a.n >= (r.params ->> 'minAssessments')::int and a.pct < (r.params ->> 'percent')::numeric
  union all
  -- Fees still owed more than the grace period after their due date, each instalment counted on its own date.
  select r.id, r.part, a.id, a.owed, format('₹%s overdue on %s invoice(s), oldest due %s', trim_scale(a.owed), a.n, to_char(a.oldest, 'DD Mon YYYY'))
    from r cross join lateral (
      select l.id, sum(o.amount) as owed, count(*) as n, min(o.since) as oldest
        from live l join fin.invoices i on i.enrolment_id = l.id and i.status = 'issued'
        cross join lateral fin.overdue_before(i.id, lib.today(p_inst) - (r.params ->> 'graceDays')::int) o
       where o.amount > 0
       group by l.id
    ) a
   where r.kind = 'fees_overdue' and a.owed > 0 and a.owed >= (r.params ->> 'minAmount')::numeric
  union all
  -- Backlogs in the student's latest published result.
  select r.id, r.part, a.id, a.backlogs, format('%s backlog(s) in the latest published result', a.backlogs)
    from r cross join lateral (
      select distinct on (l.id) l.id, x.backlogs
        from live l join exm.results x on x.enrolment_id = l.id
        join exm.result_runs run on run.id = x.run_id and run.status = 'published'
       order by l.id, run.published_at desc
    ) a
   where r.kind = 'backlogs' and a.backlogs >= (r.params ->> 'count')::int
$$;
revoke execute on function ews.condition_matches(uuid) from public;

-- What each active rule finds: a simple rule's own matches, and a combined rule's students who meet
-- every one of its conditions.
create or replace function ews.matches(p_inst uuid)
returns table (rule_id uuid, enrolment_id uuid, value numeric, detail text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with m as (select * from ews.condition_matches(p_inst))
  select m.rule_id, m.enrolment_id, m.value, m.detail from m where m.part = 0
  union all
  select m.rule_id, m.enrolment_id, (array_agg(m.value order by m.part))[1], string_agg(m.detail, '; ' order by m.part)
    from m join ews.rules x on x.id = m.rule_id
   where m.part > 0
   group by m.rule_id, m.enrolment_id, x.params
  having count(distinct m.part) = jsonb_array_length(x.params -> 'conditions')
$$;
revoke execute on function ews.matches(uuid) from public;
