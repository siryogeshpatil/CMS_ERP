-- Retention: each institution may delete personal data it no longer needs once a period it sets
-- has passed. Nothing is deleted until the institution turns a rule on; there are no default
-- periods. The office previews what a rule would remove, every run is recorded, and the audit log
-- notes the rows removed without copying the personal data into it.

create table prv.retention_rules (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null references org.institutions (id),
  category text not null check (category in ('applications', 'former_students', 'notifications')),
  keep_months int not null check (keep_months between 1 and 600),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (institution_id, category)
);

create table prv.retention_runs (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null references org.institutions (id),
  category text not null,
  keep_months int not null,
  cutoff date not null,
  removed int not null default 0,
  -- Null when the daily schedule ran it.
  run_by uuid references iam.users (id),
  ran_at timestamptz not null default now()
);
create index on prv.retention_runs (institution_id, ran_at desc);

-- True inside the transaction of a retention run (which only the functions below can start).
create or replace function ops.in_retention_run() returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from prv.retention_runs r
                  where r.id = nullif(current_setting('app.retention_run', true), '')::uuid and r.ran_at = now())
$$;

create or replace function ops.audit_row() returns trigger
language plpgsql security definer set search_path = ops, app, public as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_row jsonb;
  k text;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after := to_jsonb(new); end if;
  foreach k in array coalesce(tg_argv, '{}'::text[]) loop
    v_before := v_before - k;
    v_after := v_after - k;
  end loop;
  if tg_op = 'UPDATE' and v_before - 'updated_at' - 'version' = v_after - 'updated_at' - 'version' then
    return null; -- nothing meaningful changed
  end if;
  v_row := coalesce(v_after, v_before);
  -- A retention run removes personal data; the log records which row and which fields, not the values.
  if ops.in_retention_run() then
    v_before := jsonb_build_object('id', v_row -> 'id');
    v_after := case when tg_op = 'UPDATE' then
                 jsonb_build_object('id', v_row -> 'id', 'erased',
                   (select coalesce(jsonb_agg(b.key order by b.key), '[]') from jsonb_each(to_jsonb(old)) b
                     where b.key not in ('updated_at', 'updated_by', 'version') and b.value is distinct from to_jsonb(new) -> b.key))
               end;
  end if;
  perform ops.write_audit(
    lower(tg_op), tg_table_schema || '.' || tg_table_name, (v_row ->> 'id')::uuid,
    (v_row ->> 'group_id')::uuid,
    coalesce((v_row ->> 'institution_id')::uuid,
             case when tg_table_schema || '.' || tg_table_name = 'org.institutions' then (v_row ->> 'id')::uuid end),
    v_before, v_after);
  return null;
end $$;

-- The day before which data in a category may go, for an institution keeping it p_months.
create or replace function prv.retention_cutoff(p_inst uuid, p_months int) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select (lib.today(p_inst) - make_interval(months => p_months))::date
$$;

-- What a rule would remove: applications that never led to enrolment in cycles closed before the
-- cutoff; contact and identity details of students who left (not alumni) before it; and in-app
-- notifications with their delivery log from before it.
create or replace function prv.retention_candidates(p_inst uuid, p_category text, p_cutoff date)
returns table (id uuid, label text, since date)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.id, a.application_no::text || ' · ' || c.name, c.closes_on
    from adm.applications a join adm.cycles c on c.id = a.cycle_id
   where p_category = 'applications' and a.institution_id = p_inst and a.enrolment_id is null and a.student_id is null
     and c.status = 'closed' and c.closes_on < p_cutoff
  union all
  select s.id, s.student_no::text, x.left_on
    from stu.students s
    cross join lateral (
      select max(h.changed_at)::date as left_on, bool_and(e.status in ('completed', 'withdrawn', 'transferred')) as all_left,
             (array_agg(e.institution_id order by e.admitted_on desc, e.created_at desc))[1] as last_inst
        from stu.enrolments e
        left join stu.enrolment_status_history h on h.enrolment_id = e.id and h.to_status = e.status
       where e.student_id = s.id
    ) x
   where p_category = 'former_students' and x.all_left and x.last_inst = p_inst and x.left_on < p_cutoff
     and (s.aadhaar_hash is not null or s.abc_id is not null or s.mobile is not null or s.email is not null
          or exists (select 1 from stu.guardians g where g.student_id = s.id and (g.mobile is not null or g.email is not null))
          or exists (select 1 from stu.education_history eh where eh.student_id = s.id))
  union all
  select n.id, n.kind::text, n.created_at::date
    from ntf.notifications n
   where p_category = 'notifications' and n.institution_id = p_inst and n.created_at < p_cutoff::timestamptz
$$;
revoke execute on function prv.retention_candidates(uuid, text, date) from public;

-- How much each category would remove under the institution's periods (or p_months when given),
-- with a few examples, oldest first.
create or replace function prv.retention_preview(p_inst uuid, p_category text, p_months int)
returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with c as (select * from prv.retention_candidates(p_inst, p_category, prv.retention_cutoff(p_inst, p_months)))
  select jsonb_build_object(
    'cutoff', prv.retention_cutoff(p_inst, p_months),
    'count', (select count(*) from c),
    'examples', coalesce((select jsonb_agg(jsonb_build_object('label', e.label, 'since', e.since) order by e.since, e.label)
                            from (select * from c order by since, label limit 10) e), '[]'))
$$;
revoke execute on function prv.retention_preview(uuid, text, int) from public;
grant execute on function prv.retention_preview(uuid, text, int) to ucmaqs_app;

-- Applies one enabled rule now and records the run. Returns the run and the stored files to remove
-- once the transaction commits.
create or replace function prv.retention_apply(p_inst uuid, p_category text, p_user uuid)
returns table (run_id uuid, removed int, storage_keys text[])
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  r prv.retention_rules;
  v_cutoff date;
  v_run uuid;
  v_ids uuid[];
  v_keys text[] := '{}';
begin
  select * into r from prv.retention_rules x where x.institution_id = p_inst and x.category = p_category;
  if r.id is null or not r.enabled then
    raise exception 'this retention rule is off; turn it on first' using errcode = '55000';
  end if;
  v_cutoff := prv.retention_cutoff(p_inst, r.keep_months);
  insert into prv.retention_runs (group_id, institution_id, category, keep_months, cutoff, run_by)
  values (r.group_id, p_inst, p_category, r.keep_months, v_cutoff, p_user) returning id into v_run;
  perform set_config('app.retention_run', v_run::text, true);

  select coalesce(array_agg(c.id), '{}') into v_ids from prv.retention_candidates(p_inst, p_category, v_cutoff) c;
  if p_category = 'applications' then
    select coalesce(array_agg(d.storage_key), '{}') into v_keys from adm.application_documents d where d.application_id = any(v_ids);
    delete from adm.application_documents where application_id = any(v_ids);
    delete from adm.application_history where application_id = any(v_ids);
    delete from adm.applications where id = any(v_ids);
  elsif p_category = 'former_students' then
    update stu.students set aadhaar_enc = null, aadhaar_hash = null, aadhaar_last4 = null, abc_id = null, mobile = null, email = null
     where id = any(v_ids) and (aadhaar_hash is not null or abc_id is not null or mobile is not null or email is not null);
    update stu.guardians set mobile = null, email = null where student_id = any(v_ids) and (mobile is not null or email is not null);
    delete from stu.education_history where student_id = any(v_ids);
  else
    delete from ntf.deliveries where notification_id = any(v_ids) and status <> 'queued';
    delete from ntf.notifications where id = any(v_ids);
  end if;

  update prv.retention_runs set removed = cardinality(v_ids) where id = v_run;
  perform set_config('app.retention_run', '', true);
  return query select v_run, cardinality(v_ids), v_keys;
end $$;
revoke execute on function prv.retention_apply(uuid, text, uuid) from public;
grant execute on function prv.retention_apply(uuid, text, uuid) to ucmaqs_app;

-- The enabled rules the daily schedule applies.
create or replace function prv.retention_due() returns table (institution_id uuid, category text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select r.institution_id, r.category from prv.retention_rules r join org.institutions i on i.id = r.institution_id
   where r.enabled and i.status = 'active'
     and not exists (select 1 from prv.retention_runs x where x.institution_id = r.institution_id and x.category = r.category
                        and x.run_by is null and x.ran_at > now() - interval '20 hours')
   order by 1, 2
$$;
revoke execute on function prv.retention_due() from public;
grant execute on function prv.retention_due() to ucmaqs_app;

insert into iam.permissions (code, module, description, requires_mfa) values
  ('prv.retention.manage', 'prv', 'Set retention periods, turn automatic deletion on or off, and run it', true);
with grants (role_code, perms) as (values
  ('super_admin', array['prv.retention.manage']),
  ('group_admin', array['prv.retention.manage']),
  ('institution_admin', array['prv.retention.manage'])
)
insert into iam.role_permissions (role_id, permission_code)
select r.id, unnest(g.perms) from grants g join iam.roles r on r.code = g.role_code and r.group_id is null
on conflict do nothing;

create trigger touch before update on prv.retention_rules for each row execute function app.touch_row();
create trigger audit after insert or update or delete on prv.retention_rules for each row execute function ops.audit_row();
create trigger audit after insert on prv.retention_runs for each row execute function ops.audit_row();
alter table prv.retention_rules enable row level security;
alter table prv.retention_runs enable row level security;
create policy rw on prv.retention_rules for all using (app.can_see(group_id, institution_id)) with check (app.can_see(group_id, institution_id));
create policy r on prv.retention_runs for select using (app.can_see(group_id, institution_id));
grant select, insert, update on prv.retention_rules to ucmaqs_app;
grant select on prv.retention_runs to ucmaqs_app;
