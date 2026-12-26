-- Checking a certificate or letter online. Every certificate the college issues and every letter
-- issued for an approved request gets a random check code, printed on the PDF with a QR code.
-- Anyone holding the paper (an employer, another college, a bank) can enter its number and code,
-- or scan the QR code, and see whether it is genuine: what it is, whom it was issued to, by which
-- institution and when, and whether it was cancelled. Nothing else from the record is shown,
-- and without the code a number alone reveals nothing.

alter table stu.certificates add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));
alter table wfl.letters add column verify_code text not null default upper(encode(public.gen_random_bytes(6), 'hex'));

create or replace function ops.verify_document(p_number text, p_code text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v jsonb;
begin
  if length(v_code) <> 12 then
    return null;
  end if;
  select jsonb_build_object('kind', 'certificate', 'number', c.number, 'title', c.title,
                            'issuedTo', concat_ws(' ', s.first_name, s.middle_name, s.last_name),
                            'institution', c.institution_name, 'issuedOn', c.issued_on,
                            'cancelled', c.cancelled_at is not null,
                            'cancelledOn', (c.cancelled_at at time zone i.timezone)::date)
    into v
    from stu.certificates c join stu.enrolments e on e.id = c.enrolment_id join stu.students s on s.id = e.student_id
    join org.institutions i on i.id = c.institution_id
   where c.number = btrim(p_number) and c.verify_code = v_code;
  if v is not null then
    return v;
  end if;
  select jsonb_build_object('kind', 'letter', 'number', l.number, 'title', l.title,
                            'issuedTo', coalesce((select concat_ws(' ', s.first_name, s.middle_name, s.last_name) from stu.students s
                                                   where s.user_id = q.requester_id and s.group_id = l.group_id limit 1), u.display_name),
                            'institution', l.institution_name, 'issuedOn', l.issued_on, 'cancelled', false, 'cancelledOn', null)
    into v
    from wfl.letters l join wfl.requests q on q.id = l.request_id join iam.users u on u.id = q.requester_id
   where l.number = btrim(p_number) and l.verify_code = v_code;
  return v;
end $$;
revoke execute on function ops.verify_document(text, text) from public;
grant execute on function ops.verify_document(text, text) to ucmaqs_app;

-- The student's own copy carries its check code too.
drop function portal.certificate(uuid, uuid);
create function portal.certificate(p_enrolment uuid, p_id uuid)
returns table (number text, title text, body text, signatory text, institution_name text, issued_on text, verify_code text)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform portal.assert_mine(p_enrolment);
  return query select c.number, c.title, c.body, c.signatory, c.institution_name, c.issued_on::text, c.verify_code from stu.certificates c
                where c.id = p_id and c.enrolment_id = p_enrolment and c.cancelled_at is null;
end $$;
revoke execute on function portal.certificate(uuid, uuid) from public;
grant execute on function portal.certificate(uuid, uuid) to ucmaqs_app;
