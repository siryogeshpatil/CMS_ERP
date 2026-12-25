-- EXM: revaluation of published marks (SRS PRG-03: the regulation version defines revaluation).
--
-- A group marks which exam types can be revalued (usually the university's end-semester papers).
-- Once a period's results are published, a student may ask, from the portal and within the
-- regulation's window (counted from the first publication of that period), for a revaluation of
-- any of their marks from such an exam type. Someone other than the person who entered the original
-- marks records the revalued marks; the regulation's rule then decides the final marks: the higher
-- of the two, the latest, or their average, and a change smaller than its minimum (a percent of the
-- paper's maximum) leaves the original. Original marks are never overwritten: the result is revised
-- (a new revision of the period's results, computed with the final marks) and published as usual.

alter table exm.exam_types add column revaluable boolean not null default false;

create type exm.revaluation_status as enum ('requested', 'decided', 'rejected', 'withdrawn');

create table exm.revaluations (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  mark_id uuid not null references exm.marks (id),
  batch_id uuid not null,
  period_seq int not null,
  subject_id uuid not null,
  component_id uuid not null,
  status exm.revaluation_status not null default 'requested',
  reason text check (reason is null or length(reason) between 1 and 500),
  original_marks numeric(6, 2) not null,
  max_marks numeric(6, 2) not null,
  revalued_marks numeric(6, 2) check (revalued_marks is null or revalued_marks >= 0),
  final_marks numeric(6, 2),
  -- The regulation's rule as it was applied: higher_of, latest or average.
  rule text,
  note text check (note is null or length(note) between 1 and 1000),
  requested_by uuid not null references iam.users (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (revalued_marks is null or revalued_marks <= max_marks),
  check ((status = 'decided') = (revalued_marks is not null and final_marks is not null and decided_by is not null)),
  check (status <> 'rejected' or note is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
-- One live request per mark; a withdrawn one may be asked again within the window.
create unique index revaluations_once on exm.revaluations (mark_id) where status <> 'withdrawn';
create index revaluations_inst_idx on exm.revaluations (institution_id, status, requested_at);
create index revaluations_enrolment_idx on exm.revaluations (enrolment_id);

-- The marks of a student that can be revalued now or were: from revaluable exam types, in a
-- period whose results are published, with the window's last day under the student's regulation.
create or replace function exm.revaluable(p_enrolment uuid)
returns table (mark_id uuid, batch_id uuid, period_seq int, subject_id uuid, subject_code text, subject_name text,
               component_id uuid, component_name text, marks numeric, max_marks numeric, open_until date)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with e as (
    select en.id, en.batch_id, en.institution_id, (rv.rules -> 'revaluation' ->> 'windowDays')::int as days,
           coalesce((select timezone from org.institutions where id = en.institution_id), 'Asia/Kolkata') as tz
      from stu.enrolments en join acad.regulation_versions rv on rv.id = en.regulation_version_id
     where en.id = p_enrolment
  ), periods as (
    -- Periods with a published result for this student, and when the period was first published.
    select rr.period_seq, rr.academic_year_id,
           (select min(x.published_at) from exm.result_runs x where x.batch_id = rr.batch_id and x.period_seq = rr.period_seq and x.published_at is not null) as first_published
      from exm.result_runs rr join e on e.batch_id = rr.batch_id
     where rr.status = 'published' and rr.published_at is not null
       and exists (select 1 from exm.results r where r.run_id = rr.id and r.enrolment_id = e.id)
  )
  select m.id, e.batch_id, p.period_seq, sub.id, sub.code::text, sub.name, c.id, c.name, m.marks, c.max_marks,
         ((p.first_published at time zone e.tz)::date + e.days)
    from e join periods p on true
    join acad.batches b on b.id = e.batch_id
    join acad.programme_periods pp on pp.programme_version_id = b.programme_version_id and pp.seq_no = p.period_seq
    join acad.curriculum_subjects cs on cs.programme_period_id = pp.id
    join acad.subjects sub on sub.id = cs.subject_id
    join exm.schemes s on s.programme_version_id = b.programme_version_id and s.subject_id = sub.id
                      and s.academic_year_id = p.academic_year_id and s.status = 'approved'
    join exm.scheme_components c on c.scheme_id = s.id
    join exm.exam_types t on t.id = c.exam_type_id and t.revaluable
    join exm.mark_sheets ms on ms.component_id = c.id and ms.batch_id = e.batch_id and ms.status = 'approved'
    join exm.marks m on m.sheet_id = ms.id and m.enrolment_id = e.id and m.attendance = 'present'
$$;
revoke execute on function exm.revaluable(uuid) from public;

create or replace function exm.check_revaluation() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_rules jsonb;
  v_rule text;
  v_min numeric;
  v_dec int;
  v_entered_by uuid;
  v_final numeric;
begin
  if tg_op = 'INSERT' then
    new.status := 'requested';
    return new;
  end if;
  if (new.enrolment_id, new.mark_id, new.original_marks, new.max_marks, new.requested_by, new.group_id, new.institution_id)
     is distinct from (old.enrolment_id, old.mark_id, old.original_marks, old.max_marks, old.requested_by, old.group_id, old.institution_id) then
    raise exception 'a revaluation request cannot move' using errcode = '55000';
  end if;
  if old.status <> 'requested' then
    raise exception 'this revaluation is already %', old.status using errcode = '55000';
  end if;
  if new.status = 'decided' then
    select ms.submitted_by into v_entered_by from exm.marks m join exm.mark_sheets ms on ms.id = m.sheet_id where m.id = new.mark_id;
    if app.current_user_id() is not distinct from v_entered_by then
      raise exception 'someone other than the person who entered the original marks must revalue them' using errcode = '55000';
    end if;
    if new.revalued_marks is null then
      raise exception 'give the revalued marks' using errcode = '22023';
    end if;
    if new.revalued_marks > new.max_marks then
      raise exception 'marks cannot exceed the maximum of %', trim_scale(new.max_marks) using errcode = '22023';
    end if;
    select rv.rules into v_rules from stu.enrolments e join acad.regulation_versions rv on rv.id = e.regulation_version_id where e.id = new.enrolment_id;
    v_rule := v_rules -> 'revaluation' ->> 'rule';
    v_min := coalesce((v_rules -> 'revaluation' ->> 'minChangeToApply')::numeric, 0);
    v_dec := least(2, coalesce((v_rules -> 'rounding' ->> 'marksDecimals')::int, 2));
    v_final := case v_rule
                 when 'higher_of' then greatest(new.original_marks, new.revalued_marks)
                 when 'latest' then new.revalued_marks
                 else round((new.original_marks + new.revalued_marks) / 2, v_dec)
               end;
    -- A change below the regulation's minimum (a percent of the paper's maximum) leaves the original marks.
    if abs(new.revalued_marks - new.original_marks) < v_min * new.max_marks / 100 then
      v_final := new.original_marks;
    end if;
    new.rule := v_rule;
    new.final_marks := v_final;
    new.decided_by := app.current_user_id();
    new.decided_at := now();
  elsif new.status = 'rejected' then
    if new.note is null then
      raise exception 'give the reason for turning it down' using errcode = '22023';
    end if;
    new.decided_by := app.current_user_id();
    new.decided_at := now();
  elsif new.status = 'withdrawn' then
    if app.current_user_id() is distinct from old.requested_by then
      raise exception 'only the student can withdraw the request' using errcode = '55000';
    end if;
  else
    raise exception 'a revaluation cannot go back to requested' using errcode = '55000';
  end if;
  return new;
end $$;
create trigger check_revaluation before insert or update on exm.revaluations for each row execute function exm.check_revaluation();

-- The student hears the outcome.
create or replace function exm.on_revaluation() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_title text;
  v_body text;
  v_label text := (select sub.code || ' ' || c.name from acad.subjects sub, exm.scheme_components c where sub.id = new.subject_id and c.id = new.component_id);
begin
  if new.status = old.status or new.status not in ('decided', 'rejected') then
    return null;
  end if;
  if new.status = 'decided' then
    v_title := 'Revaluation done: ' || v_label;
    v_body := case when new.final_marks = new.original_marks
                then 'Your marks stay at ' || trim_scale(new.original_marks) || ' out of ' || trim_scale(new.max_marks) || '.'
                else 'Your marks change from ' || trim_scale(new.original_marks) || ' to ' || trim_scale(new.final_marks) || ' out of '
                     || trim_scale(new.max_marks) || '. Your result will be revised.' end;
  else
    v_title := 'Revaluation not taken up: ' || v_label;
    v_body := new.note;
  end if;
  perform ntf.send(array[ntf.enrolment_user(new.enrolment_id)], new.group_id, new.institution_id, 'exam.revaluation', v_title, v_body,
                   '/portal/results', new.id);
  return null;
end $$;
create trigger notify after update on exm.revaluations for each row execute function exm.on_revaluation();

insert into ntf.event_types (kind, label, recipients, can_opt_out) values ('exam.revaluation', 'Revaluation outcome', 'The student', false);

create trigger touch before update on exm.revaluations for each row execute function app.touch_row();
create trigger audit after insert or update or delete on exm.revaluations for each row execute function ops.audit_row();
alter table exm.revaluations enable row level security;
create policy rw on exm.revaluations for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, update (status, revalued_marks, note, updated_by) on exm.revaluations to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Student portal

-- Each revaluable mark with its window and any request.
create or replace function portal.my_revaluations(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'markId', x.mark_id, 'periodSeq', x.period_seq, 'subjectCode', x.subject_code, 'subjectName', x.subject_name,
      'componentName', x.component_name, 'marks', x.marks, 'maxMarks', x.max_marks, 'openUntil', x.open_until,
      'open', x.open_until >= (now() at time zone coalesce((select timezone from org.institutions o join stu.enrolments en on en.institution_id = o.id where en.id = p_enrolment), 'Asia/Kolkata'))::date,
      'request', (select jsonb_build_object('id', r.id, 'status', r.status, 'reason', r.reason, 'requestedAt', r.requested_at,
                                            'finalMarks', r.final_marks, 'note', case when r.status = 'rejected' then r.note end, 'decidedAt', r.decided_at)
                    from exm.revaluations r where r.mark_id = x.mark_id and r.status <> 'withdrawn')
    ) order by x.period_seq desc, x.subject_code, x.component_name)
      from exm.revaluable(p_enrolment) x), '[]'::jsonb);
end $$;

create or replace function portal.request_revaluation(p_enrolment uuid, p_mark uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  x record;
  e stu.enrolments;
  v_id uuid;
  v_today date;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into x from exm.revaluable(p_enrolment) r where r.mark_id = p_mark;
  if x.mark_id is null then
    raise exception 'mark not found' using errcode = 'P0002';
  end if;
  v_today := (now() at time zone coalesce((select timezone from org.institutions where id = e.institution_id), 'Asia/Kolkata'))::date;
  if x.open_until < v_today then
    raise exception 'the window for revaluation closed on %', to_char(x.open_until, 'DD Mon YYYY') using errcode = '55000';
  end if;
  if exists (select 1 from exm.revaluations where mark_id = p_mark and status <> 'withdrawn') then
    raise exception 'you have already asked for this to be revalued' using errcode = '55000';
  end if;
  insert into exm.revaluations (group_id, institution_id, enrolment_id, mark_id, batch_id, period_seq, subject_id, component_id,
                                reason, original_marks, max_marks, requested_by, updated_by)
  values (e.group_id, e.institution_id, p_enrolment, p_mark, x.batch_id, x.period_seq, x.subject_id, x.component_id,
          nullif(btrim(p_reason), ''), x.marks, x.max_marks, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

create or replace function portal.withdraw_revaluation(p_enrolment uuid, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  update exm.revaluations set status = 'withdrawn', updated_by = app.current_user_id()
   where id = p_id and enrolment_id = p_enrolment and status = 'requested';
  if not found then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
end $$;

revoke execute on function portal.my_revaluations(uuid), portal.request_revaluation(uuid, uuid, text), portal.withdraw_revaluation(uuid, uuid) from public;
grant execute on function portal.my_revaluations(uuid), portal.request_revaluation(uuid, uuid, text), portal.withdraw_revaluation(uuid, uuid) to ucmaqs_app;
