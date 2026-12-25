-- FIN: everything that counts overdue fees counts each missed instalment on its own date.
--
-- Until now the dashboard, early-warning rules, the fees-outstanding report and withholding hall
-- tickets for dues went by an invoice's due date, which for an invoice paid in instalments is the
-- last instalment's. They now use what is owed on instalments whose date has passed (plus any
-- late fee charged), from the earliest instalment not yet covered.

-- What is overdue on an invoice for instalments due before a date, and since when; nothing for a
-- cancelled invoice. Late fees charged count as overdue too. Never more than the balance.
create or replace function fin.overdue_before(p_invoice uuid, p_before date)
returns table (amount numeric, since date)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when x.short > 0 then least(i.total - i.concession - i.paid + i.refunded, x.short + i.late_fee) else 0 end,
         case when x.short > 0 then x.since end
    from fin.invoices i
    cross join lateral (
      select coalesce(max(p.due_upto), 0) - (i.paid - i.refunded + i.concession) as short,
             min(p.due_date) filter (where p.due_upto > p.covered) as since
        from fin.instalments_of(i.id) p where p.due_date < p_before
    ) x
   where i.id = p_invoice and i.status = 'issued'
$$;
revoke execute on function fin.overdue_before(uuid, date) from public;

-- The same for staff, inside their scope.
create or replace function fin.overdue(p_invoice uuid, p_before date)
returns table (amount numeric, since date)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select o.amount, o.since from fin.invoices i cross join lateral fin.overdue_before(i.id, p_before) o
   where i.id = p_invoice and app.can_see(i.group_id, i.institution_id)
$$;
revoke execute on function fin.overdue(uuid, date) from public;
grant execute on function fin.overdue(uuid, date) to ucmaqs_app;

-- What each active rule measures for each active student of the institution, for students who
-- match it. Runs as the owner (the daily check has no user), so callers are checked first.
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
         and t.lecture_date between current_date - (r.params ->> 'days')::int and current_date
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
        cross join lateral fin.overdue_before(i.id, current_date - (r.params ->> 'graceDays')::int) o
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
