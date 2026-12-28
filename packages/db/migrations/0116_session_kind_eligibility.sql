-- PLC-01: a drive can count only some kinds of session towards its attendance rule, for example
-- only training, so pre-placement talks do not count. With no kinds chosen, every talk and training
-- session counts as before. Like the other rules, the kinds are fixed once the drive is published.

alter table plc.drives add column session_kinds plc.session_kind[]
  check (session_kinds is null or (cardinality(session_kinds) >= 1 and array_position(session_kinds, null) is null));
grant update (session_kinds) on plc.drives to ucmaqs_app;

-- Talks and training of the given kinds (any kind when null) the student was marked as having attended.
create or replace function plc.sessions_attended(p_enrolment uuid, p_kinds plc.session_kind[]) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select count(*)::int from plc.session_registrations r join plc.sessions s on s.id = r.session_id
   where r.enrolment_id = p_enrolment and r.attended and r.cancelled_at is null and s.status = 'published'
     and (p_kinds is null or s.kind = any (p_kinds))
$$;
revoke execute on function plc.sessions_attended(uuid, plc.session_kind[]) from public;

-- How a rule names the sessions it counts: 'training sessions', 'talks or training sessions'.
create or replace function plc.session_kinds_text(p_kinds plc.session_kind[], p_count int) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case
    when p_kinds is null or (array['talk', 'training']::plc.session_kind[] <@ p_kinds) then case when p_count = 1 then 'talk or training session' else 'talks or training sessions' end
    when p_kinds = array['talk']::plc.session_kind[] then case when p_count = 1 then 'pre-placement talk' else 'pre-placement talks' end
    else case when p_count = 1 then 'training session' else 'training sessions' end
  end
$$;

create or replace function plc.check_drive() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if (select institution_id from plc.employers where id = new.employer_id) is distinct from new.institution_id then
    raise exception 'the employer belongs to another institution' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.batch_ids) b left join acad.batches x on x.id = b where x.institution_id is distinct from new.institution_id) then
    raise exception 'every batch must belong to the drive''s institution' using errcode = '55000';
  end if;
  if exists (select 1 from unnest(new.rounds) r where length(btrim(r)) not between 2 and 80) then
    raise exception 'round names must be 2 to 80 characters' using errcode = '55000';
  end if;
  if new.session_kinds is not null and new.min_sessions_attended is null then
    raise exception 'choose how many sessions must be attended before choosing their kinds' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'a new drive starts as a draft' using errcode = '55000';
    end if;
    return new;
  end if;
  if (new.institution_id, new.group_id) is distinct from (old.institution_id, old.group_id) then
    raise exception 'a drive cannot move to another institution' using errcode = '55000';
  end if;
  -- Status moves: draft -> open -> closed -> completed; anything not completed may be cancelled.
  if new.status <> old.status and not (
       (old.status = 'draft' and new.status in ('open', 'cancelled'))
    or (old.status = 'open' and new.status in ('closed', 'cancelled'))
    or (old.status = 'closed' and new.status in ('open', 'completed', 'cancelled'))) then
    raise exception 'a % drive cannot become %', old.status, new.status using errcode = '55000';
  end if;
  if old.status in ('completed', 'cancelled') then
    raise exception 'this drive is %; it can no longer change', old.status using errcode = '55000';
  end if;
  -- Once students can see it, the rules they applied under stay fixed.
  if old.status <> 'draft' and (new.employer_id, new.kind, new.rounds, new.batch_ids, new.min_cgpa, new.max_backlogs, new.min_secondary_pct,
       new.min_higher_secondary_pct, new.open_to_placed, new.apply_from, new.min_sessions_attended, new.session_kinds)
       is distinct from (old.employer_id, old.kind, old.rounds, old.batch_ids, old.min_cgpa, old.max_backlogs, old.min_secondary_pct,
       old.min_higher_secondary_pct, old.open_to_placed, old.apply_from, old.min_sessions_attended, old.session_kinds) then
    raise exception 'the eligibility, rounds and opening time of a published drive are fixed; cancel it and create another' using errcode = '55000';
  end if;
  if new.status = 'open' and old.status = 'draft' then
    new.opened_at := now();
  end if;
  return new;
end $$;

create or replace function plc.eligibility(p_drive uuid, p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  d plc.drives;
  e stu.enrolments;
  a record;
  v_reasons text[] := '{}';
  v_max int;
  v_attended int;
begin
  select * into d from plc.drives where id = p_drive;
  select * into e from stu.enrolments where id = p_enrolment;
  select * into a from plc.academics(p_enrolment);
  if e.status not in ('admitted', 'active') then
    v_reasons := array_append(v_reasons, 'Your enrolment is not current');
  end if;
  if not e.batch_id = any (d.batch_ids) then
    v_reasons := array_append(v_reasons, 'The drive is not open to your batch');
  end if;
  if d.min_cgpa is not null then
    if a.cgpa is null then
      v_reasons := array_append(v_reasons, ('Needs a CGPA of ' || d.min_cgpa || '; you have no published result yet'));
    elsif a.cgpa < d.min_cgpa then
      v_reasons := array_append(v_reasons, ('Needs a CGPA of ' || d.min_cgpa || '; yours is ' || round(a.cgpa, 2)));
    end if;
  end if;
  if d.max_backlogs is not null and coalesce(a.backlogs, 0) > d.max_backlogs then
    v_reasons := array_append(v_reasons, ('Allows at most ' || d.max_backlogs || ' backlogs; you have ' || a.backlogs));
  end if;
  if d.min_secondary_pct is not null and (a.secondary_pct is null or a.secondary_pct < d.min_secondary_pct) then
    v_reasons := array_append(v_reasons, ('Needs ' || d.min_secondary_pct || '% in Class 10' || coalesce('; yours is ' || a.secondary_pct || '%', '; not on record')));
  end if;
  if d.min_higher_secondary_pct is not null and (a.higher_secondary_pct is null or a.higher_secondary_pct < d.min_higher_secondary_pct) then
    v_reasons := array_append(v_reasons, ('Needs ' || d.min_higher_secondary_pct || '% in Class 12' || coalesce('; yours is ' || a.higher_secondary_pct || '%', '; not on record')));
  end if;
  if d.min_sessions_attended is not null then
    v_attended := plc.sessions_attended(p_enrolment, d.session_kinds);
    if v_attended < d.min_sessions_attended then
      v_reasons := array_append(v_reasons, ('Needs ' || d.min_sessions_attended || ' ' || plc.session_kinds_text(d.session_kinds, d.min_sessions_attended)
                                            || ' attended; you have attended ' || v_attended));
    end if;
  end if;
  select max_accepted_offers into v_max from plc.settings where institution_id = d.institution_id;
  if d.kind = 'placement' and v_max is not null and not d.open_to_placed and plc.accepted_offers(p_enrolment) >= v_max then
    v_reasons := array_append(v_reasons, 'You have already accepted a placement offer; this drive is not open to placed students');
  end if;
  return jsonb_build_object('eligible', cardinality(v_reasons) = 0, 'reasons', to_jsonb(v_reasons), 'cgpa', a.cgpa, 'backlogs', a.backlogs,
                            'secondaryPct', a.secondary_pct, 'higherSecondaryPct', a.higher_secondary_pct,
                            'sessionsAttended', plc.sessions_attended(p_enrolment, d.session_kinds));
end $$;

create or replace function portal.my_placements(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  return jsonb_build_object(
    'academics', (select jsonb_build_object('cgpa', a.cgpa, 'backlogs', a.backlogs, 'secondaryPct', a.secondary_pct, 'higherSecondaryPct', a.higher_secondary_pct)
                    from plc.academics(p_enrolment) a),
    -- Open drives for the student's batch, and closed ones they applied to.
    'drives', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'title', d.title, 'employer', m.name, 'sector', m.sector, 'website', m.website, 'description', d.description,
        'location', d.location, 'payMin', d.pay_min, 'payMax', d.pay_max, 'applyFrom', d.apply_from, 'applyUntil', d.apply_until, 'rounds', d.rounds,
        'status', d.status, 'canApply', d.status = 'open' and now() between d.apply_from and d.apply_until,
        'rules', jsonb_build_object('minCgpa', d.min_cgpa, 'maxBacklogs', d.max_backlogs, 'minSecondaryPct', d.min_secondary_pct,
                                    'minHigherSecondaryPct', d.min_higher_secondary_pct, 'openToPlaced', d.open_to_placed,
                                    'minSessionsAttended', d.min_sessions_attended, 'sessionKinds', d.session_kinds),
        'eligibility', plc.eligibility(d.id, p_enrolment),
        'application', (select jsonb_build_object('id', a.id, 'status', a.status, 'clearedRounds', a.cleared_rounds, 'appliedAt', a.applied_at,
                          'results', coalesce((select jsonb_agg(jsonb_build_object('round', d.rounds[rr.round_no], 'outcome', rr.outcome) order by rr.round_no)
                                                 from plc.round_results rr where rr.application_id = a.id), '[]'::jsonb),
                          'interviews', coalesce((select jsonb_agg(jsonb_build_object('round', d.rounds[b.round_no], 'startsAt', s.starts_at, 'minutes', s.minutes,
                                                                               'venue', s.venue, 'note', s.note) order by s.starts_at)
                                                    from plc.interview_bookings b join plc.interview_slots s on s.id = b.slot_id
                                                   where b.application_id = a.id), '[]'::jsonb),
                          'offer', (select jsonb_build_object('id', o.id, 'role', o.role, 'pay', o.pay, 'location', o.location, 'joiningDate', o.joining_date,
                                                              'endDate', o.end_date, 'status', o.status, 'respondBy', o.respond_by, 'offerRef', o.offer_ref)
                                      from plc.offers o where o.application_id = a.id))
                          from plc.applications a where a.drive_id = d.id and a.enrolment_id = p_enrolment)
      ) order by d.apply_until desc)
        from plc.drives d join plc.employers m on m.id = d.employer_id
       where d.institution_id = e.institution_id and d.status <> 'draft'
         and ((d.status = 'open' and e.batch_id = any (d.batch_ids))
              or exists (select 1 from plc.applications a where a.drive_id = d.id and a.enrolment_id = p_enrolment))), '[]'::jsonb),
    'internships', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'organisation', i.organisation, 'role', i.role, 'startDate', i.start_date, 'endDate', i.end_date,
                                          'stipend', i.stipend, 'mentorName', i.mentor_name, 'status', i.status) order by i.start_date desc)
        from plc.internships i where i.enrolment_id = p_enrolment), '[]'::jsonb));
end $$;
