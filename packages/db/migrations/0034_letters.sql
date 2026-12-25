-- WFL-01: certificates and letters. A request type can carry a letter: a title, a body with
-- placeholders such as {{name}} and {{enrolment_no}}, and who signs it. When a request of that
-- type is approved, the letter is issued at once: the placeholders are filled from the requester's
-- own records, it gets the institution's next letter number, and its text is frozen, so later
-- edits to the template or the records do not change a letter already issued. The requester, and
-- those who can see the request, download it as a PDF.

alter table wfl.request_types
  add column letter_title text check (letter_title is null or length(letter_title) between 3 and 120),
  add column letter_body text check (letter_body is null or length(letter_body) between 10 and 5000),
  add column signatory text check (signatory is null or length(signatory) between 2 and 120),
  add constraint letter_complete check ((letter_body is null) = (letter_title is null) and (letter_body is null) = (signatory is null));

create table wfl.letter_counters (
  institution_id uuid not null references org.institutions (id),
  year int not null,
  next_value int not null default 1,
  primary key (institution_id, year)
);

create table wfl.letters (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  request_id uuid not null unique references wfl.requests (id),
  number text not null unique,
  title text not null,
  body text not null,
  signatory text not null,
  institution_name text not null,
  issued_on date not null,
  issued_by uuid references iam.users (id),
  created_at timestamptz not null default now(),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger audit after insert or update or delete on wfl.letters for each row execute function ops.audit_row();
alter table wfl.letters enable row level security;
create policy r on wfl.letters for select
  using (app.can_see(group_id, institution_id) or exists (select 1 from wfl.requests q where q.id = request_id and q.requester_id = app.current_user_id()));
grant select on wfl.letters to ucmaqs_app;

-- Fills a template's placeholders for a request. Unknown placeholders are left as they are; the
-- API refuses them when a template is saved.
create or replace function wfl.fill_letter(p_template text, p_request uuid, p_number text, p_on date) returns text
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  q wfl.requests;
  v jsonb;
  k text;
  out text := p_template;
begin
  select * into q from wfl.requests where id = p_request;
  select jsonb_build_object(
           'name', coalesce(st.full_name, u.display_name),
           'institution', i.name,
           'date', to_char(p_on, 'FMDD FMMonth YYYY'),
           'number', p_number,
           'title', q.title,
           'details', q.details,
           'enrolment_no', st.enrolment_no,
           'programme', st.programme,
           'batch', st.batch,
           'employee_code', sf.employee_code,
           'designation', sf.designation,
           'department', coalesce(sf.department, st.department))
    into v
    from iam.users u join org.institutions i on i.id = q.institution_id
    left join lateral (
      select concat_ws(' ', s.first_name, s.middle_name, s.last_name) as full_name, e.enrolment_no, p.name as programme, b.code::text as batch,
             d.name as department
        from stu.students s join stu.enrolments e on e.student_id = s.id
        join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
        join acad.batches b on b.id = e.batch_id left join org.departments d on d.id = p.department_id
       where s.user_id = q.requester_id and e.institution_id = q.institution_id
       order by (e.status in ('admitted', 'active')) desc, e.created_at desc limit 1) st on true
    left join lateral (
      select h.employee_code::text as employee_code, h.designation, d.name as department
        from hrm.staff h left join org.departments d on d.id = h.department_id
       where h.user_id = q.requester_id and h.institution_id = q.institution_id limit 1) sf on true
   where u.id = q.requester_id;
  for k in select jsonb_object_keys(v) loop
    out := replace(out, '{{' || k || '}}', coalesce(v ->> k, ''));
  end loop;
  return out;
end $$;
revoke execute on function wfl.fill_letter(text, uuid, text, date) from public;

-- Approving a request whose type carries a letter issues it.
create or replace function wfl.issue_letter() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t wfl.request_types;
  i org.institutions;
  v_on date;
  v_n int;
  v_number text;
begin
  if new.status <> 'approved' or old.status <> 'in_progress' or new.request_type_id is null then
    return null;
  end if;
  select * into t from wfl.request_types where id = new.request_type_id;
  if t.letter_body is null then
    return null;
  end if;
  select * into i from org.institutions where id = new.institution_id;
  v_on := (now() at time zone i.timezone)::date;
  insert into wfl.letter_counters (institution_id, year) values (i.id, extract(year from v_on)::int)
  on conflict (institution_id, year) do update set next_value = wfl.letter_counters.next_value + 1
  returning next_value into v_n;
  v_number := upper(i.code::text) || '/LTR/' || extract(year from v_on)::int || '/' || lpad(v_n::text, 5, '0');
  insert into wfl.letters (group_id, institution_id, request_id, number, title, body, signatory, institution_name, issued_on, issued_by)
  values (new.group_id, new.institution_id, new.id, v_number, wfl.fill_letter(t.letter_title, new.id, v_number, v_on),
          wfl.fill_letter(t.letter_body, new.id, v_number, v_on), t.signatory, i.name, v_on, app.current_user_id());
  return null;
end $$;
create trigger issue_letter after update of status on wfl.requests for each row execute function wfl.issue_letter();
