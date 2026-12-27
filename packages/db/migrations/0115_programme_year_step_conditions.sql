-- WFL-01: steps that apply only to students of some programmes or in some years of study, for
-- example the BCom coordinator for requests from BCom students, or the training and placement
-- officer for final-year students. A student's request (fee relief, an attendance correction, or a
-- request raised from a request type) carries the enrolment's programme and year of study; leave and
-- staff requests carry neither, so such steps are left out for them, as with categories.
--
-- The year of study comes from the enrolment's current period and the programme version's own
-- structure: periods a year = number of periods / duration in years (from years, months or weeks).
-- Where that cannot be worked out (a duration in hours, say), the year is unknown and steps for some
-- years do not apply.

alter table wfl.steps
  add column programme_ids uuid[] check (programme_ids is null or cardinality(programme_ids) between 1 and 50),
  add column study_years int[] check (study_years is null or (cardinality(study_years) between 1 and 10 and 1 <= all (study_years) and 10 >= all (study_years)));

create or replace function wfl.check_step() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w wfl.workflows;
begin
  select * into w from wfl.workflows where id = new.workflow_id;
  if w.institution_id <> new.institution_id or w.group_id <> new.group_id then
    raise exception 'the step belongs to another institution' using errcode = '22023';
  end if;
  if not exists (select 1 from iam.roles r where r.id = new.role_id and (r.group_id is null or r.group_id = w.group_id) and r.code not in ('student', 'alumni')) then
    raise exception 'role not found' using errcode = '22023';
  end if;
  if new.escalate_role_id is not null and (new.escalate_role_id = new.role_id or not exists (
       select 1 from iam.roles r where r.id = new.escalate_role_id and (r.group_id is null or r.group_id = w.group_id) and r.code not in ('student', 'alumni'))) then
    raise exception 'choose a different role to escalate to' using errcode = '22023';
  end if;
  if new.leave_type_ids is not null and exists (
       select 1 from unnest(new.leave_type_ids) x(id)
        where not exists (select 1 from hrm.leave_types t where t.id = x.id and t.institution_id = w.institution_id)) then
    raise exception 'leave type not found' using errcode = '22023';
  end if;
  if new.category_ids is not null and exists (
       select 1 from unnest(new.category_ids) x(id)
        where not exists (select 1 from stu.reservation_categories c where c.id = x.id and c.group_id = w.group_id)) then
    raise exception 'category not found' using errcode = '22023';
  end if;
  if new.programme_ids is not null and exists (
       select 1 from unnest(new.programme_ids) x(id)
        where not exists (select 1 from acad.programmes p where p.id = x.id and p.institution_id = w.institution_id)) then
    raise exception 'programme not found' using errcode = '22023';
  end if;
  if new.min_amount is not null and (new.min_days is not null or new.leave_type_ids is not null) then
    raise exception 'a step applies either from an amount or to some leave, not both' using errcode = '22023';
  end if;
  if new.category_ids is not null and (new.min_days is not null or new.leave_type_ids is not null) then
    raise exception 'a step applies either to some students'' categories or to some leave, not both' using errcode = '22023';
  end if;
  if (new.programme_ids is not null or new.study_years is not null) and (new.min_days is not null or new.leave_type_ids is not null) then
    raise exception 'a step applies either to some students'' programmes or years or to some leave, not both' using errcode = '22023';
  end if;
  return new;
end $$;

-- The programme a student's request is judged by.
create or replace function wfl.enrolment_programme(p_enrolment uuid) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select v.programme_id from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id where e.id = p_enrolment
$$;
revoke execute on function wfl.enrolment_programme(uuid) from public;

-- The year of study: the current period over the periods in a year of the programme version.
create or replace function wfl.enrolment_year(p_enrolment uuid) returns int
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when x.per_year is null or x.per_year <= 0 then null
              else least(10, greatest(1, ceil(e.current_period_seq / x.per_year)::int)) end
    from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id
    cross join lateral (select v.period_count / nullif(case v.duration_unit when 'years' then v.duration_value
                                                                           when 'months' then v.duration_value / 12
                                                                           when 'weeks' then v.duration_value / 52 end, 0) as per_year) x
   where e.id = p_enrolment
$$;
revoke execute on function wfl.enrolment_year(uuid) from public;

-- The steps of a workflow that apply to a request, numbered from 1; null when none apply.
drop function wfl.steps_for(uuid, numeric, numeric, uuid, uuid);
create function wfl.steps_for(p_workflow uuid, p_amount numeric, p_days numeric default null, p_leave_type uuid default null, p_category uuid default null,
                              p_programme uuid default null, p_year int default null)
returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_agg(jsonb_build_object('seq', s.n, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours,
                                      'minAmount', s.min_amount, 'escalateRoleId', s.escalate_role_id, 'escalateRoleName', er.name,
                                      'minDays', s.min_days,
                                      'leaveTypeNames', (select jsonb_agg(t.name order by t.name) from hrm.leave_types t where t.id = any (s.leave_type_ids)),
                                      'categoryNames', (select jsonb_agg(c.name order by c.name) from stu.reservation_categories c where c.id = any (s.category_ids)),
                                      'programmeNames', (select jsonb_agg(p.name order by p.name) from acad.programmes p where p.id = any (s.programme_ids)),
                                      'studyYears', to_jsonb(s.study_years))
                   order by s.n)
    from (select x.*, row_number() over (order by x.seq)::int as n from wfl.steps x
           where x.workflow_id = p_workflow
             and (x.min_amount is null or (p_amount is not null and p_amount >= x.min_amount))
             and (x.min_days is null or (p_days is not null and p_days >= x.min_days))
             and (x.leave_type_ids is null or (p_leave_type is not null and p_leave_type = any (x.leave_type_ids)))
             and (x.category_ids is null or (p_category is not null and p_category = any (x.category_ids)))
             and (x.programme_ids is null or (p_programme is not null and p_programme = any (x.programme_ids)))
             and (x.study_years is null or (p_year is not null and p_year = any (x.study_years)))) s
    join iam.roles r on r.id = s.role_id left join iam.roles er on er.id = s.escalate_role_id
$$;
revoke execute on function wfl.steps_for(uuid, numeric, numeric, uuid, uuid, uuid, int) from public;

drop function wfl.start(uuid, uuid, uuid, text, uuid, text, text, numeric, numeric, uuid, uuid);
-- Starts a workflow request for a record of another module, with the steps that apply to its
-- amount, its days and type of leave, or its student's category, programme and year of study.
-- Called only by that module's own functions, which have already checked who may raise it.
create function wfl.start(p_workflow uuid, p_requester uuid, p_department uuid, p_subject text, p_subject_id uuid, p_title text, p_details text,
                          p_amount numeric default null, p_days numeric default null, p_leave_type uuid default null, p_category uuid default null,
                          p_programme uuid default null, p_year int default null)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  w wfl.workflows;
  v_steps jsonb;
  v_id uuid;
begin
  select * into w from wfl.workflows where id = p_workflow and active;
  if not found then
    return null;
  end if;
  v_steps := wfl.steps_for(w.id, p_amount, p_days, p_leave_type, p_category, p_programme, p_year);
  if v_steps is null then
    return null;
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, subject, subject_id, requester_id, department_id, title, details, steps, amount, due_at,
                            created_by, updated_by)
  values (w.group_id, w.institution_id, null, p_subject, p_subject_id, p_requester, p_department, p_title, coalesce(p_details, ''), v_steps, p_amount,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, app.current_user_id(), 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || wfl.type_name(null, p_subject));
  return v_id;
end $$;
revoke execute on function wfl.start(uuid, uuid, uuid, text, uuid, text, text, numeric, numeric, uuid, uuid, uuid, int) from public;

-- Fee relief carries the invoiced student's category, programme and year.
create or replace function fin.start_concession_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_workflow uuid;
  v_inv text;
  v_enr text;
  v_enrolment uuid;
begin
  select concession_workflow_id into v_workflow from fin.settings where institution_id = new.institution_id;
  if v_workflow is null then
    return new;
  end if;
  select i.number, e.enrolment_no, e.id into v_inv, v_enr, v_enrolment
    from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id where i.id = new.invoice_id;
  new.workflow_request_id := wfl.start(v_workflow, new.requested_by, null, 'concession', new.id,
    left(new.scheme_name || ' · ₹' || to_char(new.amount, 'FM99,99,99,990.00') || ' on ' || v_inv || ' (' || v_enr || ')', 200),
    new.reason || coalesce(E'\nReference: ' || new.reference, ''), new.amount, null, null, wfl.enrolment_category(v_enrolment),
    wfl.enrolment_programme(v_enrolment), wfl.enrolment_year(v_enrolment));
  return new;
end $$;

-- Attendance corrections carry the student's category, programme and year.
create or replace function att.start_correction_workflow() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_workflow uuid;
  v_dept uuid;
  v_title text;
begin
  select correction_workflow_id into v_workflow from att.settings where institution_id = new.institution_id;
  if v_workflow is null then
    return new;
  end if;
  select p.department_id,
         sub.code || ' lecture ' || l.lecture_no || ', ' || to_char(l.lecture_date, 'DD Mon YYYY') || ' · ' || e.enrolment_no
           || ' (' || coalesce(fc.code, 'unmarked') || ' to ' || tc.code || ')'
    into v_dept, v_title
    from tt.lectures l
    join acad.subjects sub on sub.id = l.subject_id
    join acad.batches b on b.id = l.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id
    join stu.enrolments e on e.id = new.enrolment_id
    left join att.status_codes fc on fc.id = new.from_status_code_id
    join att.status_codes tc on tc.id = new.to_status_code_id
   where l.id = new.lecture_id;
  new.workflow_request_id := wfl.start(v_workflow, new.requested_by, v_dept, 'correction', new.id, left(v_title, 200), new.reason,
                                       null, null, null, wfl.enrolment_category(new.enrolment_id),
                                       wfl.enrolment_programme(new.enrolment_id), wfl.enrolment_year(new.enrolment_id));
  return new;
end $$;

-- A request a student raises from a request type carries their category, programme and year; a staff request none.
create or replace function wfl.submit(p_type uuid, p_title text, p_details text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  me uuid := app.current_user_id();
  t wfl.request_types;
  v_student boolean;
  v_staff boolean;
  v_dept uuid;
  v_enrolment uuid;
  v_category uuid;
  v_programme uuid;
  v_year int;
  v_steps jsonb;
  v_id uuid;
begin
  select * into t from wfl.request_types where id = p_type and active;
  if not found or not exists (select 1 from wfl.workflows w where w.id = t.workflow_id and w.active) then
    raise exception 'request type not found' using errcode = 'P0002';
  end if;
  select p.department_id, e.id into v_dept, v_enrolment
    from stu.students s join stu.enrolments e on e.student_id = s.id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
   where s.user_id = me and e.institution_id = t.institution_id and e.status in ('admitted', 'active')
   order by e.created_at desc limit 1;
  v_student := found;
  v_staff := exists (select 1 from iam.user_role_assignments a
                      where a.user_id = me and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
                        and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = t.institution_id)
                             or (a.scope_type = 'group' and a.group_id = t.group_id)));
  if not ((t.requesters in ('students', 'everyone') and v_student) or (t.requesters in ('staff', 'everyone') and v_staff)) then
    raise exception 'request type not found' using errcode = 'P0002';
  end if;
  if v_staff and (t.requesters = 'staff' or not v_student) then
    select coalesce((select department_id from hrm.staff where user_id = me and institution_id = t.institution_id),
                    (select a.scope_id from iam.user_role_assignments a where a.user_id = me and a.scope_type = 'department'
                        and a.institution_id = t.institution_id and a.revoked_at is null limit 1))
      into v_dept;
  else
    v_category := wfl.enrolment_category(v_enrolment);
    v_programme := wfl.enrolment_programme(v_enrolment);
    v_year := wfl.enrolment_year(v_enrolment);
  end if;
  -- A request raised this way carries no amount, so steps for amounts from a threshold are left out.
  v_steps := wfl.steps_for(t.workflow_id, null, null, null, v_category, v_programme, v_year);
  if v_steps is null then
    raise exception 'this request type''s workflow has no steps that apply to it' using errcode = '55000';
  end if;
  insert into wfl.requests (group_id, institution_id, request_type_id, requester_id, department_id, title, details, steps, due_at, created_by, updated_by)
  values (t.group_id, t.institution_id, t.id, me, v_dept, p_title, coalesce(p_details, ''), v_steps,
          now() + make_interval(hours => (v_steps -> 0 ->> 'slaHours')::int), me, me)
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq) values (v_id, me, 'submitted', null);
  perform wfl.notify_assignees(v_id, 'workflow.task', 'To approve: ' || t.name);
  return v_id;
end $$;

-- The number of steps every request of a type goes through (steps with a condition are left out).
create or replace function wfl.available_types()
returns table (id uuid, institution_id uuid, institution_name text, name text, description text, steps int)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select t.id, t.institution_id, i.name, t.name, t.description,
         (select count(*)::int from wfl.steps s
           where s.workflow_id = t.workflow_id and s.min_amount is null and s.min_days is null and s.leave_type_ids is null and s.category_ids is null
             and s.programme_ids is null and s.study_years is null)
    from wfl.request_types t join wfl.workflows w on w.id = t.workflow_id and w.active join org.institutions i on i.id = t.institution_id
   where t.active
     and ((t.requesters in ('students', 'everyone') and exists (
            select 1 from stu.students s join stu.enrolments e on e.student_id = s.id
             where s.user_id = app.current_user_id() and e.institution_id = t.institution_id and e.status in ('admitted', 'active')))
       or (t.requesters in ('staff', 'everyone') and exists (
            select 1 from iam.user_role_assignments a
             where a.user_id = app.current_user_id() and a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
               and ((a.scope_type in ('institution', 'campus', 'department') and a.institution_id = t.institution_id)
                    or (a.scope_type = 'group' and a.group_id = t.group_id)))))
   order by i.name, t.name
$$;
