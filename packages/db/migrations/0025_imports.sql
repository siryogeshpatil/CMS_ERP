-- Excel imports (SRS section 11): every upload is a batch. A batch is checked first (a preview
-- with errors per row and cell) and written only when the uploader confirms it, in one
-- transaction, through the module's own rules. The source file is kept with the batch, and the
-- batch records who imported what, when, the row counts, the errors and the records created.

create schema imp;
grant usage on schema imp to ucmaqs_app;

create type imp.status as enum ('checked', 'imported', 'discarded');

create table imp.batches (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  template text not null check (template ~ '^[A-Z]{2}-v[0-9]{1,3}$'),
  -- What the template was made for, such as {"sheetId": ...} or {"subjectId": ...}.
  context jsonb not null,
  file_name text not null check (length(file_name) between 1 and 200),
  file_key text not null,
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_size int not null check (file_size > 0),
  status imp.status not null default 'checked',
  rows_total int not null default 0,
  rows_valid int not null default 0,
  rows_error int not null default 0,
  -- [{row, column, message}] for the error report; at most 5,000.
  errors jsonb not null default '[]' check (jsonb_typeof(errors) = 'array'),
  -- The checked rows, ready to write when the batch is confirmed.
  payload jsonb not null default '[]',
  created_ids uuid[] not null default '{}',
  imported_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid not null references iam.users (id),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((status = 'imported') = (imported_at is not null)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create index batches_inst on imp.batches (institution_id, created_at desc);
create index batches_user on imp.batches (created_by, created_at desc);

create trigger touch before update on imp.batches for each row execute function app.touch_row();
-- Batches are audited by events (checked, imported, discarded) rather than row copies: a payload can be large.
-- The records an import writes are audited by their own tables.
alter table imp.batches enable row level security;
create policy rw on imp.batches for all
  using (created_by = app.current_user_id() or app.can_see(group_id, institution_id))
  with check (app.can_see(group_id, institution_id));
grant select, insert, update on imp.batches to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('imp.history.view', 'imp', 'See every import made in scope, with its file and error report', false);

with grants (role_code, perms) as (values
  ('super_admin', array['imp.history.view']),
  ('group_admin', array['imp.history.view']),
  ('institution_admin', array['imp.history.view']),
  ('principal', array['imp.history.view']),
  ('exam_controller', array['imp.history.view']),
  ('auditor', array['imp.history.view'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
