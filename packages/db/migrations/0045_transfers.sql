-- Student transfers: to another division of the batch, to another batch or programme of the same
-- college, or to another college of the group. A transfer to another batch or college closes the old
-- enrolment as transferred and opens a new one, and can carry over credits for subjects already passed:
-- a credited subject counts as done, so the student does not take it again (acad.takes).

create type stu.transfer_kind as enum ('division', 'batch', 'institution');
create type stu.transfer_status as enum ('pending', 'completed', 'rejected', 'cancelled');

create table stu.transfers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  -- The college the student leaves, and the one they join (the same for a division or batch transfer).
  institution_id uuid not null,
  to_institution_id uuid not null,
  kind stu.transfer_kind not null,
  status stu.transfer_status not null default 'pending',
  from_enrolment_id uuid not null references stu.enrolments (id),
  to_enrolment_id uuid references stu.enrolments (id),
  from_division_id uuid references acad.divisions (id),
  to_division_id uuid references acad.divisions (id),
  to_batch_id uuid references acad.batches (id),
  reason text not null check (length(reason) between 5 and 500),
  effective_on date not null,
  requested_by uuid not null references iam.users (id),
  decided_by uuid references iam.users (id),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) between 3 and 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  check ((kind = 'institution') = (institution_id <> to_institution_id)),
  foreign key (institution_id, group_id) references org.institutions (id, group_id),
  foreign key (to_institution_id, group_id) references org.institutions (id, group_id)
);
create unique index transfers_one_pending on stu.transfers (from_enrolment_id) where status = 'pending';
create index transfers_to_institution_idx on stu.transfers (to_institution_id, status);

create table stu.credit_transfers (
  id uuid primary key default app.uuid_v7(),
  group_id uuid not null,
  institution_id uuid not null,
  transfer_id uuid not null references stu.transfers (id),
  enrolment_id uuid not null references stu.enrolments (id),
  subject_id uuid not null references acad.subjects (id),
  from_enrolment_id uuid not null references stu.enrolments (id),
  from_subject_id uuid not null references acad.subjects (id),
  from_subject_code text not null,
  credits numeric(5, 2) not null check (credits >= 0),
  grade text,
  grade_points numeric(5, 2),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  version int not null default 1,
  unique (enrolment_id, subject_id)
);

create trigger touch before update on stu.transfers for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.transfers for each row execute function ops.audit_row();
create trigger touch before update on stu.credit_transfers for each row execute function app.touch_row();
create trigger audit after insert or update or delete on stu.credit_transfers for each row execute function ops.audit_row();
alter table stu.transfers enable row level security;
alter table stu.credit_transfers enable row level security;
-- Both colleges see a transfer between them; writes go through the functions below.
create policy read on stu.transfers for select using (app.can_see(group_id, institution_id) or app.can_see(group_id, to_institution_id));
create policy read on stu.credit_transfers for select using (app.can_see(group_id, institution_id));
grant select on stu.transfers, stu.credit_transfers to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- Requesting

create or replace function stu.request_transfer(p_enrolment uuid, p_kind stu.transfer_kind, p_to_institution uuid, p_to_division uuid,
                                                p_effective date, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  e stu.enrolments;
  d acad.divisions;
  v_id uuid;
  v_to uuid := coalesce(p_to_institution, (select institution_id from stu.enrolments where id = p_enrolment));
begin
  select * into e from stu.enrolments where id = p_enrolment;
  if e.id is null or not app.can_see(e.group_id, e.institution_id) then
    raise exception 'enrolment not found' using errcode = 'P0002';
  end if;
  if e.status not in ('admitted', 'active') then
    raise exception 'only a current enrolment can be transferred (this one is %)', e.status using errcode = '55000';
  end if;
  if p_kind = 'institution' then
    if v_to = e.institution_id or not exists (select 1 from org.institutions where id = v_to and group_id = e.group_id) then
      raise exception 'choose another college of the same group' using errcode = '22023';
    end if;
  elsif v_to <> e.institution_id then
    raise exception 'a % transfer stays within the college', p_kind using errcode = '22023';
  end if;
  if p_kind = 'division' then
    select * into d from acad.divisions where id = p_to_division;
    if d.id is null or d.batch_id <> e.batch_id then
      raise exception 'choose a division of the same batch' using errcode = '22023';
    end if;
    if d.id = e.division_id then
      raise exception 'the student is already in that division' using errcode = '22023';
    end if;
  end if;
  insert into stu.transfers (group_id, institution_id, to_institution_id, kind, from_enrolment_id, from_division_id, to_division_id, reason,
                             effective_on, requested_by, created_by, updated_by)
  values (e.group_id, e.institution_id, v_to, p_kind, e.id, e.division_id, case when p_kind = 'division' then p_to_division end, p_reason,
          p_effective, app.current_user_id(), app.current_user_id(), app.current_user_id())
  returning id into v_id;
  -- A division move takes effect at once.
  if p_kind = 'division' then
    perform set_config('app.reason', p_reason, true);
    update stu.enrolments set division_id = p_to_division, updated_by = app.current_user_id() where id = e.id;
    update stu.transfers set status = 'completed', to_enrolment_id = e.id, decided_by = app.current_user_id(), decided_at = now() where id = v_id;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- What the receiving college sees: the student and the subjects they have passed

create or replace function stu.transfer_json(p_transfer uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  t stu.transfers;
begin
  select * into t from stu.transfers where id = p_transfer;
  if t.id is null or not (app.can_see(t.group_id, t.institution_id) or app.can_see(t.group_id, t.to_institution_id)) then
    raise exception 'transfer not found' using errcode = 'P0002';
  end if;
  return (
    select jsonb_build_object(
      'id', t.id, 'version', t.version, 'kind', t.kind, 'status', t.status, 'reason', t.reason, 'effectiveOn', t.effective_on,
      'fromInstitutionId', t.institution_id, 'fromInstitution', fi.name, 'toInstitutionId', t.to_institution_id, 'toInstitution', ti.name,
      'studentName', concat_ws(' ', s.first_name, s.middle_name, s.last_name), 'dateOfBirth', s.date_of_birth,
      'fromEnrolmentId', e.id, 'fromEnrolmentNo', e.enrolment_no, 'fromProgramme', p.code || ' ' || v.version_label, 'fromBatch', b.code,
      'fromPeriodSeq', e.current_period_seq, 'fromDivision', fd.code, 'toDivision', td.code,
      'toEnrolmentId', t.to_enrolment_id, 'toEnrolmentNo', ne.enrolment_no, 'toBatch', nb.code,
      'requestedBy', ru.display_name, 'requestedAt', t.created_at, 'decidedBy', du.display_name, 'decidedAt', t.decided_at, 'decisionNote', t.decision_note,
      -- Subjects passed in published results, latest revision of each period.
      'passed', (
        select coalesce(jsonb_agg(jsonb_build_object('subjectId', x ->> 'subjectId', 'code', x ->> 'code', 'name', x ->> 'name',
                                                     'credits', (x ->> 'credits')::numeric, 'grade', x ->> 'grade', 'points', (x ->> 'points')::numeric,
                                                     'periodSeq', rr.period_seq)
                                  order by rr.period_seq, x ->> 'code'), '[]')
          from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
          cross join lateral jsonb_array_elements(r.subjects) x
         where r.enrolment_id = e.id and (x ->> 'passed')::boolean),
      'credits', (
        select coalesce(jsonb_agg(jsonb_build_object('subjectId', c.subject_id, 'code', sub.code, 'name', sub.name, 'fromSubjectCode', c.from_subject_code,
                                                     'credits', c.credits::float8, 'grade', c.grade, 'points', c.grade_points::float8) order by sub.code), '[]')
          from stu.credit_transfers c join acad.subjects sub on sub.id = c.subject_id where c.transfer_id = t.id))
      from stu.enrolments e join stu.students s on s.id = e.student_id
      join acad.batches b on b.id = e.batch_id join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id
      join org.institutions fi on fi.id = t.institution_id join org.institutions ti on ti.id = t.to_institution_id
      left join acad.divisions fd on fd.id = t.from_division_id left join acad.divisions td on td.id = t.to_division_id
      left join stu.enrolments ne on ne.id = t.to_enrolment_id left join acad.batches nb on nb.id = ne.batch_id
      left join iam.users ru on ru.id = t.requested_by left join iam.users du on du.id = t.decided_by
     where e.id = t.from_enrolment_id);
end $$;

-- ---------------------------------------------------------------------------
-- Completing: the receiving college places the student in a batch and carries over credits

create or replace function stu.accept_transfer(p_transfer uuid, p_batch uuid, p_division uuid, p_period int, p_enrolment_no text, p_credits jsonb)
returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t stu.transfers;
  e stu.enrolments;
  b acad.batches;
  v_new uuid;
  v_no text;
  c jsonb;
  passed jsonb;
begin
  select * into t from stu.transfers where id = p_transfer for update;
  if t.id is null or not app.can_see(t.group_id, t.to_institution_id) then
    raise exception 'transfer not found' using errcode = 'P0002';
  end if;
  if t.status <> 'pending' then
    raise exception 'this transfer is already %', t.status using errcode = '55000';
  end if;
  select * into e from stu.enrolments where id = t.from_enrolment_id;
  if e.status not in ('admitted', 'active') then
    raise exception 'the enrolment is now %', e.status using errcode = '55000';
  end if;
  select * into b from acad.batches where id = p_batch;
  if b.id is null or b.institution_id <> t.to_institution_id or b.status <> 'active' then
    raise exception 'choose an active batch of the receiving college' using errcode = '22023';
  end if;
  if b.id = e.batch_id then
    raise exception 'the student is already in that batch' using errcode = '22023';
  end if;
  if p_division is not null and not exists (select 1 from acad.divisions where id = p_division and batch_id = b.id) then
    raise exception 'choose a division of that batch' using errcode = '22023';
  end if;

  -- Close the old enrolment first (a student cannot be enrolled twice on a programme).
  perform set_config('app.reason', 'Transferred: ' || t.reason, true);
  if e.status = 'admitted' then
    update stu.enrolments set status = 'active', updated_by = app.current_user_id() where id = e.id;
  end if;
  update stu.enrolments set status = 'transferred', updated_by = app.current_user_id() where id = e.id;

  v_no := coalesce(nullif(p_enrolment_no, ''), stu.next_number(b.group_id, b.institution_id, 'enrolment'));
  insert into stu.enrolments (group_id, institution_id, student_id, programme_version_id, regulation_version_id, batch_id, division_id, enrolment_no,
                              admitted_on, current_period_seq, category_id, created_by, updated_by)
  values (b.group_id, b.institution_id, e.student_id, b.programme_version_id,
          (select regulation_version_id from acad.programme_versions where id = b.programme_version_id),
          b.id, p_division, v_no, t.effective_on, coalesce(p_period, e.current_period_seq), e.category_id, app.current_user_id(), app.current_user_id())
  returning id into v_new;
  perform set_config('app.reason', 'Joined by transfer', true);
  update stu.enrolments set status = 'active', updated_by = app.current_user_id() where id = v_new;

  -- Credits: a subject passed before, counted for a subject of the new curriculum.
  for c in select * from jsonb_array_elements(coalesce(p_credits, '[]')) loop
    select x into passed
      from exm.results r join exm.result_runs rr on rr.id = r.run_id and rr.status = 'published'
      cross join lateral jsonb_array_elements(r.subjects) x
     where r.enrolment_id = e.id and x ->> 'subjectId' = c ->> 'fromSubjectId' and (x ->> 'passed')::boolean
     order by rr.period_seq desc limit 1;
    if passed is null then
      raise exception 'credits can only carry over for a subject the student has passed' using errcode = '22023';
    end if;
    if not exists (select 1 from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
                    where pp.programme_version_id = b.programme_version_id and cs.subject_id = (c ->> 'toSubjectId')::uuid) then
      raise exception 'credits must go to a subject of the new programme''s curriculum' using errcode = '22023';
    end if;
    insert into stu.credit_transfers (group_id, institution_id, transfer_id, enrolment_id, subject_id, from_enrolment_id, from_subject_id, from_subject_code,
                                      credits, grade, grade_points, created_by, updated_by)
    values (b.group_id, b.institution_id, t.id, v_new, (c ->> 'toSubjectId')::uuid, e.id, (c ->> 'fromSubjectId')::uuid, passed ->> 'code',
            (passed ->> 'credits')::numeric, passed ->> 'grade', (passed ->> 'points')::numeric, app.current_user_id(), app.current_user_id());
  end loop;

  update stu.transfers set status = 'completed', to_batch_id = b.id, to_division_id = p_division, to_enrolment_id = v_new,
         decided_by = app.current_user_id(), decided_at = now(), updated_by = app.current_user_id() where id = t.id;
  perform ntf.send(array[ntf.enrolment_user(v_new)], b.group_id, b.institution_id, 'student.transfer', 'Your transfer is complete',
                   'You are now enrolled in ' || b.code || ' with enrolment number ' || v_no || '.', '/portal', t.id);
  return v_new;
end $$;

create or replace function stu.decide_transfer(p_transfer uuid, p_status stu.transfer_status, p_note text) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t stu.transfers;
begin
  select * into t from stu.transfers where id = p_transfer for update;
  if t.id is null or not (app.can_see(t.group_id, t.institution_id) or app.can_see(t.group_id, t.to_institution_id)) then
    raise exception 'transfer not found' using errcode = 'P0002';
  end if;
  if t.status <> 'pending' then
    raise exception 'this transfer is already %', t.status using errcode = '55000';
  end if;
  -- The receiving college turns a request down; the sending college withdraws its own.
  if p_status = 'rejected' and not app.can_see(t.group_id, t.to_institution_id) then
    raise exception 'only the receiving college can turn a transfer down' using errcode = '42501';
  end if;
  if p_status = 'cancelled' and not app.can_see(t.group_id, t.institution_id) then
    raise exception 'only the sending college can withdraw a transfer request' using errcode = '42501';
  end if;
  if p_status not in ('rejected', 'cancelled') then
    raise exception 'a transfer can only be turned down or withdrawn here' using errcode = '22023';
  end if;
  update stu.transfers set status = p_status, decision_note = p_note, decided_by = app.current_user_id(), decided_at = now(),
         updated_by = app.current_user_id() where id = t.id;
end $$;

revoke execute on function stu.request_transfer(uuid, stu.transfer_kind, uuid, uuid, date, text), stu.transfer_json(uuid),
       stu.accept_transfer(uuid, uuid, uuid, int, text, jsonb), stu.decide_transfer(uuid, stu.transfer_status, text) from public;
grant execute on function stu.request_transfer(uuid, stu.transfer_kind, uuid, uuid, date, text), stu.transfer_json(uuid),
      stu.accept_transfer(uuid, uuid, uuid, int, text, jsonb), stu.decide_transfer(uuid, stu.transfer_status, text) to ucmaqs_app;

-- ---------------------------------------------------------------------------
-- A credited subject is done: the student does not take it again.

create or replace function acad.takes(p_enrolment uuid, p_subject uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select not exists (select 1 from stu.credit_transfers c where c.enrolment_id = p_enrolment and c.subject_id = p_subject)
     and (not exists (
           select 1 from stu.enrolments e join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id
             join acad.curriculum_subjects cs on cs.programme_period_id = pp.id and cs.subject_id = p_subject
            where e.id = p_enrolment and cs.is_elective)
      or exists (
           select 1 from stu.enrolments e join acad.programme_periods pp on pp.programme_version_id = e.programme_version_id
             join acad.curriculum_subjects cs on cs.programme_period_id = pp.id and cs.subject_id = p_subject
            where e.id = p_enrolment and not cs.is_elective)
      or exists (select 1 from stu.subject_registrations r where r.enrolment_id = p_enrolment and r.subject_id = p_subject and r.status = 'registered'))
$$;

-- The student sees credits carried over on their results page.
create or replace function portal.my_credits(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return (select coalesce(jsonb_agg(jsonb_build_object('code', sub.code, 'name', sub.name, 'fromSubjectCode', c.from_subject_code,
                                                       'fromInstitution', i.name, 'credits', c.credits::float8, 'grade', c.grade) order by sub.code), '[]')
            from stu.credit_transfers c join acad.subjects sub on sub.id = c.subject_id
            join stu.enrolments fe on fe.id = c.from_enrolment_id join org.institutions i on i.id = fe.institution_id
           where c.enrolment_id = p_enrolment);
end $$;
revoke execute on function portal.my_credits(uuid) from public;
grant execute on function portal.my_credits(uuid) to ucmaqs_app;
