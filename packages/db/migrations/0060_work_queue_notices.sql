-- Tells staff when work is waiting for them: a leave request to approve, a mark sheet to review or
-- approve, and fee relief to decide. Requests that go through an approval workflow are already
-- announced by the workflow, so these are only for the direct route. Each goes to the people
-- closest to the work: holders in the department if there are any, otherwise in the institution,
-- otherwise in the group; never to the person who asked.

create or replace function ntf.holders(p_perm text, p_inst uuid, p_dept uuid, p_except uuid) returns uuid[]
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with h as (
    select distinct a.user_id,
           case when a.scope_type = 'department' then 1 when a.scope_type in ('institution', 'campus') then 2 else 3 end as rank
      from iam.user_role_assignments a
      join iam.role_permissions rp on rp.role_id = a.role_id and rp.permission_code = p_perm
      join iam.roles r on r.id = a.role_id and r.deleted_at is null
      join iam.users u on u.id = a.user_id and u.status = 'active'
      join org.institutions i on i.id = p_inst
     where a.revoked_at is null and a.valid_from <= now() and (a.valid_to is null or a.valid_to > now())
       and a.user_id is distinct from p_except
       and ((a.scope_type = 'department' and p_dept is not null and a.scope_id = p_dept)
         or (a.scope_type in ('institution', 'campus') and a.institution_id = p_inst)
         or (a.scope_type = 'group' and a.group_id = i.group_id))
  )
  select coalesce(array_agg(user_id), '{}') from h where rank = (select min(rank) from h)
$$;
revoke execute on function ntf.holders(text, uuid, uuid, uuid) from public;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('leave.requested', 'Leave request to approve', 'Whoever approves leave for the staff member''s department', true),
  ('marks.waiting', 'Mark sheet to review or approve', 'Heads of department who review marks, then whoever approves them', true),
  ('concession.requested', 'Fee relief to decide', 'Whoever approves scholarships, freeships and discounts', true);

-- A new leave request, unless the institution's leave workflow has taken it.
create or replace function hrm.tell_leave_approvers() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  s hrm.staff;
  v_name text;
  v_type text;
begin
  if new.status <> 'pending' or exists (select 1 from hrm.leave_requests where id = new.id and workflow_request_id is not null) then
    return null;
  end if;
  select * into s from hrm.staff where id = new.staff_id;
  select display_name into v_name from iam.users where id = s.user_id;
  select name into v_type from hrm.leave_types where id = new.leave_type_id;
  perform ntf.send(ntf.holders('hrm.leave.approve', new.institution_id, s.department_id, s.user_id), new.group_id, new.institution_id, 'leave.requested',
    'Leave request: ' || v_name,
    v_type || ', ' || to_char(new.from_date, 'DD Mon YYYY')
      || case when new.to_date <> new.from_date then ' to ' || to_char(new.to_date, 'DD Mon YYYY') else '' end
      || ' (' || trim_scale(new.days) || case when new.days = 1 then ' day)' else ' days)' end,
    '/leave-requests', new.id);
  return null;
end $$;
create trigger tell_approvers after insert on hrm.leave_requests for each row execute function hrm.tell_leave_approvers();

-- A mark sheet sent for review (when the institution reviews marks) or for approval.
create or replace function exm.tell_sheet_deciders() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_review boolean;
  v_perm text;
  v_dept uuid;
  v_what text;
begin
  if new.status = old.status or new.status not in ('submitted', 'reviewed') then
    return null;
  end if;
  select coalesce((select review_required from exm.settings where institution_id = new.institution_id), true) into v_review;
  v_perm := case when new.status = 'submitted' and v_review then 'exm.marks.review' else 'exm.marks.approve' end;
  select p.department_id, sub.code || ' ' || sub.name || ' · ' || c.name || ' · ' || b.code
    into v_dept, v_what
    from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
    join exm.scheme_components c on c.id = new.component_id join exm.schemes sc on sc.id = c.scheme_id join acad.subjects sub on sub.id = sc.subject_id
   where b.id = new.batch_id;
  perform ntf.send(ntf.holders(v_perm, new.institution_id, v_dept, app.current_user_id()), new.group_id, new.institution_id, 'marks.waiting',
    case when v_perm = 'exm.marks.review' then 'Marks to review: ' else 'Marks to approve: ' end || v_what,
    'Sent by ' || coalesce((select display_name from iam.users where id = app.current_user_id()), 'a teacher'),
    '/marks/' || new.id, null);
  return null;
end $$;
create trigger tell_deciders after update of status on exm.mark_sheets for each row execute function exm.tell_sheet_deciders();

-- Fee relief proposed directly, unless the institution's fee relief workflow has taken it.
create or replace function fin.tell_concession_approvers() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_inv text;
  v_enr text;
begin
  if new.status <> 'pending' or new.workflow_request_id is not null then
    return null;
  end if;
  select i.number, e.enrolment_no into v_inv, v_enr from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id where i.id = new.invoice_id;
  perform ntf.send(ntf.holders('fin.concession.approve', new.institution_id, null, new.requested_by), new.group_id, new.institution_id, 'concession.requested',
    'Fee relief to decide: ' || new.scheme_name,
    '₹' || to_char(new.amount, 'FM99,99,99,990.00') || ' on ' || v_inv || ' (' || v_enr || ')',
    '/fee-approvals', new.id);
  return null;
end $$;
create trigger tell_approvers after insert on fin.concessions for each row execute function fin.tell_concession_approvers();
