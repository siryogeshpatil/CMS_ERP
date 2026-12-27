-- GRV with ADM: applicants raise grievances too (about the admission process: a wrong merit rank,
-- a document turned down, a fee). With the application number and tracking link (they have no
-- account), an applicant raises one in the institution's categories, follows the updates on the
-- tracking page, replies, withdraws, accepts or reopens a decision. Same deadlines, escalation and
-- confidentiality as everyone else. There is no account to notify, so updates show on the page.

alter table grv.grievances alter column raised_by drop not null;
alter table grv.grievances add column application_id uuid references adm.applications (id);
alter table grv.grievances drop constraint grievances_one_raiser;
alter table grv.grievances add constraint grievances_one_raiser check (num_nonnulls(enrolment_id, staff_id, application_id) = 1);
alter table grv.grievances add constraint grievances_raised_by check ((raised_by is null) = (application_id is not null));
create index grievances_application_idx on grv.grievances (application_id) where application_id is not null;
drop trigger audit on grv.grievances;
create trigger audit after insert or update or delete on grv.grievances for each row
  execute function ops.audit_row('enrolment_id', 'staff_id', 'application_id', 'raised_by', 'updated_by');
grant select (application_id) on grv.grievances to ucmaqs_app;

-- Applicants have no account: their updates are on the tracking page.
create or replace function grv.tell_student(g grv.grievances, p_title text, p_body text, p_source uuid) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if g.raised_by is null then
    return;
  end if;
  perform ntf.send(array[g.raised_by], g.group_id, g.institution_id, 'grievance.update', g.ref || ': ' || p_title, coalesce(p_body, ''),
                   case when g.staff_id is null then '/portal/grievances/' else '/my-hr/grievances/' end || g.id, p_source);
end $$;
revoke execute on function grv.tell_student(grv.grievances, text, text, uuid) from public;

create or replace function grv.raiser(p_id uuid, p_reveal boolean default false) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when g.staff_id is not null then
           (select jsonb_build_object('kind', 'staff', 'studentName', u.display_name, 'enrolmentNo', null, 'batchCode', null,
                                      'employeeCode', st.employee_code, 'designation', st.designation)
              from hrm.staff st join iam.users u on u.id = st.user_id where st.id = g.staff_id)
         when g.application_id is not null then
           (select jsonb_build_object('kind', 'applicant', 'studentName', concat_ws(' ', a.first_name, a.middle_name, a.last_name),
                                      'enrolmentNo', null, 'batchCode', null, 'applicationNo', a.application_no, 'applicationId', a.id)
              from adm.applications a where a.id = g.application_id)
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

-- Staff hear "the applicant replied" and so on.
create or replace function grv.raiser_label(g grv.grievances) returns text
language sql immutable as $$
  select case when g.staff_id is not null then 'the staff member' when g.application_id is not null then 'the applicant' else 'the student' end
$$;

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
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.reply', substr(grv.raiser_label(g), 5) || ' replied', left(p_body, 200), v_action);
end $$;
revoke execute on function grv.raiser_reply(grv.grievances, text) from public;

create or replace function grv.raiser_respond(g grv.grievances, p_action text, p_body text, p_satisfaction int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c grv.categories;
  v_from grv.status := g.status;
  v_action uuid;
  v_who text := grv.raiser_label(g);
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
-- The applicant, with the application number and tracking token

create or replace function grv.applicant_app(p_no text, p_token_hash text) returns adm.applications
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications;
begin
  select * into a from adm.applications where id = adm.public_application(p_no, p_token_hash);
  if a.id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  return a;
end $$;
revoke execute on function grv.applicant_app(text, text) from public;

create or replace function grv.applicant_grievances(p_no text, p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications := grv.applicant_app(p_no, p_token_hash);
begin
  return jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'slaHours', c.sla_hours,
                                                                'allowConfidential', c.allow_confidential) order by c.name)
                              from grv.categories c where c.institution_id = a.institution_id and c.active), '[]'::jsonb),
    'grievances', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'ref', g.ref, 'subject', g.subject, 'categoryName', c.name,
                                                                'status', g.status, 'confidential', g.confidential, 'createdAt', g.created_at,
                                                                'updatedAt', g.updated_at) order by g.created_at desc)
                              from grv.grievances g join grv.categories c on c.id = g.category_id where g.application_id = a.id), '[]'::jsonb));
end $$;

create or replace function grv.applicant_raise(p_no text, p_token_hash text, p_category uuid, p_subject text, p_description text, p_confidential boolean)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications := grv.applicant_app(p_no, p_token_hash);
  c grv.categories;
  g grv.grievances;
  v_year int;
  v_n int;
  v_action uuid;
begin
  select * into c from grv.categories where id = p_category and institution_id = a.institution_id and active;
  if c.id is null then
    raise exception 'category not found' using errcode = '22023';
  end if;
  if p_confidential and not c.allow_confidential then
    raise exception 'this category does not take confidential grievances' using errcode = '22023';
  end if;
  if (select count(*) from grv.grievances where application_id = a.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'you have raised several grievances today; please wait before raising another' using errcode = '55000';
  end if;
  v_year := extract(year from now() at time zone coalesce((select timezone from org.institutions where id = a.institution_id), 'Asia/Kolkata'));
  insert into grv.counters (institution_id, year, last) values (a.institution_id, v_year, 1)
  on conflict (institution_id, year) do update set last = grv.counters.last + 1
  returning last into v_n;
  insert into grv.grievances (group_id, institution_id, ref, category_id, application_id, raised_by, subject, description, confidential,
                              assigned_to, due_at)
  values (a.group_id, a.institution_id, 'GRV-' || v_year || '-' || lpad(v_n::text, 5, '0'), c.id, a.id, null,
          btrim(p_subject), btrim(p_description), coalesce(p_confidential, false),
          case when c.handler_user_id is not null and grv.is_handler(c.institution_id, c.handler_user_id) then c.handler_user_id end,
          now() + make_interval(hours => c.sla_hours))
  returning * into g;
  v_action := grv.log(g, 'submitted', 'student', null, 'open', g.assigned_to, null, false);
  perform grv.tell_staff(g, grv.staff_to_tell(g), 'grievance.new', 'new grievance from an applicant (' || c.name || ')', g.subject, v_action);
  return g.id;
end $$;

create or replace function grv.applicant_grievance_for(p_no text, p_token_hash text, p_id uuid) returns grv.grievances
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications := grv.applicant_app(p_no, p_token_hash);
  g grv.grievances;
begin
  select * into g from grv.grievances where id = p_id and application_id = a.id for update;
  if g.id is null then
    raise exception 'grievance not found' using errcode = 'P0002';
  end if;
  return g;
end $$;
revoke execute on function grv.applicant_grievance_for(text, text, uuid) from public;

create or replace function grv.applicant_grievance(p_no text, p_token_hash text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  return grv.raiser_view(grv.applicant_grievance_for(p_no, p_token_hash, p_id));
end $$;

create or replace function grv.applicant_grievance_reply(p_no text, p_token_hash text, p_id uuid, p_body text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform grv.raiser_reply(grv.applicant_grievance_for(p_no, p_token_hash, p_id), p_body);
end $$;

create or replace function grv.applicant_grievance_respond(p_no text, p_token_hash text, p_id uuid, p_action text, p_body text, p_satisfaction int) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform grv.raiser_respond(grv.applicant_grievance_for(p_no, p_token_hash, p_id), p_action, p_body, p_satisfaction);
end $$;

revoke execute on function grv.applicant_grievances(text, text), grv.applicant_raise(text, text, uuid, text, text, boolean),
  grv.applicant_grievance(text, text, uuid), grv.applicant_grievance_reply(text, text, uuid, text),
  grv.applicant_grievance_respond(text, text, uuid, text, text, int) from public;
grant execute on function grv.applicant_grievances(text, text), grv.applicant_raise(text, text, uuid, text, text, boolean),
  grv.applicant_grievance(text, text, uuid), grv.applicant_grievance_reply(text, text, uuid, text),
  grv.applicant_grievance_respond(text, text, uuid, text, text, int) to ucmaqs_app;
