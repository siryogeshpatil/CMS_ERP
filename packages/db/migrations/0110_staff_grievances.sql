-- GRV with HRM: staff raise grievances too. A member of staff raises one from My HR, in the same
-- categories, with the same deadlines, escalation, replies and confidentiality as a student. Staff
-- who handle grievances see it as from a member of staff; a confidential one never shows who.

alter table grv.grievances alter column enrolment_id drop not null;
alter table grv.grievances add column staff_id uuid references hrm.staff (id);
alter table grv.grievances add constraint grievances_one_raiser check ((enrolment_id is null) <> (staff_id is null));
create index grievances_staff_idx on grv.grievances (staff_id) where staff_id is not null;
-- Who raised it stays out of the audit log, as for students.
drop trigger audit on grv.grievances;
create trigger audit after insert or update or delete on grv.grievances for each row
  execute function ops.audit_row('enrolment_id', 'staff_id', 'raised_by', 'updated_by');
grant select (staff_id) on grv.grievances to ucmaqs_app;

-- The raiser's updates go to My HR for staff and to the portal for students.
create or replace function grv.tell_student(g grv.grievances, p_title text, p_body text, p_source uuid) returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select ntf.send(array[g.raised_by], g.group_id, g.institution_id, 'grievance.update', g.ref || ': ' || p_title, coalesce(p_body, ''),
                  case when g.staff_id is null then '/portal/grievances/' else '/my-hr/grievances/' end || g.id, p_source)
$$;
revoke execute on function grv.tell_student(grv.grievances, text, text, uuid) from public;

-- Who raised it, as staff may see it: nothing for a confidential grievance unless p_reveal.
create or replace function grv.raiser(p_id uuid, p_reveal boolean default false) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when g.staff_id is not null then
           (select jsonb_build_object('kind', 'staff', 'studentName', u.display_name, 'enrolmentNo', null, 'batchCode', null,
                                      'employeeCode', st.employee_code, 'designation', st.designation)
              from hrm.staff st join iam.users u on u.id = st.user_id where st.id = g.staff_id)
         else
           (select jsonb_build_object('kind', 'student', 'studentName', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                                      'enrolmentNo', e.enrolment_no, 'batchCode', b.code)
              from stu.enrolments e join stu.students s on s.id = e.student_id left join acad.batches b on b.id = e.batch_id
             where e.id = g.enrolment_id)
         end
    from grv.grievances g
   where g.id = p_id and app.can_see(g.group_id, g.institution_id) and (not g.confidential or p_reveal)
$$;
revoke execute on function grv.raiser(uuid, boolean) from public;
grant execute on function grv.raiser(uuid, boolean) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- What the person who raised a grievance does with it, whoever they are.

create or replace function grv.raiser_view(g grv.grievances) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
      'id', g.id, 'ref', g.ref, 'subject', g.subject, 'description', g.description, 'categoryName', c.name, 'status', g.status,
      'confidential', g.confidential, 'resolution', g.resolution, 'resolvedAt', g.resolved_at, 'closedAt', g.closed_at,
      'satisfaction', g.satisfaction, 'createdAt', g.created_at, 'escalationLevel', g.escalation_level,
      'canReopenUntil', case when g.status in ('resolved', 'rejected') then g.resolved_at + make_interval(days => c.reopen_days) end,
      'actions', coalesce((
        select jsonb_agg(jsonb_build_object('id', a.id, 'at', a.at, 'kind', a.kind,
                                            'by', case a.actor_kind when 'student' then 'You' else a.actor_name end,
                                            'fromStatus', a.from_status, 'toStatus', a.to_status, 'body', a.body) order by a.at)
          from grv.actions a where a.grievance_id = g.id and not a.internal and a.kind <> 'assigned'), '[]'::jsonb))
    from grv.categories c where c.id = g.category_id
$$;
revoke execute on function grv.raiser_view(grv.grievances) from public;

create or replace function grv.raiser_reply(g grv.grievances, p_body text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_action uuid;
begin
  if g.status not in ('open', 'in_progress') then
    raise exception 'replies are for grievances still being handled; reopen a decision instead' using errcode = '55000';
  end if;
  if length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'write a reply' using errcode = '22023';
  end if;
  v_action := grv.log(g, 'comment', 'student', null, null, null, p_body, false);
  update grv.grievances set updated_at = now() where id = g.id;
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.reply',
                         case when g.staff_id is null then 'student replied' else 'staff member replied' end, left(p_body, 200), v_action);
end $$;
revoke execute on function grv.raiser_reply(grv.grievances, text) from public;

-- p_action: 'close' (accept a decision, optional satisfaction 1-5), 'reopen' (needs a reason),
-- or 'withdraw' (an undecided grievance).
create or replace function grv.raiser_respond(g grv.grievances, p_action text, p_body text, p_satisfaction int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c grv.categories;
  v_from grv.status := g.status;
  v_action uuid;
  v_who text := case when g.staff_id is null then 'the student' else 'the staff member' end;
begin
  select * into c from grv.categories where id = g.category_id;
  if p_satisfaction is not null and p_action <> 'close' then
    raise exception 'a rating is given only when closing' using errcode = '22023';
  end if;
  if p_action = 'close' then
    if g.status not in ('resolved', 'rejected') then
      raise exception 'only a decided grievance can be closed' using errcode = '55000';
    end if;
    update grv.grievances set status = 'closed', closed_at = now(), satisfaction = p_satisfaction, updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'closed', 'student', v_from, 'closed', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.closed', 'closed by ' || v_who,
                           case when p_satisfaction is not null then 'Satisfaction ' || p_satisfaction || ' of 5' else '' end, v_action);
  elsif p_action = 'reopen' then
    if g.status not in ('resolved', 'rejected') then
      raise exception 'only a decided grievance can be reopened' using errcode = '55000';
    end if;
    if now() > g.resolved_at + make_interval(days => c.reopen_days) then
      raise exception 'the time to reopen this grievance has passed' using errcode = '55000';
    end if;
    if length(btrim(coalesce(p_body, ''))) < 3 then
      raise exception 'say why you are reopening it' using errcode = '22023';
    end if;
    update grv.grievances
       set status = 'in_progress', resolved_at = null, resolution = null, outcome = null, reopen_count = reopen_count + 1,
           due_at = now() + make_interval(hours => c.sla_hours), updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'reopened', 'student', v_from, 'in_progress', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.reopened', 'reopened by ' || v_who, left(p_body, 200), v_action);
  elsif p_action = 'withdraw' then
    if g.status not in ('open', 'in_progress') then
      raise exception 'only a grievance still being handled can be withdrawn' using errcode = '55000';
    end if;
    update grv.grievances set status = 'closed', closed_at = now(), updated_by = app.current_user_id()
     where id = g.id returning * into g;
    v_action := grv.log(g, 'withdrawn', 'student', v_from, 'closed', null, p_body, false);
    perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.withdrawn', 'withdrawn by ' || v_who, g.subject, v_action);
  else
    raise exception 'unknown action' using errcode = '22023';
  end if;
end $$;
revoke execute on function grv.raiser_respond(grv.grievances, text, text, int) from public;

-- ---------------------------------------------------------------------------
-- My HR: the member of staff's own grievances. prv.my_staff checks the staff record is theirs.

create or replace function grv.staff_categories(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'slaHours', c.sla_hours,
                                        'allowConfidential', c.allow_confidential) order by c.name)
      from grv.categories c where c.institution_id = s.institution_id and c.active), '[]'::jsonb);
end $$;

create or replace function grv.staff_raise(p_staff uuid, p_category uuid, p_subject text, p_description text, p_confidential boolean)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
  c grv.categories;
  g grv.grievances;
  v_year int;
  v_n int;
  v_action uuid;
begin
  if s.status <> 'active' then
    raise exception 'only current staff can raise a grievance here' using errcode = '55000';
  end if;
  select * into c from grv.categories where id = p_category and institution_id = s.institution_id and active;
  if c.id is null then
    raise exception 'category not found' using errcode = '22023';
  end if;
  if p_confidential and not c.allow_confidential then
    raise exception 'this category does not take confidential grievances' using errcode = '22023';
  end if;
  if (select count(*) from grv.grievances where staff_id = s.id and created_at > now() - interval '1 day') >= 10 then
    raise exception 'you have raised many grievances today; please wait before raising another' using errcode = '55000';
  end if;
  v_year := extract(year from now() at time zone coalesce((select timezone from org.institutions where id = s.institution_id), 'Asia/Kolkata'));
  insert into grv.counters (institution_id, year, last) values (s.institution_id, v_year, 1)
  on conflict (institution_id, year) do update set last = grv.counters.last + 1
  returning last into v_n;
  insert into grv.grievances (group_id, institution_id, ref, category_id, staff_id, raised_by, subject, description, confidential,
                              assigned_to, due_at, updated_by)
  values (s.group_id, s.institution_id, 'GRV-' || v_year || '-' || lpad(v_n::text, 5, '0'), c.id, s.id, app.current_user_id(),
          btrim(p_subject), btrim(p_description), coalesce(p_confidential, false),
          -- A grievance is never handled by the person who raised it.
          case when c.handler_user_id is not null and c.handler_user_id <> app.current_user_id()
                    and grv.is_handler(c.institution_id, c.handler_user_id) then c.handler_user_id end,
          now() + make_interval(hours => c.sla_hours), app.current_user_id())
  returning * into g;
  v_action := grv.log(g, 'submitted', 'student', null, 'open', g.assigned_to, null, false);
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.new', 'new grievance from staff (' || c.name || ')', g.subject, v_action);
  return g.id;
end $$;

create or replace function grv.staff_grievance_for(p_staff uuid, p_id uuid) returns grv.grievances
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
  g grv.grievances;
begin
  select * into g from grv.grievances where id = p_id and staff_id = s.id for update;
  if g.id is null then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return g;
end $$;
revoke execute on function grv.staff_grievance_for(uuid, uuid) from public;

create or replace function grv.my_staff_grievances(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', g.id, 'ref', g.ref, 'subject', g.subject, 'categoryName', c.name, 'status', g.status,
                                        'confidential', g.confidential, 'createdAt', g.created_at, 'updatedAt', g.updated_at) order by g.created_at desc)
      from grv.grievances g join grv.categories c on c.id = g.category_id
     where g.staff_id = s.id), '[]'::jsonb);
end $$;

create or replace function grv.my_staff_grievance(p_staff uuid, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff := prv.my_staff(p_staff);
  g grv.grievances;
begin
  select * into g from grv.grievances where id = p_id and staff_id = s.id;
  if g.id is null then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return grv.raiser_view(g);
end $$;

create or replace function grv.staff_grievance_reply(p_staff uuid, p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform grv.raiser_reply(grv.staff_grievance_for(p_staff, p_id), p_body);
end $$;

create or replace function grv.staff_grievance_respond(p_staff uuid, p_id uuid, p_action text, p_body text, p_satisfaction int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform grv.raiser_respond(grv.staff_grievance_for(p_staff, p_id), p_action, p_body, p_satisfaction);
end $$;

revoke execute on function grv.staff_categories(uuid), grv.staff_raise(uuid, uuid, text, text, boolean), grv.my_staff_grievances(uuid),
       grv.my_staff_grievance(uuid, uuid), grv.staff_grievance_reply(uuid, uuid, text), grv.staff_grievance_respond(uuid, uuid, text, text, int) from public;
grant execute on function grv.staff_categories(uuid), grv.staff_raise(uuid, uuid, text, text, boolean), grv.my_staff_grievances(uuid),
      grv.my_staff_grievance(uuid, uuid), grv.staff_grievance_reply(uuid, uuid, text), grv.staff_grievance_respond(uuid, uuid, text, text, int) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Nobody handles a grievance they raised themselves, and it is not assigned to them.

create or replace function grv.load(p_id uuid) returns grv.grievances
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances;
begin
  select * into g from grv.grievances where id = p_id for update;
  if g.id is null or not app.can_see(g.group_id, g.institution_id) then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  if g.raised_by = app.current_user_id() then
    raise exception 'you raised this grievance, so someone else must handle it' using errcode = '55000';
  end if;
  return g;
end $$;
revoke execute on function grv.load(uuid) from public;

create or replace function grv.assign(p_id uuid, p_version int, p_user uuid, p_note text) returns boolean
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  g grv.grievances := grv.load(p_id);
  v_action uuid;
begin
  if g.version <> p_version then
    return false;
  end if;
  if g.status not in ('open', 'in_progress') then
    raise exception 'only an undecided grievance can be assigned' using errcode = '55000';
  end if;
  if not grv.is_handler(g.institution_id, p_user) or p_user = g.raised_by then
    raise exception 'assign it to staff who can handle grievances at this institution' using errcode = '55000';
  end if;
  update grv.grievances set assigned_to = p_user, updated_by = app.current_user_id() where id = g.id returning * into g;
  v_action := grv.log(g, 'assigned', 'staff', null, null, p_user, p_note, true);
  perform grv.tell_staff(g, array[p_user], 'grievance.assigned', 'assigned to you', g.subject, v_action);
  return true;
end $$;
revoke execute on function grv.assign(uuid, int, uuid, text) from public;
grant execute on function grv.assign(uuid, int, uuid, text) to ucmaqs_app;

-- Staff to tell: never the person who raised it.
create or replace function grv.staff_to_tell(g grv.grievances) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select array(select u from unnest(case when g.assigned_to is not null then array[g.assigned_to]
                                         else (select coalesce(array_agg(h.user_id), '{}') from grv.handlers(g.institution_id) h) end) u
                where u is distinct from g.raised_by)
$$;
revoke execute on function grv.staff_to_tell(grv.grievances) from public;
