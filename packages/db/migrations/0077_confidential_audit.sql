-- GRV: confidential grievances stay confidential in the audit log.
--
-- The audit log records who made each change. For a confidential grievance that named the student
-- on their own changes (raising it, replying, attaching a file), and the grievance rows carried the
-- student's user id in updated_by. Now those entries record no actor, request or address, and the
-- grievance's audit rows leave out updated_by. Entries written before this migration stay as they
-- are: the log is a hash chain and is never rewritten.

create or replace function ops.write_audit(
  p_action text, p_entity_type text, p_entity_id uuid,
  p_group_id uuid, p_institution_id uuid,
  p_before jsonb, p_after jsonb, p_reason text default null
) returns void
language plpgsql security definer set search_path = ops, app, public as $$
declare
  v_prev text;
  v_at timestamptz;
  v_actor uuid := app.current_user_id();
  v_reason text := coalesce(p_reason, nullif(current_setting('app.reason', true), ''));
  v_request text := nullif(current_setting('app.request_id', true), '');
  v_ip text := nullif(current_setting('app.ip', true), '');
  v_hash text;
  v_grievance uuid;
begin
  -- A student's own changes to a confidential grievance (raising it, replying, attaching a file)
  -- are logged without who made them, so the audit log cannot name who raised it either.
  if p_entity_type like 'grv.%' and v_actor is not null then
    v_grievance := case when p_entity_type = 'grv.grievances' then p_entity_id
                        else nullif(coalesce(p_after, p_before) ->> 'grievance_id', '')::uuid end;
    if v_grievance is not null and exists (select 1 from grv.grievances g where g.id = v_grievance and g.confidential and g.raised_by = v_actor) then
      v_actor := null;
      v_request := null;
      v_ip := null;
    end if;
  end if;
  select last_hash into v_prev from ops.audit_chain_head where id for update;
  v_at := clock_timestamp(); -- taken after the lock so chain order equals time order
  v_hash := ops.audit_hash(v_prev, v_at, v_actor, p_action, p_entity_type, p_entity_id, p_before, p_after, v_reason);
  insert into ops.audit_logs (at, actor_id, group_id, institution_id, action, entity_type, entity_id,
                              before, after, reason, request_id, ip, prev_hash, hash)
  values (v_at, v_actor, p_group_id, p_institution_id, p_action, p_entity_type, p_entity_id,
          p_before, p_after, v_reason, v_request, v_ip, v_prev, v_hash);
  update ops.audit_chain_head set last_hash = v_hash where id;
end $$;

drop trigger audit on grv.grievances;
create trigger audit after insert or update or delete on grv.grievances for each row execute function ops.audit_row('enrolment_id', 'raised_by', 'updated_by');
