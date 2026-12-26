-- STU: reminders before a document expires. A document type that expires can say how many days
-- before its valid-until date the student is reminded (for example 30 days for an income
-- certificate). The student gets one reminder in that window, and one more once the document
-- has expired, in the app and by email or SMS where they get those. Each is sent once per
-- document: a new upload starts afresh. The server sends the due ones every hour, and the
-- office can send them at once.

alter table stu.document_types add column remind_days int check (remind_days between 1 and 180);
grant insert (remind_days), update (remind_days) on stu.document_types to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('document.expiring', 'Document expiring', 'The student whose document it is', true);

create table stu.document_reminders (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  document_id uuid not null references stu.student_documents (id) on delete cascade,
  stage text not null check (stage in ('soon', 'expired')),
  -- Whether the student had an active portal login to be told on.
  sent boolean not null,
  created_at timestamptz not null default now(),
  unique (document_id, stage)
);
create trigger audit after insert or update or delete on stu.document_reminders for each row execute function ops.audit_row();
alter table stu.document_reminders enable row level security;
create policy rw on stu.document_reminders for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select on stu.document_reminders to ucmaqs_app;

-- Sends the reminders that are due, for one institution or (null) every institution; returns how
-- many students were told. A document expired before its reminder went gets only the expired one.
create or replace function stu.send_expiry_reminders(p_inst uuid) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  x record;
  v_user uuid;
  v_id uuid;
  v_total int := 0;
begin
  for x in
    select d.id, d.group_id, d.institution_id, d.student_id, d.valid_until, t.label, t.student_upload,
           case when d.valid_until < stu.today_at(d.institution_id) then 'expired' else 'soon' end as stage
      from stu.student_documents d join stu.document_types t on t.id = d.type_id
     where d.status = 'accepted' and d.valid_until is not null and t.expires and t.active and t.remind_days is not null
       and (p_inst is null or d.institution_id = p_inst)
       and stu.today_at(d.institution_id) >= d.valid_until - t.remind_days
       and exists (select 1 from stu.enrolments e where e.student_id = d.student_id and e.institution_id = d.institution_id and e.status in ('admitted', 'active'))
       and not exists (select 1 from stu.document_reminders r where r.document_id = d.id
                        and (r.stage = 'expired' or d.valid_until >= stu.today_at(d.institution_id)))
       for update of d skip locked
  loop
    select s.user_id into v_user
      from stu.students s join iam.users u on u.id = s.user_id and u.status = 'active'
     where s.id = x.student_id;
    insert into stu.document_reminders (group_id, institution_id, document_id, stage, sent)
    values (x.group_id, x.institution_id, x.id, x.stage, v_user is not null)
    returning id into v_id;
    if v_user is not null then
      perform ntf.send(array[v_user], x.group_id, x.institution_id, 'document.expiring',
        case when x.stage = 'expired' then 'Expired: ' || x.label else 'Expires soon: ' || x.label end,
        case when x.stage = 'expired' then 'It expired on ' else 'It is valid until ' end || to_char(x.valid_until, 'DD Mon YYYY') || '. '
          || case when x.student_upload then 'Upload a current one in Documents on the portal.' else 'Bring a current one to the office.' end,
        '/portal/documents', v_id);
      v_total := v_total + 1;
    end if;
  end loop;
  return v_total;
end $$;
revoke execute on function stu.send_expiry_reminders(uuid) from public;
grant execute on function stu.send_expiry_reminders(uuid) to ucmaqs_app;

-- A student's documents at one institution: every active type, with its live file and when it runs out. A document
-- expires soon from the day its reminder is due (30 days before when the type sends none).
create or replace function stu.documents_json(p_student uuid, p_inst uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', t.id, 'typeCode', t.code, 'label', t.label, 'required', t.required, 'studentUpload', t.student_upload, 'expires', t.expires, 'remindDays', t.remind_days,
           'file', case when d.id is not null then jsonb_build_object(
             'id', d.id, 'version', d.version, 'name', d.original_name, 'sizeBytes', d.size_bytes, 'status', d.status, 'note', d.note,
             'uploadedAt', d.created_at, 'uploadedVia', d.uploaded_via, 'decidedAt', d.decided_at, 'validUntil', d.valid_until,
             'expired', d.status = 'accepted' and d.valid_until < stu.today_at(p_inst),
             'expiresSoon', d.status = 'accepted' and d.valid_until between stu.today_at(p_inst) and stu.today_at(p_inst) + coalesce(t.remind_days, 30)) end)
         order by t.required desc, t.label), '[]')
    from stu.document_types t
    left join stu.student_documents d on d.type_id = t.id and d.student_id = p_student and d.status <> 'replaced'
   where t.institution_id = p_inst and (t.active or d.id is not null)
$$;
