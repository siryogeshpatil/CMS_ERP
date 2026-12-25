-- Students correct their own contact details (DPDP right to correction).
--
-- On the portal a student sees the phone numbers and email addresses the college holds for them
-- and their guardians, and proposes new ones. The proposal is a privacy request of kind
-- "correction" (so it has the response deadline, the handler's queue and the notifications of
-- every privacy request), with the exact changes attached. When the privacy handler completes it,
-- the changes are written to the record in the same transaction, and only if the record still
-- holds what the student saw; turning it down leaves the record as it is.

create table prv.contact_corrections (
  request_id uuid primary key references prv.requests (id) on delete cascade,
  group_id uuid not null,
  institution_id uuid not null,
  -- [{ "field": "mobile" | "email", "guardianId": uuid | null, "label": text, "from": text | null, "to": text | null }]
  changes jsonb not null check (jsonb_typeof(changes) = 'array' and jsonb_array_length(changes) between 1 and 20),
  applied_at timestamptz,
  created_at timestamptz not null default now()
);
alter table prv.contact_corrections enable row level security;
create policy rw on prv.contact_corrections for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, update (applied_at) on prv.contact_corrections to ucmaqs_app;
create trigger audit after insert or update or delete on prv.contact_corrections for each row execute function ops.audit_row();

-- The contact details held for the student and their guardians, and an open correction if any.
create or replace function portal.my_contact(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  s stu.students;
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into s from stu.students where id = e.student_id;
  return jsonb_build_object(
    'mobile', s.mobile,
    'email', s.email,
    'guardians', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'relation', g.relation, 'name', g.name, 'mobile', g.mobile, 'email', g.email,
                                                              'isPrimary', g.is_primary) order by g.is_primary desc, g.relation, g.name)
                             from stu.guardians g where g.student_id = s.id), '[]'),
    'pending', (select jsonb_build_object('requestId', r.id, 'createdAt', r.created_at, 'dueAt', r.due_at, 'changes', c.changes)
                  from prv.requests r join prv.contact_corrections c on c.request_id = r.id
                 where r.student_id = s.id and r.status = 'open' order by r.created_at desc limit 1),
    'privacyReady', exists (select 1 from prv.settings p where p.institution_id = e.institution_id)
  );
end $$;
revoke execute on function portal.my_contact(uuid) from public;
grant execute on function portal.my_contact(uuid) to ucmaqs_app;

-- A blank value asks for the detail to be removed. Guardians are matched by id and must be the
-- student's own; only what differs from the record is kept.
create or replace function portal.correct_contact(p_enrolment uuid, p_mobile text, p_email text, p_guardians jsonb, p_note text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  s stu.students;
  g stu.guardians;
  x jsonb;
  v_changes jsonb := '[]';
  v_to text;
  v_label text;
  v_details text;
  v_id uuid;
  mobile_re constant text := '^\+?[0-9]{10,15}$';
  email_re constant text := '^[^@\s]+@[^@\s]+\.[^@\s]+$';
begin
  perform portal.assert_mine(p_enrolment);
  select * into e from stu.enrolments where id = p_enrolment;
  select * into s from stu.students where id = e.student_id;
  if p_mobile is not null then
    v_to := nullif(regexp_replace(btrim(p_mobile), '[\s-]', '', 'g'), '');
    if v_to is not null and v_to !~ mobile_re then
      raise exception 'your mobile number should be 10 to 15 digits' using errcode = '22023';
    end if;
    if v_to is distinct from s.mobile then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'mobile', 'guardianId', null, 'label', 'Your mobile', 'from', s.mobile, 'to', v_to));
    end if;
  end if;
  if p_email is not null then
    v_to := nullif(lower(btrim(p_email)), '');
    if v_to is not null and v_to !~ email_re then
      raise exception 'your email address does not look right' using errcode = '22023';
    end if;
    if v_to is distinct from s.email::text then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'email', 'guardianId', null, 'label', 'Your email', 'from', s.email, 'to', v_to));
    end if;
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_guardians, '[]')) loop
    select * into g from stu.guardians where id = (x ->> 'id')::uuid and student_id = s.id;
    if g.id is null then
      raise exception 'guardian not found' using errcode = 'P0002';
    end if;
    if x ? 'mobile' then
      v_to := nullif(regexp_replace(btrim(coalesce(x ->> 'mobile', '')), '[\s-]', '', 'g'), '');
      if v_to is not null and v_to !~ mobile_re then
        raise exception '%''s mobile number should be 10 to 15 digits', g.name using errcode = '22023';
      end if;
      if v_to is distinct from g.mobile then
        v_label := initcap(g.relation) || ' (' || g.name || ') mobile';
        v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'mobile', 'guardianId', g.id, 'label', v_label, 'from', g.mobile, 'to', v_to));
      end if;
    end if;
    if x ? 'email' then
      v_to := nullif(lower(btrim(coalesce(x ->> 'email', ''))), '');
      if v_to is not null and v_to !~ email_re then
        raise exception '%''s email address does not look right', g.name using errcode = '22023';
      end if;
      if v_to is distinct from g.email::text then
        v_label := initcap(g.relation) || ' (' || g.name || ') email';
        v_changes := v_changes || jsonb_build_array(jsonb_build_object('field', 'email', 'guardianId', g.id, 'label', v_label, 'from', g.email, 'to', v_to));
      end if;
    end if;
  end loop;
  if jsonb_array_length(v_changes) = 0 then
    raise exception 'nothing differs from what the college holds' using errcode = '22023';
  end if;
  select string_agg(c ->> 'label' || ': ' || coalesce(c ->> 'from', '(none)') || ' → ' || coalesce(c ->> 'to', '(remove)'), E'\n')
    into v_details from jsonb_array_elements(v_changes) c;
  if nullif(btrim(coalesce(p_note, '')), '') is not null then
    v_details := v_details || E'\n' || left(btrim(p_note), 500);
  end if;
  v_id := portal.privacy_request(p_enrolment, 'correction', 'Correct my contact details:' || E'\n' || v_details);
  insert into prv.contact_corrections (request_id, group_id, institution_id, changes) values (v_id, e.group_id, e.institution_id, v_changes);
  return v_id;
end $$;
revoke execute on function portal.correct_contact(uuid, text, text, jsonb, text) from public;
grant execute on function portal.correct_contact(uuid, text, text, jsonb, text) to ucmaqs_app;
