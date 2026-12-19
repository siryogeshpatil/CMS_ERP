-- Historical results (AR-v1): results carried over from an earlier system.
--
-- An institution moving to UCMAQS brings the published results of its past periods. They were
-- worked out by the old system, under the rules of the day, from marks that are not here, so they
-- are loaded as they were declared and marked as imported. An imported run goes through the same
-- draft → published → superseded life as a computed one, and the same freeze applies once it is
-- published; it is never recomputed from marks. A correction to an imported result is a new
-- imported revision.

alter table exm.result_runs
  add column source text not null default 'computed' check (source in ('computed', 'imported'));

create or replace function exm.check_run() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'draft';
    return new;
  end if;
  if (new.batch_id, new.period_seq, new.revision, new.academic_year_id, new.source)
     is distinct from (old.batch_id, old.period_seq, old.revision, old.academic_year_id, old.source) then
    raise exception 'a result run cannot move' using errcode = '55000';
  end if;
  if old.status = 'superseded' or (old.status = 'published' and new.status not in ('published', 'superseded')) then
    raise exception 'a published result is frozen; revise it instead' using errcode = '55000';
  end if;
  if old.status = 'draft' and new.status = 'published' then
    if not exists (select 1 from exm.results where run_id = new.id) then
      raise exception 'compute the results before publishing' using errcode = '55000';
    end if;
    new.published_by := app.current_user_id();
    new.published_at := now();
  end if;
  return new;
end $$;
