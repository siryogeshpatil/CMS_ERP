-- ALU-01: giving online without pledging first. Where the college takes payments online, an
-- alumnus gives an amount for a purpose and goes straight to the payment page. The gift is kept
-- as started online and waiting for payment: if they leave the page, they can pay it later from
-- the same list or cancel it, and the office sees that it was started online rather than
-- pledged. Paying it receives it with a receipt, as for a pledge paid online.

alter table alu.contributions add column started_online boolean not null default false;

-- Starts a gift and its online payment together. Refused before anything is kept when the
-- college does not take payments online.
create or replace function portal.alumni_give_online(p_alumni uuid, p_purpose text, p_amount numeric, p_gateway text, p_minutes int) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a alu.alumni;
  v_on boolean;
  v_id uuid;
begin
  perform alu.assert_mine(p_alumni);
  select * into a from alu.alumni where id = p_alumni;
  select online_payments into v_on from fin.settings where institution_id = a.institution_id;
  if not coalesce(v_on, false) then
    raise exception 'your college does not take payments online yet' using errcode = '55000';
  end if;
  insert into alu.contributions (group_id, institution_id, alumni_id, kind, purpose, amount, pledged_by_self, started_online, created_by, updated_by)
  values (a.group_id, a.institution_id, a.id, 'monetary', btrim(p_purpose), p_amount, true, true, app.current_user_id(), app.current_user_id())
  returning id into v_id;
  return portal.alumni_start_online_payment(p_alumni, v_id, p_gateway, p_minutes);
end $$;
revoke execute on function portal.alumni_give_online(uuid, text, numeric, text, int) from public;
grant execute on function portal.alumni_give_online(uuid, text, numeric, text, int) to ucmaqs_app;

-- The alumnus's records show which gifts were started online.
create or replace function portal.my_alumni() returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'version', a.version, 'institutionName', i.name, 'programmeLabel', pr.code || ' ' || v.version_label, 'programmeName', pr.name,
    'enrolmentNo', e.enrolment_no, 'graduationYear', a.graduation_year,
    'name', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
    'email', a.email, 'mobile', a.mobile, 'city', a.city, 'country', a.country, 'occupation', a.occupation, 'organisation', a.organisation,
    'designation', a.designation, 'linkedinUrl', a.linkedin_url, 'achievements', a.achievements,
    'contactConsent', a.contact_consent, 'directoryConsent', a.directory_consent, 'consentUpdatedAt', a.consent_updated_at,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ev.id, 'title', ev.title, 'description', ev.description, 'kind', ev.kind, 'startsAt', ev.starts_at, 'endsAt', ev.ends_at,
        'venue', ev.venue, 'onlineUrl', ev.online_url, 'registerUntil', ev.register_until, 'maxGuests', ev.max_guests, 'status', ev.status,
        'cancelReason', ev.cancel_reason,
        'placesLeft', case when ev.capacity is null then null else greatest(ev.capacity - alu.headcount(ev.id), 0) end,
        'canRegister', ev.status = 'published' and now() < ev.register_until,
        'registration', (select jsonb_build_object('status', r.status, 'guests', r.guests, 'registeredAt', r.registered_at)
                           from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id),
        'chapter', (select c.name from alu.chapters c where c.id = ev.chapter_id)
      ) order by ev.starts_at desc)
        from alu.events ev
       where ev.institution_id = a.institution_id and ev.status <> 'draft'
         and ((ev.status = 'published' and ev.ends_at > now() and alu.open_to(ev, a))
              or exists (select 1 from alu.registrations r where r.event_id = ev.id and r.alumni_id = a.id))), '[]'::jsonb),
    -- Active chapters of the institution, and any the alumnus still belongs to. Members are named
    -- only to fellow members, and only those listed in the directory.
    'chapters', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'city', c.city, 'description', c.description, 'active', c.active,
        'members', (select count(*)::int from alu.chapter_members m where m.chapter_id = c.id),
        'joined', exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id),
        'fellows', case when exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id) then coalesce((
            select jsonb_agg(jsonb_build_object('name', concat_ws(' ', fs.first_name, fs.middle_name, fs.last_name), 'graduationYear', f.graduation_year,
                                                'organisation', f.organisation, 'designation', f.designation) order by fs.first_name, fs.last_name)
              from alu.chapter_members m join alu.alumni f on f.id = m.alumni_id join stu.students fs on fs.id = f.student_id
             where m.chapter_id = c.id and f.id <> a.id and f.directory_consent), '[]'::jsonb) end
      ) order by c.city, c.name)
        from alu.chapters c
       where c.institution_id = a.institution_id
         and (c.active or exists (select 1 from alu.chapter_members m where m.chapter_id = c.id and m.alumni_id = a.id))), '[]'::jsonb),
    'contributions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'kind', c.kind, 'purpose', c.purpose, 'amount', c.amount, 'description', c.description, 'status', c.status,
        'receivedOn', c.received_on, 'receiptNo', c.receipt_no, 'createdAt', c.created_at, 'pledgedBySelf', c.pledged_by_self, 'startedOnline', c.started_online
      ) order by c.created_at desc)
        from alu.contributions c where c.alumni_id = a.id), '[]'::jsonb)
  ) order by a.graduation_year desc), '[]'::jsonb)
    from alu.alumni a
    join stu.enrolments e on e.id = a.enrolment_id
    join stu.students s on s.id = a.student_id
    join org.institutions i on i.id = a.institution_id
    join acad.programme_versions v on v.id = e.programme_version_id
    join acad.programmes pr on pr.id = v.programme_id
   where a.id in (select alu.my_ids())
$$;
