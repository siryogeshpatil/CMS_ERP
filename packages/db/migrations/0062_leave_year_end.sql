-- Leave at the year end. Each leave type says how much of an unused balance carries into the next
-- leave year (none, all, or up to a limit) and whether staff who join during a year get a share of
-- the year's allowance for the whole months left. HR previews the carry-forward and then closes the
-- year once, which posts one adjustment per staff member and leave type into the next year.

alter table hrm.leave_types
  add column carry_forward text not null default 'none' check (carry_forward in ('none', 'all', 'limit')),
  add column carry_forward_max numeric(5, 1) check (carry_forward_max > 0 and carry_forward_max <= 365),
  add column prorate_joiners boolean not null default false,
  add constraint leave_types_carry_check check ((carry_forward = 'limit') = (carry_forward_max is not null));

-- The first day of a leave year.
create or replace function hrm.year_start(p_inst uuid, p_year int) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select make_date(p_year, coalesce((select leave_year_start_month from hrm.settings where institution_id = p_inst), 1), 1)
$$;

-- A staff member's allowance of a leave type for a year: the annual quota, or for someone who
-- joined during the year (where the type pro-rates), the share for the whole months from the
-- month they joined, rounded down to a half day.
create or replace function hrm.quota(p_staff uuid, p_type uuid, p_year int) returns numeric
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case
           when t.annual_quota is null then null
           when not t.prorate_joiners or s.joined_on <= y.start then t.annual_quota
           when s.joined_on >= (y.start + interval '1 year')::date then 0
           else floor(t.annual_quota * (12 - ((extract(year from s.joined_on) - extract(year from y.start)) * 12
                                             + extract(month from s.joined_on) - extract(month from y.start))) / 12 * 2) / 2
         end
    from hrm.leave_types t join hrm.staff s on s.id = p_staff
    cross join lateral (select hrm.year_start(t.institution_id, p_year) as start) y
   where t.id = p_type
$$;
revoke execute on function hrm.quota(uuid, uuid, int) from public;
grant execute on function hrm.quota(uuid, uuid, int) to ucmaqs_app;

-- The balance now uses the staff member's own allowance.
create or replace function hrm.balance(p_staff uuid, p_type uuid, p_year int)
returns table (quota numeric, adjusted numeric, taken numeric, pending numeric, available numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select q.quota, a.adjusted, r.taken, r.pending,
         case when q.quota is null then null else q.quota + a.adjusted - r.taken - r.pending end
    from hrm.leave_types t,
         lateral (select hrm.quota(p_staff, t.id, p_year) as quota) q,
         lateral (select coalesce(sum(days), 0) as adjusted from hrm.leave_adjustments where staff_id = p_staff and leave_type_id = t.id and leave_year = p_year) a,
         lateral (select coalesce(sum(days) filter (where status = 'approved'), 0) as taken, coalesce(sum(days) filter (where status = 'pending'), 0) as pending
                    from hrm.leave_requests where staff_id = p_staff and leave_type_id = t.id and leave_year = p_year) r
   where t.id = p_type
$$;

create table hrm.leave_year_closes (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  leave_year int not null check (leave_year between 2000 and 2100),
  entries int not null,
  days numeric(9, 1) not null,
  closed_at timestamptz not null default now(),
  closed_by uuid references iam.users (id),
  unique (institution_id, leave_year),
  foreign key (institution_id, group_id) references org.institutions (id, group_id)
);
create trigger audit after insert on hrm.leave_year_closes for each row execute function ops.audit_row();
alter table hrm.leave_year_closes enable row level security;
create policy r on hrm.leave_year_closes for select using (app.can_see(group_id, institution_id));
grant select on hrm.leave_year_closes to ucmaqs_app;

-- What would carry forward from a leave year: for each staff member in service at its end and each
-- leave type that carries forward, the unused balance (pending requests are held), capped.
create or replace function hrm.carry_forward_preview(p_inst uuid, p_year int)
returns table (staff_id uuid, name text, employee_code text, leave_type_id uuid, code text, available numeric, carry numeric)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select s.id, u.display_name, s.employee_code::text, t.id, t.code::text, b.available,
         greatest(0, case t.carry_forward when 'all' then b.available else least(b.available, t.carry_forward_max) end)
    from hrm.staff s join iam.users u on u.id = s.user_id
    join hrm.leave_types t on t.institution_id = s.institution_id and t.carry_forward <> 'none' and t.annual_quota is not null
                          and (t.for_category is null or t.for_category = s.category)
    cross join lateral hrm.balance(s.id, t.id, p_year) b
   where s.institution_id = p_inst and app.can_see(s.group_id, s.institution_id)
     and s.joined_on < (hrm.year_start(p_inst, p_year) + interval '1 year')::date
     and (s.relieved_on is null or s.relieved_on >= (hrm.year_start(p_inst, p_year) + interval '1 year')::date)
   order by u.display_name, t.code
$$;
revoke execute on function hrm.carry_forward_preview(uuid, int) from public;
grant execute on function hrm.carry_forward_preview(uuid, int) to ucmaqs_app;

-- Closes a leave year once it has ended: posts the carry-forward into the next year.
create or replace function hrm.close_leave_year(p_inst uuid, p_year int) returns int
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_group uuid;
  v_n int := 0;
  v_days numeric := 0;
  r record;
begin
  select group_id into v_group from org.institutions where id = p_inst;
  if v_group is null or not app.can_see(v_group, p_inst) then
    raise exception 'institution not found' using errcode = 'P0002';
  end if;
  if app.today(p_inst) < (hrm.year_start(p_inst, p_year) + interval '1 year')::date then
    raise exception 'the leave year % has not ended yet', p_year using errcode = '55000';
  end if;
  if exists (select 1 from hrm.leave_year_closes where institution_id = p_inst and leave_year = p_year) then
    raise exception 'the leave year % is already closed', p_year using errcode = '55000';
  end if;
  for r in select * from hrm.carry_forward_preview(p_inst, p_year) where carry > 0 loop
    insert into hrm.leave_adjustments (staff_id, leave_type_id, leave_year, days, reason)
    values (r.staff_id, r.leave_type_id, p_year + 1, r.carry, 'Carried forward from the leave year ' || p_year);
    v_n := v_n + 1;
    v_days := v_days + r.carry;
  end loop;
  insert into hrm.leave_year_closes (group_id, institution_id, leave_year, entries, days, closed_by)
  values (v_group, p_inst, p_year, v_n, v_days, app.current_user_id());
  return v_n;
end $$;
revoke execute on function hrm.close_leave_year(uuid, int) from public;
grant execute on function hrm.close_leave_year(uuid, int) to ucmaqs_app;
