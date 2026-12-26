-- PLC-01: offer letters. The placement office attaches the employer's offer letter (PDF or Word,
-- checked by its contents) to an offer, and can replace it while the offer stands; earlier letters
-- stay in the history. The student is told and downloads the current letter from the portal.

create table plc.offer_letters (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  offer_id uuid not null references plc.offers (id),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null check (kind in ('pdf', 'docx')),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  uploaded_by uuid not null references iam.users (id),
  created_at timestamptz not null default now(),
  replaced_at timestamptz
);
create unique index offer_letters_current on plc.offer_letters (offer_id) where replaced_at is null;
create trigger audit after insert or update or delete on plc.offer_letters for each row execute function ops.audit_row();
alter table plc.offer_letters enable row level security;
create policy read on plc.offer_letters for select using (app.can_see(group_id, institution_id));
grant select on plc.offer_letters to ucmaqs_app;

create or replace function plc.attach_offer_letter(p_offer uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  o plc.offers;
  a plc.applications;
  v_id uuid;
  v_again boolean;
begin
  select * into o from plc.offers where id = p_offer for update;
  if o.id is null or not app.can_see(o.group_id, o.institution_id) then
    raise exception 'offer not found' using errcode = 'P0002';
  end if;
  if p_kind not in ('pdf', 'docx') then
    raise exception 'an offer letter must be a PDF or a Word file' using errcode = '22023';
  end if;
  if o.status not in ('offered', 'accepted') then
    raise exception 'this offer is %; its letter can no longer change', o.status using errcode = '55000';
  end if;
  update plc.offer_letters set replaced_at = now() where offer_id = o.id and replaced_at is null;
  v_again := found;
  insert into plc.offer_letters (group_id, institution_id, offer_id, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_by)
  values (o.group_id, o.institution_id, o.id, p_name, p_kind, p_media_type, p_size, p_sha256, p_key, app.current_user_id())
  returning id into v_id;
  select * into a from plc.applications where id = o.application_id;
  perform ntf.send(array[ntf.enrolment_user(a.enrolment_id)], o.group_id, o.institution_id, 'placement.offer',
                   case when v_again then 'Your offer letter was updated' else 'Your offer letter is ready' end,
                   'Download the offer letter for ' || o.role || ' from Placements.', '/portal/placements', v_id);
  return v_id;
end $$;
revoke execute on function plc.attach_offer_letter(uuid, text, text, text, bigint, text, text) from public;
grant execute on function plc.attach_offer_letter(uuid, text, text, text, bigint, text, text) to ucmaqs_app;

-- The current letters of the student's offers.
create or replace function portal.my_offer_letters(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_object_agg(o.id, jsonb_build_object('name', l.original_name, 'uploadedAt', l.created_at))
      from plc.offers o join plc.applications a on a.id = o.application_id join plc.offer_letters l on l.offer_id = o.id and l.replaced_at is null
     where a.enrolment_id = p_enrolment), '{}'::jsonb);
end $$;
revoke execute on function portal.my_offer_letters(uuid) from public;
grant execute on function portal.my_offer_letters(uuid) to ucmaqs_app;

create or replace function portal.my_offer_letter_file(p_enrolment uuid, p_offer uuid)
returns table (storage_key text, media_type text, original_name text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query
    select l.storage_key, l.media_type, l.original_name
      from plc.offers o join plc.applications a on a.id = o.application_id join plc.offer_letters l on l.offer_id = o.id and l.replaced_at is null
     where o.id = p_offer and a.enrolment_id = p_enrolment;
end $$;
revoke execute on function portal.my_offer_letter_file(uuid, uuid) from public;
grant execute on function portal.my_offer_letter_file(uuid, uuid) to ucmaqs_app;
