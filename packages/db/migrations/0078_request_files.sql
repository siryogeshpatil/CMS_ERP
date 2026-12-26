-- WFL: files with a request (a passport copy for a visa letter, a fee receipt).
--
-- The requester attaches up to five files while the request is moving. Whoever can see the
-- request (its approvers, those who acted, and viewers) downloads them. Files are checked by their
-- contents and stored like other uploads; each one also appears in the request's history. Leave,
-- fee relief and corrections keep their own documents in their own modules.

create table wfl.request_files (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  request_id uuid not null references wfl.requests (id),
  original_name text not null check (length(original_name) between 1 and 200),
  kind text not null check (kind ~ '^[a-z0-9]{2,8}$'),
  media_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  uploaded_by uuid not null references iam.users (id),
  created_at timestamptz not null default now()
);
create index request_files_idx on wfl.request_files (request_id, created_at);
create trigger audit after insert or delete on wfl.request_files for each row execute function ops.audit_row();
alter table wfl.request_files enable row level security;
create policy see on wfl.request_files for select using (exists (select 1 from wfl.requests r where r.id = request_id));
grant select on wfl.request_files to ucmaqs_app;

create or replace function wfl.add_file(p_request uuid, p_name text, p_kind text, p_media_type text, p_size bigint, p_sha256 text, p_key text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  q wfl.requests;
  v_id uuid;
begin
  select * into q from wfl.requests where id = p_request for update;
  if q.id is null or q.requester_id is distinct from app.current_user_id() then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if q.subject is not null then
    raise exception 'add documents for this request where it was raised' using errcode = '55000';
  end if;
  if q.status <> 'in_progress' then
    raise exception 'files can be added while the request is moving' using errcode = '55000';
  end if;
  if (select count(*) from wfl.request_files where request_id = q.id) >= 5 then
    raise exception 'a request can have at most 5 files' using errcode = '55000';
  end if;
  insert into wfl.request_files (group_id, institution_id, request_id, original_name, kind, media_type, size_bytes, sha256, storage_key, uploaded_by)
  values (q.group_id, q.institution_id, q.id, p_name, p_kind, p_media_type, p_size, p_sha256, p_key, app.current_user_id())
  returning id into v_id;
  insert into wfl.events (request_id, actor_id, action, step_seq, comment)
  values (q.id, app.current_user_id(), 'commented', q.current_seq, left('Attached a file: ' || p_name, 2000));
  return v_id;
end $$;
revoke execute on function wfl.add_file(uuid, text, text, text, bigint, text, text) from public;
grant execute on function wfl.add_file(uuid, text, text, text, bigint, text, text) to ucmaqs_app;
