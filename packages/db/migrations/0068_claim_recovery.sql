-- Recovering from the student what the government did not reimburse.
--
-- When the government turns a student's freeship or scholarship down, or sanctions less than was
-- claimed, the institution may charge the shortfall to the student. The accounts office raises a
-- recovery invoice for it from the claim: one fee head the institution chooses, the shortfall as its
-- amount, a due date, and the government's reason in the title the student sees. It is then paid
-- (or cancelled with a reason) like any other invoice. While it is live, the decision on that
-- student cannot change and a turned-down concession cannot be claimed again; cancelling it frees both.

alter table fin.claim_lines add column recovery_invoice_id uuid references fin.invoices (id);
create index claim_lines_recovery_idx on fin.claim_lines (recovery_invoice_id) where recovery_invoice_id is not null;

create or replace function fin.check_claim_line() returns trigger
language plpgsql as $$
declare
  c record;
  k record;
begin
  select status, scheme_id, academic_year_id, group_id, institution_id into c from fin.claims
   where id = case when tg_op = 'DELETE' then old.claim_id else new.claim_id end;
  if tg_op = 'DELETE' then
    if c.status is not null and c.status <> 'draft' then
      raise exception 'lines are removed only from a draft claim' using errcode = '55000';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if c.status <> 'draft' then
      raise exception 'lines are added only to a draft claim' using errcode = '55000';
    end if;
    select x.status, x.scheme_id, x.amount, i.status as invoice_status, coalesce(fs.academic_year_id, i.academic_year_id) as year_id into k
      from fin.concessions x join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
     where x.id = new.concession_id and x.institution_id = c.institution_id;
    if k.status is null then
      raise exception 'concession not found in this institution' using errcode = '22023';
    end if;
    if k.status <> 'approved' or k.invoice_status <> 'issued' then
      raise exception 'only approved concessions on live invoices are claimed' using errcode = '22023';
    end if;
    if k.scheme_id <> c.scheme_id or k.year_id is distinct from c.academic_year_id then
      raise exception 'the concession is for another scheme or academic year' using errcode = '22023';
    end if;
    if exists (select 1 from fin.claim_lines l join fin.invoices i on i.id = l.recovery_invoice_id
                where l.concession_id = new.concession_id and i.status = 'issued') then
      raise exception 'this concession is being recovered from the student; cancel the recovery invoice to claim it again' using errcode = '55000';
    end if;
    new.group_id := c.group_id;
    new.institution_id := c.institution_id;
    new.amount := k.amount;
    new.decision := 'pending';
    new.sanctioned := null;
    new.reason := null;
    new.decided_on := null;
    return new;
  end if;
  if (new.claim_id, new.concession_id, new.amount) is distinct from (old.claim_id, old.concession_id, old.amount) then
    raise exception 'a claim line''s concession and amount cannot change' using errcode = '55000';
  end if;
  if (new.decision, new.sanctioned, new.reason, new.decided_on) is distinct from (old.decision, old.sanctioned, old.reason, old.decided_on) and c.status <> 'submitted' then
    raise exception 'decisions are recorded on a submitted claim' using errcode = '55000';
  end if;
  if (new.decision, new.sanctioned) is distinct from (old.decision, old.sanctioned)
     and exists (select 1 from fin.invoices i where i.id = old.recovery_invoice_id and i.status = 'issued') then
    raise exception 'the shortfall is being recovered from the student; cancel the recovery invoice before changing the decision' using errcode = '55000';
  end if;
  return new;
end $$;

-- Raises the recovery invoice for one decided line. Checks visibility itself; the API checks the
-- caller may manage claims and invoices.
create or replace function fin.recover_claim_line(p_line uuid, p_head uuid, p_due date, p_note text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  l fin.claim_lines;
  c fin.claims;
  x fin.concessions;
  h fin.fee_heads;
  i fin.invoices;
  v_short numeric;
  v_title text;
  v_inv uuid;
begin
  select * into l from fin.claim_lines where id = p_line for update;
  if l.id is null or not app.can_see(l.group_id, l.institution_id) then
    raise exception 'claim line not found' using errcode = 'P0002';
  end if;
  select * into c from fin.claims where id = l.claim_id;
  if c.status = 'draft' or l.decision = 'pending' then
    raise exception 'record the government''s decision on this student first' using errcode = '55000';
  end if;
  v_short := l.amount - coalesce(l.sanctioned, 0);
  if v_short <= 0 then
    raise exception 'the government sanctioned this student in full; there is nothing to recover' using errcode = '55000';
  end if;
  if exists (select 1 from fin.invoices r where r.id = l.recovery_invoice_id and r.status = 'issued') then
    raise exception 'a recovery invoice is already raised for this student' using errcode = '55000';
  end if;
  if l.decision = 'rejected' and exists (select 1 from fin.claim_lines o where o.concession_id = l.concession_id and o.id <> l.id and o.decision <> 'rejected') then
    raise exception 'this concession has been claimed again in a later claim' using errcode = '55000';
  end if;
  select * into x from fin.concessions where id = l.concession_id;
  select * into i from fin.invoices where id = x.invoice_id;
  if x.status <> 'approved' or i.status <> 'issued' then
    raise exception 'the concession or its invoice has been cancelled; there is nothing to recover' using errcode = '55000';
  end if;
  select * into h from fin.fee_heads where id = p_head and institution_id = l.institution_id;
  if h.id is null or not h.active then
    raise exception 'fee head not found in this institution' using errcode = '22023';
  end if;
  if p_due < lib.today(l.institution_id) then
    raise exception 'the due date cannot be in the past' using errcode = '22023';
  end if;
  v_title := 'Recovery: ' || x.scheme_name || ' ' ||
             case when l.decision = 'rejected' then 'turned down by the government (' || l.reason || ')'
                  else 'sanctioned in part by the government' end;
  insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, title, academic_year_id, due_date, created_by, updated_by)
  values (l.group_id, l.institution_id, fin.next_number(l.institution_id, 'invoice'), i.enrolment_id, null, left(v_title, 200),
          c.academic_year_id, p_due, app.current_user_id(), app.current_user_id())
  returning id into v_inv;
  insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount) values (v_inv, h.id, h.name, h.refundable, v_short);
  update fin.claim_lines set recovery_invoice_id = v_inv, updated_by = app.current_user_id() where id = l.id;
  perform ops.log_event('fin.claim.recovery', 'fin.claim_lines', l.id,
    jsonb_build_object('groupId', l.group_id, 'institutionId', l.institution_id, 'invoiceId', v_inv, 'amount', v_short, 'note', p_note));
  perform ntf.send(array[ntf.enrolment_user(i.enrolment_id)], l.group_id, l.institution_id, 'fee.invoice', 'Fees due: ' || left(v_title, 200),
    'Pay ₹' || to_char(v_short, 'FM99,99,99,990.00') || ' by ' || to_char(p_due, 'DD Mon YYYY') || coalesce(nullif(' · ' || p_note, ' · '), ''),
    '/portal/fees', v_inv);
  return v_inv;
end $$;
revoke execute on function fin.recover_claim_line(uuid, uuid, date, text) from public;
grant execute on function fin.recover_claim_line(uuid, uuid, date, text) to ucmaqs_app;
