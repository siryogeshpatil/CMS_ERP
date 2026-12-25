-- ADM: applicants' documents and the admission fee.
--
-- A cycle's rules may list documents (a Class 12 marksheet, a caste certificate asked only of
-- some categories). The applicant uploads them with the private tracking link they were given (no
-- account), or the office uploads them; the office accepts or turns down each with a reason, and a
-- turned-down document can be uploaded again. An application is verified only once every
-- document asked of it is accepted. Files are checked by their content and kept with a SHA-256.
--
-- A cycle may also charge an admission fee under one of the institution's fee heads: when an
-- accepted application becomes an enrolment, an invoice is raised for the new student, paid like
-- any other fee.

alter table adm.cycles
  add column fee_head_id uuid references fin.fee_heads (id),
  add column admission_fee numeric(12, 2) not null default 0 check (admission_fee >= 0),
  add column fee_due_days int not null default 15 check (fee_due_days between 0 and 180),
  add constraint cycles_fee_head check (admission_fee = 0 or fee_head_id is not null);

alter table adm.applications add column fee_invoice_id uuid references fin.invoices (id);

create or replace function adm.check_cycle_fee() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if new.fee_head_id is not null and not exists (
    select 1 from fin.fee_heads h where h.id = new.fee_head_id and h.institution_id = new.institution_id and h.active
  ) then
    raise exception 'choose an active fee head of this institution' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_fee before insert or update on adm.cycles for each row execute function adm.check_cycle_fee();

create type adm.document_status as enum ('uploaded', 'accepted', 'rejected', 'replaced');

create table adm.application_documents (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  application_id uuid not null references adm.applications (id),
  code text not null check (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null,
  media_type text not null,
  size_bytes int not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null,
  uploaded_via text not null check (uploaded_via in ('applicant', 'office')),
  status adm.document_status not null default 'uploaded',
  note text check (note is null or length(note) between 3 and 500),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check (status <> 'rejected' or note is not null),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
-- One live file per document; a new upload replaces the one before.
create unique index application_documents_live on adm.application_documents (application_id, code) where status <> 'replaced';

-- The documents an application is asked for: the cycle's list, filtered by the applicant's category.
create or replace function adm.documents_for(p_application uuid)
returns table (code text, label text, required boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select d ->> 'code', d ->> 'label', coalesce((d ->> 'required')::boolean, true)
    from adm.applications a join adm.cycles c on c.id = a.cycle_id
    left join stu.reservation_categories rc on rc.id = a.category_id
    cross join lateral jsonb_array_elements(coalesce(c.rules -> 'documents', '[]'::jsonb)) d
   where a.id = p_application
     and (jsonb_array_length(coalesce(d -> 'categories', '[]'::jsonb)) = 0 or (d -> 'categories') ? rc.code::text)
$$;
revoke execute on function adm.documents_for(uuid) from public;
grant execute on function adm.documents_for(uuid) to ucmaqs_app;

create or replace function adm.check_document() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a adm.applications;
begin
  select * into a from adm.applications where id = new.application_id;
  if tg_op = 'INSERT' then
    if a.status not in ('submitted', 'verified', 'eligible', 'waitlisted', 'offered') then
      raise exception 'documents can no longer change: the application is %', a.status using errcode = '55000';
    end if;
    if not exists (select 1 from adm.documents_for(a.id) d where d.code = new.code) then
      raise exception 'this application is not asked for that document' using errcode = '22023';
    end if;
    if exists (select 1 from adm.application_documents x where x.application_id = a.id and x.code = new.code and x.status = 'accepted') then
      raise exception 'this document is already accepted' using errcode = '55000';
    end if;
    update adm.application_documents set status = 'replaced', updated_by = new.created_by
     where application_id = a.id and code = new.code and status in ('uploaded', 'rejected');
    new.group_id := a.group_id;
    new.institution_id := a.institution_id;
    new.status := 'uploaded';
    new.note := null; new.decided_by := null; new.decided_at := null;
    return new;
  end if;
  if (new.application_id, new.code, new.storage_key, new.sha256) is distinct from (old.application_id, old.code, old.storage_key, old.sha256) then
    raise exception 'a document cannot change; upload a new one' using errcode = '55000';
  end if;
  if new.status = old.status then
    return new;
  end if;
  if new.status = 'replaced' and old.status in ('uploaded', 'rejected') then
    return new;
  end if;
  if old.status <> 'uploaded' or new.status not in ('accepted', 'rejected') then
    raise exception 'a document cannot go from % to %', old.status, new.status using errcode = '55000';
  end if;
  if new.status = 'rejected' and new.note is null then
    raise exception 'give the reason for turning it down' using errcode = '22023';
  end if;
  new.decided_by := app.current_user_id();
  new.decided_at := now();
  return new;
end $$;
create trigger check_row before insert or update on adm.application_documents for each row execute function adm.check_document();
create trigger touch before update on adm.application_documents for each row execute function app.touch_row();
create trigger audit after insert or update or delete on adm.application_documents for each row execute function ops.audit_row('storage_key');
alter table adm.application_documents enable row level security;
create policy rw on adm.application_documents for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (application_id, code, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_via, created_by, updated_by, group_id, institution_id),
      update (status, note, updated_by) on adm.application_documents to ucmaqs_app;

-- Verification needs every document asked of the application accepted.
create or replace function adm.require_documents() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_missing text;
begin
  if new.status = 'verified' and old.status = 'submitted' then
    select string_agg(d.label, ', ' order by d.label) into v_missing
      from adm.documents_for(new.id) d
     where d.required and not exists (select 1 from adm.application_documents x where x.application_id = new.id and x.code = d.code and x.status = 'accepted');
    if v_missing is not null then
      raise exception 'accept these documents before verifying: %', v_missing using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
create trigger require_documents before update of status on adm.applications for each row execute function adm.require_documents();

-- The admission fee, raised when the application becomes an enrolment.
create or replace function adm.raise_admission_fee() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  c adm.cycles;
  h fin.fee_heads;
  e stu.enrolments;
  v_year int;
  v_n int;
  v_code text;
  v_inv uuid;
  v_due date;
  v_title text;
begin
  if new.enrolment_id is null or old.enrolment_id is not null or new.fee_invoice_id is not null then
    return new;
  end if;
  select * into c from adm.cycles where id = new.cycle_id;
  if c.admission_fee = 0 then
    return new;
  end if;
  select * into h from fin.fee_heads where id = c.fee_head_id;
  select * into e from stu.enrolments where id = new.enrolment_id;
  v_title := 'Admission fee: ' || c.name;
  select upper(code::text), extract(year from now() at time zone timezone)::int into v_code, v_year from org.institutions where id = c.institution_id;
  insert into fin.counters (institution_id, kind, year, last) values (c.institution_id, 'invoice', v_year, 1)
  on conflict (institution_id, kind, year) do update set last = fin.counters.last + 1
  returning last into v_n;
  v_due := lib.today(c.institution_id) + c.fee_due_days;
  insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, title, academic_year_id, due_date, created_by, updated_by)
  values (c.group_id, c.institution_id, v_code || '/INV/' || v_year || '/' || lpad(v_n::text, 5, '0'), e.id, null, v_title,
          (select y.id from acad.academic_years y where y.institution_id = c.institution_id and y.status = 'active'
             and lib.today(c.institution_id) between y.start_date and y.end_date order by y.start_date desc limit 1), v_due, app.current_user_id(), app.current_user_id())
  returning id into v_inv;
  insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount) values (v_inv, h.id, h.name, h.refundable, c.admission_fee);
  perform ntf.send(array[ntf.enrolment_user(e.id)], c.group_id, c.institution_id, 'fee.invoice', 'Fees due: ' || v_title,
    'Pay ₹' || to_char(c.admission_fee, 'FM99,99,99,990.00') || ' by ' || to_char(v_due, 'DD Mon YYYY'), '/portal/fees', v_inv);
  new.fee_invoice_id := v_inv;
  return new;
end $$;
create trigger raise_fee before update of enrolment_id on adm.applications for each row execute function adm.raise_admission_fee();

-- ---------------------------------------------------------------------------
-- The applicant, with the application number and tracking token (no account)

create or replace function adm.public_application(p_no text, p_token_hash text) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id from adm.applications a where a.application_no = p_no and a.tracking_token_hash = p_token_hash
$$;
revoke execute on function adm.public_application(text, text) from public;

create or replace function adm.documents_json(p_application uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', d.code, 'label', d.label, 'required', d.required,
           'file', (select jsonb_build_object('id', x.id, 'name', x.original_name, 'sizeBytes', x.size_bytes, 'status', x.status, 'note', x.note,
                                              'uploadedAt', x.created_at, 'uploadedVia', x.uploaded_via)
                      from adm.application_documents x where x.application_id = p_application and x.code = d.code and x.status <> 'replaced'))
         order by d.required desc, d.label), '[]'::jsonb)
    from adm.documents_for(p_application) d
$$;
revoke execute on function adm.documents_json(uuid) from public;
grant execute on function adm.documents_json(uuid) to ucmaqs_app;

create or replace function adm.public_documents(p_no text, p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_id uuid := adm.public_application(p_no, p_token_hash);
  a adm.applications;
begin
  if v_id is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  select * into a from adm.applications where id = v_id;
  return jsonb_build_object(
    'canUpload', a.status in ('submitted', 'verified', 'eligible', 'waitlisted', 'offered'),
    'documents', adm.documents_json(v_id),
    'fee', (select jsonb_build_object('number', i.number, 'title', i.title, 'amount', i.total, 'dueDate', i.due_date,
                                      'balance', case when i.status = 'cancelled' then 0 else i.total + i.late_fee - i.concession - i.paid + i.refunded end)
              from fin.invoices i where i.id = a.fee_invoice_id),
    'admissionFee', (select nullif(c.admission_fee, 0) from adm.cycles c where c.id = a.cycle_id));
end $$;
revoke execute on function adm.public_documents(text, text) from public;

create or replace function adm.public_add_document(p_no text, p_token_hash text, p_code text, p_name text, p_kind text, p_media text,
                                                   p_size int, p_sha text, p_key text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_app uuid := adm.public_application(p_no, p_token_hash);
  v_id uuid;
begin
  if v_app is null then
    raise exception 'application not found' using errcode = 'P0002';
  end if;
  insert into adm.application_documents (group_id, institution_id, application_id, code, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_via)
  values ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', v_app, p_code, p_name, p_kind, p_media, p_size, p_sha, p_key, 'applicant')
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function adm.public_add_document(text, text, text, text, text, text, int, text, text) from public;

-- The applicant downloads their own file again.
create or replace function adm.public_document_file(p_no text, p_token_hash text, p_id uuid)
returns table (storage_key text, media_type text, original_name text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select x.storage_key, x.media_type, x.original_name from adm.application_documents x
   where x.id = p_id and x.application_id = adm.public_application(p_no, p_token_hash) and x.status <> 'replaced'
$$;
revoke execute on function adm.public_document_file(text, text, uuid) from public;

grant execute on function adm.public_documents(text, text), adm.public_add_document(text, text, text, text, text, text, int, text, text),
      adm.public_document_file(text, text, uuid) to ucmaqs_app;
