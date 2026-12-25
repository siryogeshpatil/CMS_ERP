-- Staff attendance: one mark per staff member per day, by the HR office. Approved full-day leave,
-- weekly off days and institution-wide holidays are shown from their own records, not marked.

create type hrm.attendance_status as enum ('present', 'absent', 'half_day', 'on_duty');

create table hrm.attendance (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  staff_id uuid not null references hrm.staff (id),
  on_date date not null,
  status hrm.attendance_status not null,
  note text check (note is null or length(note) between 1 and 200),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (staff_id, on_date)
);
create index attendance_inst_date_idx on hrm.attendance (institution_id, on_date);

create or replace function hrm.check_attendance() returns trigger
language plpgsql as $$
declare
  s record;
begin
  select st.group_id, st.institution_id, st.joined_on, st.relieved_on, u.display_name as name
    into s from hrm.staff st join iam.users u on u.id = st.user_id where st.id = new.staff_id;
  if s.institution_id is null then
    raise exception 'staff member not found' using errcode = 'P0002';
  end if;
  if tg_op = 'UPDATE' and (new.staff_id, new.on_date) is distinct from (old.staff_id, old.on_date) then
    raise exception 'a mark stays with its staff member and day' using errcode = '55000';
  end if;
  new.group_id := s.group_id;
  new.institution_id := s.institution_id;
  if new.on_date > app.today(s.institution_id) then
    raise exception 'attendance cannot be marked ahead of the day' using errcode = '22023';
  end if;
  if new.on_date < s.joined_on or new.on_date > coalesce(s.relieved_on, 'infinity'::date) then
    raise exception '% was not on the staff on %', s.name, to_char(new.on_date, 'DD Mon YYYY') using errcode = '55000';
  end if;
  if exists (select 1 from hrm.leave_requests r where r.staff_id = new.staff_id and r.status = 'approved' and r.half is null
                and new.on_date between r.from_date and r.to_date) then
    raise exception '% is on approved leave on %', s.name, to_char(new.on_date, 'DD Mon YYYY') using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.status, new.note) is distinct from (old.status, old.note)
     and nullif(current_setting('app.reason', true), '') is null then
    raise exception 'say why the mark is changing' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger check_row before insert or update on hrm.attendance for each row execute function hrm.check_attendance();
create trigger touch before update on hrm.attendance for each row execute function app.touch_row();
create trigger audit after insert or update or delete on hrm.attendance for each row execute function ops.audit_row();
alter table hrm.attendance enable row level security;
create policy rw on hrm.attendance for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
grant select, insert, update on hrm.attendance to ucmaqs_app;

-- The days of a month at an institution: weekly off days and holidays, with the holiday's name.
create or replace function hrm.month_days(p_inst uuid, p_month date)
returns table (on_date date, off boolean, holiday text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select g.d::date,
         extract(isodow from g.d)::int = any (coalesce((select weekly_off from hrm.settings where institution_id = p_inst), '{7}'))
           or ev.title is not null,
         ev.title
    from generate_series(date_trunc('month', p_month), date_trunc('month', p_month) + interval '1 month - 1 day', interval '1 day') g(d)
    left join lateral (select e.title from acad.calendar_events e
                        where e.institution_id = p_inst and e.programme_version_id is null and e.status = 'active'
                          and e.event_type = 'holiday' and g.d::date between e.start_date and e.end_date
                        order by e.start_date limit 1) ev on true
   order by 1
$$;
revoke execute on function hrm.month_days(uuid, date) from public;
grant execute on function hrm.month_days(uuid, date) to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('hrm.attendance.mark', 'hrm', 'Mark and correct staff attendance', false);
with grants (role_code, perms) as (values
  ('super_admin', array['hrm.attendance.mark']),
  ('group_admin', array['hrm.attendance.mark']),
  ('institution_admin', array['hrm.attendance.mark']),
  ('hr_admin', array['hrm.attendance.mark'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;
