-- EWS: students seeing their own flags.
--
-- A rule may carry a message for the student, in the college's own words. Flags of such a rule are
-- shown to the student on the portal while they are live, with what was measured and who their
-- mentor is, and the student is told when one is raised. Flags of a rule without a message stay
-- with staff, as before. Staff notes and interventions are never shown to the student.

alter table ews.rules add column student_message text check (student_message is null or length(student_message) between 10 and 1000);

insert into ntf.event_types (kind, label, recipients, can_opt_out) values
  ('ews.student', 'Early warning shown to the student', 'The student', true);

create or replace function ews.tell_student() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_message text;
begin
  select student_message into v_message from ews.rules where id = new.rule_id;
  if v_message is not null then
    perform ntf.send(array[ntf.enrolment_user(new.enrolment_id)], new.group_id, new.institution_id, 'ews.student',
                     'A note from your college', v_message || ' (' || new.detail || ')', '/portal', new.id);
  end if;
  return null;
end $$;
create trigger tell_student after insert on ews.flags for each row execute function ews.tell_student();

-- The student's live flags of rules shown to students.
create or replace function portal.my_flags(p_enrolment uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', f.id, 'message', r.student_message, 'detail', f.detail, 'raisedAt', f.raised_at,
             'mentor', (select u.display_name from ews.mentors m join iam.users u on u.id = m.mentor_user_id where m.enrolment_id = f.enrolment_id))
           order by f.raised_at desc)
      from ews.flags f join ews.rules r on r.id = f.rule_id
     where f.enrolment_id = p_enrolment and f.status in ('open', 'in_progress') and r.student_message is not null), '[]');
end $$;
revoke execute on function portal.my_flags(uuid) from public;
grant execute on function portal.my_flags(uuid) to ucmaqs_app;
