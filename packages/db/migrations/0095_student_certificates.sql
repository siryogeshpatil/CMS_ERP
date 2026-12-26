-- STU: certificates the college issues to a student without the student asking (a leaving or
-- transfer certificate, a character or conduct certificate). Each college writes its own
-- templates: a title, a body with placeholders such as {{name}}, {{enrolment_no}} or
-- {{date_of_birth}}, and who signs it. Issuing one fills the placeholders from the student's own
-- record, gives it the college's next certificate number for the year and freezes its text, so
-- later edits to the template or the record do not change it. A certificate is never changed or
-- deleted; one issued in error is cancelled with a reason and stays on record. The student is
-- told and downloads it from the portal.

create table stu.certificate_templates (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  code text not null check (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  title text not null check (length(title) between 3 and 120),
  body text not null check (length(body) between 10 and 5000),
  signatory text not null check (length(signatory) between 2 and 120),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, code),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger touch before update on stu.certificate_templates for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.certificate_templates for each row execute function ops.audit_row();
alter table stu.certificate_templates enable row level security;
create policy rw on stu.certificate_templates for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, code, title, body, signatory, active, created_by, updated_by),
  update (title, body, signatory, active, updated_by) on stu.certificate_templates to ucmaqs_app;

create table stu.certificate_counters (
  institution_id uuid not null references org.institutions (id),
  year int not null,
  next_value int not null default 1,
  primary key (institution_id, year)
);

create table stu.certificates (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  enrolment_id uuid not null references stu.enrolments (id),
  template_id uuid not null references stu.certificate_templates (id),
  -- What the office wrote for {{remarks}} (conduct, reason for leaving); kept with the certificate.
  remarks text check (remarks is null or length(remarks) between 1 and 500),
  number text not null unique,
  title text not null,
  body text not null,
  signatory text not null,
  institution_name text not null,
  issued_on date not null,
  issued_by uuid references iam.users (id),
  cancelled_at timestamptz,
  cancelled_by uuid references iam.users (id),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 3 and 500),
  created_at timestamptz not null default now(),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  check ((cancelled_at is null) = (cancel_reason is null))
);
create index certificates_enrolment_idx on stu.certificates (enrolment_id);
create trigger audit after insert or update or delete on stu.certificates for each row execute function ops.audit_row();
alter table stu.certificates enable row level security;
create policy rw on stu.certificates for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert (group_id, institution_id, enrolment_id, template_id, remarks), update (cancel_reason) on stu.certificates to ucmaqs_app;

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('certificate.issued', 'Certificate issued', 'The student it was issued to', false);

-- Fills a certificate template for an enrolment. Unknown placeholders are left as they are; the
-- API refuses them when a template is saved.
create or replace function stu.fill_certificate(p_template text, p_enrolment uuid, p_number text, p_on date, p_remarks text) returns text
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v jsonb;
  k text;
  out text := p_template;
begin
  select jsonb_build_object(
           'name', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
           'institution', i.name,
           'date', to_char(p_on, 'FMDD FMMonth YYYY'),
           'number', p_number,
           'enrolment_no', e.enrolment_no::text,
           'prn', e.prn,
           'programme', p.name,
           'batch', b.code::text,
           'department', d.name,
           'date_of_birth', to_char(s.date_of_birth, 'FMDD FMMonth YYYY'),
           'admitted_on', to_char(e.admitted_on, 'FMDD FMMonth YYYY'),
           'status', replace(e.status::text, '_', ' '),
           'remarks', p_remarks)
    into v
    from stu.enrolments e join stu.students s on s.id = e.student_id join org.institutions i on i.id = e.institution_id
    join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
    join acad.batches b on b.id = e.batch_id left join org.departments d on d.id = p.department_id
   where e.id = p_enrolment;
  for k in select jsonb_object_keys(v) loop
    out := replace(out, '{{' || k || '}}', coalesce(v ->> k, ''));
  end loop;
  return out;
end $$;
revoke execute on function stu.fill_certificate(text, uuid, text, date, text) from public;

-- Issuing fills in the number and the frozen text; afterwards only a cancellation can be recorded.
create or replace function stu.check_certificate() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t stu.certificate_templates;
  e stu.enrolments;
  i org.institutions;
  v_n int;
begin
  if tg_op = 'INSERT' then
    select * into t from stu.certificate_templates where id = new.template_id;
    select * into e from stu.enrolments where id = new.enrolment_id;
    if t.institution_id is distinct from e.institution_id then
      raise exception 'this template belongs to another institution' using errcode = '22023';
    end if;
    if not t.active then
      raise exception 'this certificate template is no longer in use' using errcode = '22023';
    end if;
    select * into i from org.institutions where id = e.institution_id;
    new.group_id := e.group_id;
    new.institution_id := e.institution_id;
    new.issued_on := (now() at time zone i.timezone)::date;
    new.issued_by := app.current_user_id();
    insert into stu.certificate_counters (institution_id, year) values (i.id, extract(year from new.issued_on)::int)
    on conflict (institution_id, year) do update set next_value = stu.certificate_counters.next_value + 1
    returning next_value into v_n;
    new.number := upper(i.code::text) || '/CRT/' || extract(year from new.issued_on)::int || '/' || lpad(v_n::text, 5, '0');
    new.title := stu.fill_certificate(t.title, e.id, new.number, new.issued_on, new.remarks);
    new.body := stu.fill_certificate(t.body, e.id, new.number, new.issued_on, new.remarks);
    new.signatory := t.signatory;
    new.institution_name := i.name;
    new.cancelled_at := null; new.cancelled_by := null; new.cancel_reason := null;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'a certificate is never deleted; cancel it instead' using errcode = '55000';
  end if;
  if old.cancelled_at is not null then
    raise exception 'this certificate is already cancelled' using errcode = '55000';
  end if;
  if (new.enrolment_id, new.template_id, new.remarks, new.number, new.title, new.body, new.signatory, new.institution_name, new.issued_on, new.issued_by)
     is distinct from (old.enrolment_id, old.template_id, old.remarks, old.number, old.title, old.body, old.signatory, old.institution_name, old.issued_on, old.issued_by) then
    raise exception 'a certificate cannot change once issued; cancel it and issue a new one' using errcode = '55000';
  end if;
  if new.cancel_reason is not null then
    new.cancelled_at := now();
    new.cancelled_by := app.current_user_id();
  end if;
  return new;
end $$;
create trigger check_row before insert or update or delete on stu.certificates for each row execute function stu.check_certificate();

-- The student hears of a new certificate, in the app and by email where they get those.
create or replace function stu.on_certificate() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_user uuid := ntf.enrolment_user(new.enrolment_id);
begin
  if v_user is not null then
    perform ntf.send(array[v_user], new.group_id, new.institution_id, 'certificate.issued', 'Certificate issued: ' || new.title,
      new.number || ' · download it from Certificates on the portal.', '/portal/certificates', new.id);
  end if;
  return null;
end $$;
create trigger notify after insert on stu.certificates for each row execute function stu.on_certificate();

-- The student's own certificates, through the portal; cancelled ones are listed but cannot be downloaded.
create or replace function portal.my_certificates(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'number', c.number, 'title', c.title, 'issuedOn', c.issued_on,
                                                       'cancelled', c.cancelled_at is not null) order by c.issued_on desc, c.number desc), '[]')
            from stu.certificates c where c.enrolment_id = p_enrolment);
end $$;

create or replace function portal.certificate(p_enrolment uuid, p_id uuid)
returns table (number text, title text, body text, signatory text, institution_name text, issued_on text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query select c.number, c.title, c.body, c.signatory, c.institution_name, c.issued_on::text from stu.certificates c
                where c.id = p_id and c.enrolment_id = p_enrolment and c.cancelled_at is null;
end $$;
revoke execute on function portal.my_certificates(uuid), portal.certificate(uuid, uuid) from public;
grant execute on function portal.my_certificates(uuid), portal.certificate(uuid, uuid) to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('stu.certificate.issue', 'stu', 'Write certificate templates, and issue and cancel certificates for students', false);

with grants (role_code, perms) as (values
  ('super_admin', array['stu.certificate.issue']),
  ('group_admin', array['stu.certificate.issue']),
  ('institution_admin', array['stu.certificate.issue']),
  ('principal', array['stu.certificate.issue'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
