-- EXM: the student's photo on hall tickets. A college marks one of its document types as the
-- student's photo (a photograph students upload, say). Once the office has verified a student's
-- photo, every hall ticket printed for them shows it beside their details, so an invigilator
-- can match the candidate to the ticket. A photo that has expired, or is waiting or turned down,
-- is not printed.

alter table stu.document_types add column photo boolean not null default false;
create unique index document_types_one_photo on stu.document_types (institution_id) where photo;
grant insert (photo), update (photo) on stu.document_types to ucmaqs_app;

-- The verified photo for a hall ticket's student, if the college keeps one. Callers have already
-- checked that the user may see the ticket.
create or replace function exm.ticket_photo(p_ticket uuid) returns table (storage_key text, media_type text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select d.storage_key, d.media_type
    from exm.hall_tickets h join stu.enrolments e on e.id = h.enrolment_id
    join stu.document_types t on t.institution_id = h.institution_id and t.photo and t.active
    join stu.student_documents d on d.type_id = t.id and d.student_id = e.student_id and d.status = 'accepted'
   where h.id = p_ticket and (d.valid_until is null or d.valid_until >= stu.today_at(h.institution_id))
   order by d.created_at desc limit 1
$$;
revoke execute on function exm.ticket_photo(uuid) from public;
grant execute on function exm.ticket_photo(uuid) to ucmaqs_app;
