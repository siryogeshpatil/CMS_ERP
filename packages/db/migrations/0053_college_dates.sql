-- Dates follow the institution's own day (its time zone, India by default), not the database
-- server's. Between midnight and 05:30 in India the server's UTC date is still yesterday, which put
-- overdue days, today's lectures, admission windows and new invoices a day out.

-- The institution's date today, for the API and for triggers that run as the application role.
create or replace function app.today(p_inst uuid) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (now() at time zone coalesce((select timezone from org.institutions where id = p_inst), 'Asia/Kolkata'))::date
$$;
grant execute on function app.today(uuid) to ucmaqs_app;

create or replace function ews.check_intervention() returns trigger
language plpgsql as $$
declare
  f ews.flags;
begin
  select * into f from ews.flags where id = new.flag_id;
  if f.id is null then
    raise exception 'flag not found' using errcode = 'P0002';
  end if;
  if f.status in ('closed', 'cleared') then
    raise exception 'this flag is %; interventions go on live flags', f.status using errcode = '55000';
  end if;
  if new.happened_on > app.today(f.institution_id) then
    raise exception 'an intervention cannot be in the future' using errcode = '22023';
  end if;
  new.group_id := f.group_id;
  new.institution_id := f.institution_id;
  -- Recording the first intervention moves the flag on.
  update ews.flags set status = 'in_progress' where id = f.id and status = 'open';
  return new;
end $$;

create or replace function ews.matches(p_inst uuid)
returns table (rule_id uuid, enrolment_id uuid, value numeric, detail text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with live as (
    select e.id, e.batch_id, coalesce((rv.rules -> 'attendance' ->> 'excusedCountsAsPresent')::boolean, false) as excused_counts
      from stu.enrolments e join acad.regulation_versions rv on rv.id = e.regulation_version_id
     where e.institution_id = p_inst and e.status in ('admitted', 'active')
  ),
  r as (select * from ews.rules where institution_id = p_inst and active)
  -- Attendance over lectures held in the last N days.
  select r.id, a.id, a.pct, format('Attendance %s%% over the last %s days (%s lectures)', trim_scale(a.pct), (r.params ->> 'days'), a.held)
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
  select r.id, a.id, a.pct, format('Marks %s%% in %s assessments approved in the last %s days', trim_scale(a.pct), a.n, (r.params ->> 'days'))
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
  select r.id, a.id, a.owed, format('₹%s overdue on %s invoice(s), oldest due %s', trim_scale(a.owed), a.n, to_char(a.oldest, 'DD Mon YYYY'))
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
  select r.id, a.id, a.backlogs, format('%s backlog(s) in the latest published result', a.backlogs)
    from r cross join lateral (
      select distinct on (l.id) l.id, x.backlogs
        from live l join exm.results x on x.enrolment_id = l.id
        join exm.result_runs run on run.id = x.run_id and run.status = 'published'
       order by l.id, run.published_at desc
    ) a
   where r.kind = 'backlogs' and a.backlogs >= (r.params ->> 'count')::int
$$;
revoke execute on function ews.matches(uuid) from public;

create or replace function adm.check_application() returns trigger
language plpgsql as $$
declare
  c record;
  v_reason text := nullif(current_setting('app.reason', true), '');
begin
  if tg_op = 'INSERT' then
    select status, opens_on, closes_on, institution_id into c from adm.cycles where id = new.cycle_id;
    if c.status <> 'open' or app.today(c.institution_id) not between c.opens_on and c.closes_on then
      raise exception 'this admission cycle is not accepting applications' using errcode = '55000';
    end if;
    if new.status <> 'submitted' then
      raise exception 'a new application starts as submitted' using errcode = '55000';
    end if;
    if new.consent_given_by = 'self' and age(app.today(c.institution_id), new.date_of_birth) < interval '18 years' then
      raise exception 'the applicant is under 18, so a parent or guardian must give consent' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.cycle_id, new.institution_id, new.group_id, new.application_no, new.source)
     is distinct from (old.cycle_id, old.institution_id, old.group_id, old.application_no, old.source) then
    raise exception 'cycle and number of an application cannot change' using errcode = '55000';
  end if;
  if old.status not in ('submitted') and (new.inputs, new.category_id, new.date_of_birth)
     is distinct from (old.inputs, old.category_id, old.date_of_birth) then
    raise exception 'marks, category and date of birth can only change before verification' using errcode = '55000';
  end if;
  if new.status <> old.status then
    if not (
      (old.status = 'submitted' and new.status in ('verified', 'rejected', 'withdrawn')) or
      (old.status = 'verified' and new.status in ('eligible', 'ineligible', 'withdrawn')) or
      (old.status = 'eligible' and new.status in ('offered', 'waitlisted', 'withdrawn')) or
      (old.status = 'waitlisted' and new.status in ('offered', 'withdrawn')) or
      (old.status = 'offered' and new.status in ('accepted', 'declined', 'withdrawn')) or
      (old.status = 'accepted' and new.status in ('enrolled', 'withdrawn'))
    ) then
      raise exception 'an application cannot move from % to %', old.status, new.status using errcode = '55000';
    end if;
    if new.status in ('rejected', 'withdrawn', 'declined') and v_reason is null then
      raise exception 'a reason is required to mark an application %', new.status using errcode = '55000';
    end if;
    if new.status = 'enrolled' and new.enrolment_id is null then
      raise exception 'an enrolled application must point to its enrolment' using errcode = '55000';
    end if;
    if new.status in ('offered') and new.allotted_pool is null then
      raise exception 'an offer needs an allotted seat pool' using errcode = '55000';
    end if;
    if new.status in ('declined', 'withdrawn', 'waitlisted') then
      new.allotted_pool := null;
      new.allotted_category_id := null;
    end if;
  end if;
  return new;
end $$;

create or replace function adm.public_cycles() returns table (
  id uuid, code text, name text, institution_name text, programme text, opens_on date, closes_on date,
  notice_version text, rules jsonb, categories jsonb
)
language sql stable security definer set search_path = adm, org, acad, stu, public as $$
  select c.id, c.code::text, c.name, i.name, p.name || ' (' || v.version_label || ')', c.opens_on, c.closes_on, c.notice_version, c.rules,
         coalesce((select jsonb_agg(jsonb_build_object('id', rc.id, 'code', rc.code, 'name', rc.name) order by rc.code)
                     from stu.reservation_categories rc where rc.group_id = c.group_id and rc.status = 'active'), '[]')
    from adm.cycles c
    join org.institutions i on i.id = c.institution_id
    join acad.programme_versions v on v.id = c.programme_version_id
    join acad.programmes p on p.id = v.programme_id
   where c.status = 'open' and c.accepts_public and lib.today(c.institution_id) between c.opens_on and c.closes_on and i.status = 'active'
   order by i.name, c.name
$$;

-- Invoices and feedback responses are dated on the institution's day unless a date is given.
create or replace function app.local_date() returns trigger
language plpgsql as $$
begin
  if tg_table_name = 'invoices' then
    new.issued_on := coalesce(new.issued_on, app.today(new.institution_id));
  else
    new.submitted_on := coalesce(new.submitted_on, app.today(new.institution_id));
  end if;
  return new;
end
$$;
alter table fin.invoices alter column issued_on drop default;
create trigger a_local_date before insert on fin.invoices for each row execute function app.local_date();
alter table fbk.responses alter column submitted_on drop default;
create trigger a_local_date before insert on fbk.responses for each row execute function app.local_date();
