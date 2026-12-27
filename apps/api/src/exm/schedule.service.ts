import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { AttendanceService } from '../att/attendance.service';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { FileStore } from '../files/file-store';
import { pdfImage } from '../rpt/image';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { toPdf } from '../rpt/export';
import { verifyUrl } from '../wfl/letter-pdf';
import { hallTicketPdf } from './hall-ticket-pdf';

const M = 'exm.schedule.manage';
const R = 'exm.hall_ticket.release';
const LIVE = ['admitted', 'active'];

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time as HH:MM');
const sessionBase = z.strictObject({
  termId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9-]{2,16}$/, '2 to 16 letters, digits or hyphens'),
  name: z.string().trim().min(3).max(120),
  instructions: z.string().trim().max(3000).default(''),
  /** Withhold the hall ticket when attendance for the term falls short of the student's regulation. */
  withholdForAttendance: z.boolean().default(true),
  /** Withhold the hall ticket while fees are overdue. */
  withholdForDues: z.boolean().default(false),
  /** A session for a re-exam round: only students registered in the round write its papers. */
  reexamRoundId: uuid.nullable().default(null),
});
export const sessionFields = sessionBase.extend({ institutionId: uuid });
export const sessionUpdate = sessionBase;
export const paperFields = z
  .strictObject({
    subjectId: uuid,
    batchIds: z.array(uuid).min(1).max(50),
    examDate: date,
    startsAt: time,
    endsAt: time,
  })
  .refine((p) => p.endsAt > p.startsAt, { path: ['endsAt'], message: 'must be after the start' });
export const roomsPut = z.strictObject({
  rooms: z.array(z.strictObject({ roomId: uuid, seats: z.number().int().min(1).max(5000).nullable().default(null) })).max(200),
});
export const ticketDecision = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const dutyFields = z.strictObject({ examDate: date, startsAt: time, roomId: uuid, staffUserId: uuid });

const SESSION = `
  select s.id, s.version, s.institution_id as "institutionId", s.group_id as "groupId", s.term_id as "termId", t.label as "termLabel",
         s.code::text as code, s.name, s.instructions, s.withhold_for_attendance as "withholdForAttendance", s.withhold_for_dues as "withholdForDues",
         s.status, s.published_at as "publishedAt", s.reexam_round_id as "reexamRoundId",
         (select r.name from exm.reexam_rounds r where r.id = s.reexam_round_id) as "reexamRoundName",
         (select count(*)::int from exm.exam_papers p where p.session_id = s.id) as "paperCount",
         (select count(*)::int from exm.hall_tickets h where h.session_id = s.id and h.status = 'issued') as "issued",
         (select count(*)::int from exm.hall_tickets h where h.session_id = s.id and h.status = 'withheld') as "withheld"
    from exm.exam_sessions s join acad.academic_terms t on t.id = s.term_id`;

const TICKET = `
  select h.id, h.version, h.session_id as "sessionId", h.number, h.status, h.withheld_reason as "withheldReason",
         h.decided_reason as "decidedReason", du.display_name as "decidedByName",
         e.id as "enrolmentId", e.enrolment_no::text as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name,
         b.code::text as "batchCode", p.name as programme, s.institution_id as "institutionId", s.group_id as "groupId"
    from exm.hall_tickets h join exm.exam_sessions s on s.id = h.session_id
    join stu.enrolments e on e.id = h.enrolment_id join stu.students st on st.id = e.student_id
    join acad.batches b on b.id = e.batch_id join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
    left join iam.users du on du.id = h.decided_by`;

type Session = { id: string; version: number; institutionId: string; groupId: string; termId: string; code: string; name: string; instructions: string;
  withholdForAttendance: boolean; withholdForDues: boolean; status: 'draft' | 'published'; reexamRoundId: string | null };
type Sitting = { examDate: string; startsAt: string; endsAt: string; paperIds: string[] };

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
const conflict = (detail: string) => new Problem(409, 'conflict', 'Conflict', detail);

/** EXM-07: exam sessions, hall tickets, seating plans and invigilator duties. */
@Injectable()
export class ScheduleService {
  constructor(
    private readonly db: DbService,
    private readonly attendance: AttendanceService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ sessions and papers

  listSessions(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId);
      return { data: (await tx.query(`${SESSION} where s.institution_id = $1 order by s.created_at desc`, [institutionId])).rows };
    });
  }

  createSession(access: AccessContext, input: z.infer<typeof sessionFields>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      const { rows } = await tx.query(
        `insert into exm.exam_sessions (group_id, institution_id, term_id, code, name, instructions, withhold_for_attendance, withhold_for_dues, reexam_round_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $10, $9, $9) returning id`,
        [t.groupId, input.institutionId, input.termId, input.code, input.name, input.instructions, input.withholdForAttendance, input.withholdForDues, access.user.id,
          input.reexamRoundId],
      );
      return this.detail(tx, rows[0].id);
    });
  }

  getSession(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.session(tx, access, id);
      return this.detail(tx, id);
    });
  }

  updateSession(access: AccessContext, id: string, version: number, input: z.infer<typeof sessionUpdate>) {
    return this.run(access, async (tx) => {
      await this.session(tx, access, id);
      const u = await tx.query(
        `update exm.exam_sessions set term_id = $3, code = $4, name = $5, instructions = $6, withhold_for_attendance = $7, withhold_for_dues = $8, updated_by = $9,
                reexam_round_id = $10
          where id = $1 and version = $2`,
        [id, version, input.termId, input.code, input.name, input.instructions, input.withholdForAttendance, input.withholdForDues, access.user.id,
          input.reexamRoundId],
      );
      if (!u.rowCount) throw precondition();
      return this.detail(tx, id);
    });
  }

  /** Publishing fixes the papers and shows students their hall tickets. */
  publish(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      if (s.status === 'published') throw conflict('The session is already published');
      const u = await tx.query(`update exm.exam_sessions set status = 'published', published_at = now(), updated_by = $3 where id = $1 and version = $2`, [
        id,
        version,
        access.user.id,
      ]);
      if (!u.rowCount) throw precondition();
      return this.detail(tx, id);
    });
  }

  addPaper(access: AccessContext, sessionId: string, input: z.infer<typeof paperFields>) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      const { rows } = await tx.query(
        `insert into exm.exam_papers (group_id, institution_id, session_id, subject_id, exam_date, starts_at, ends_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [s.groupId, s.institutionId, sessionId, input.subjectId, input.examDate, input.startsAt, input.endsAt, access.user.id],
      );
      await this.setBatches(tx, rows[0].id, input.batchIds);
      return this.detail(tx, sessionId);
    });
  }

  updatePaper(access: AccessContext, sessionId: string, paperId: string, version: number, input: z.infer<typeof paperFields>) {
    return this.run(access, async (tx) => {
      await this.session(tx, access, sessionId);
      await tx.query('delete from exm.paper_batches where paper_id = $1', [paperId]);
      const u = await tx.query(
        `update exm.exam_papers set subject_id = $4, exam_date = $5, starts_at = $6, ends_at = $7, updated_by = $8
          where id = $1 and session_id = $2 and version = $3`,
        [paperId, sessionId, version, input.subjectId, input.examDate, input.startsAt, input.endsAt, access.user.id],
      );
      if (!u.rowCount) {
        if (!(await tx.query('select 1 from exm.exam_papers where id = $1 and session_id = $2', [paperId, sessionId])).rowCount) throw notFound('Paper');
        throw precondition();
      }
      await this.setBatches(tx, paperId, input.batchIds);
      return this.detail(tx, sessionId);
    });
  }

  removePaper(access: AccessContext, sessionId: string, paperId: string) {
    return this.run(access, async (tx) => {
      await this.session(tx, access, sessionId);
      const d = await tx.query('delete from exm.exam_papers where id = $1 and session_id = $2', [paperId, sessionId]);
      if (!d.rowCount) throw notFound('Paper');
      return this.detail(tx, sessionId);
    });
  }

  /** The rooms the session seats candidates in, each with the seats it offers. */
  putRooms(access: AccessContext, sessionId: string, input: z.infer<typeof roomsPut>) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      const keep = input.rooms.map((r) => r.roomId);
      if (new Set(keep).size !== keep.length) throw invalid('Each room once');
      const used = (
        await tx.query(
          `select distinct r.code::text as code from exm.seats x join exm.exam_papers p on p.id = x.paper_id join tt.rooms r on r.id = x.room_id
            where p.session_id = $1 and not (x.room_id = any ($2::uuid[]))`,
          [sessionId, keep],
        )
      ).rows.map((r) => r.code as string);
      if (used.length) throw conflict(`Candidates are seated in ${used.join(', ')}; plan the seating again after changing rooms, or keep those rooms`);
      const duty = (
        await tx.query(
          `select distinct r.code::text as code from exm.invigilations i join tt.rooms r on r.id = i.room_id where i.session_id = $1 and not (i.room_id = any ($2::uuid[]))`,
          [sessionId, keep],
        )
      ).rows.map((r) => r.code as string);
      if (duty.length) throw conflict(`Invigilators are on duty in ${duty.join(', ')}; take them off first`);
      await tx.query('delete from exm.session_rooms where session_id = $1 and not (room_id = any ($2::uuid[]))', [sessionId, keep]);
      for (const r of input.rooms) {
        const room = (await tx.query('select capacity from tt.rooms where id = $1 and institution_id = $2', [r.roomId, s.institutionId])).rows[0];
        if (!room) throw invalid('Choose rooms of this institution');
        const seats = r.seats ?? room.capacity;
        if (!seats) throw invalid('Give the number of seats for a room with no capacity set');
        const over = (await tx.query('select max(seat_no) as n from exm.seats x join exm.exam_papers p on p.id = x.paper_id where p.session_id = $1 and x.room_id = $2', [sessionId, r.roomId])).rows[0].n;
        if (over && over > seats) throw conflict('Seats already given out in that room go beyond the new number; plan the seating again first');
        await tx.query(
          `insert into exm.session_rooms (session_id, room_id, group_id, institution_id, seats) values ($1, $2, $3, $4, $5)
           on conflict (session_id, room_id) do update set seats = excluded.seats`,
          [sessionId, r.roomId, s.groupId, s.institutionId, seats],
        );
      }
      return this.detail(tx, sessionId);
    });
  }

  // ------------------------------------------------------------ hall tickets

  /**
   * Makes a hall ticket for every live enrolment of the session's batches and works out whether
   * it is withheld. Tickets the office released or withheld by hand are left as they are. Before
   * publishing, tickets of students no longer due to write are removed; after, none are.
   */
  generateTickets(access: AccessContext, sessionId: string) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      const candidates = (
        await tx.query(
          // A re-exam session's candidates are the students registered in its round, on the roll or not.
          `select distinct e.id, e.batch_id as "batchId", e.enrolment_no::text as "enrolmentNo"
             from exm.paper_batches b join exm.exam_papers p on p.id = b.paper_id join stu.enrolments e on e.batch_id = b.batch_id
            where p.session_id = $1
              and (case when $3::uuid is null then e.status = any ($2::stu.enrolment_status[]) and exm.is_candidate(p.id, e.id) else exm.is_candidate(p.id, e.id) end)
            order by 3`,
          [sessionId, LIVE, s.reexamRoundId],
        )
      ).rows as { id: string; batchId: string; enrolmentNo: string }[];
      if (!candidates.length) {
        throw conflict(s.reexamRoundId ? 'No students registered in the round write these papers' : 'No students are due to write: add papers with their batches first');
      }

      const reasons = new Map<string, string[]>();
      const add = (id: string, why: string) => reasons.set(id, [...(reasons.get(id) ?? []), why]);
      if (s.reexamRoundId) {
        // Fees for the round's papers must be paid; attendance does not apply.
        const unpaid = (
          await tx.query(
            `select a.enrolment_id as id, string_agg(i.number, ', ' order by i.number) as numbers
               from exm.reattempts a join fin.invoices i on i.id = a.invoice_id
              where a.round_id = $1 and a.status <> 'withdrawn' and not exm.fee_settled(a.invoice_id) and a.enrolment_id = any ($2::uuid[])
              group by 1`,
            [s.reexamRoundId, candidates.map((c) => c.id)],
          )
        ).rows;
        for (const u of unpaid) add(u.id, `Re-exam fees not paid (${u.numbers})`);
      } else if (s.withholdForAttendance) {
        for (const batchId of new Set(candidates.map((c) => c.batchId))) {
          const st = await this.attendance.standings(tx, access, s.termId, batchId, M);
          for (const x of st.students) {
            if (x.standing !== 'needs_condonation' && x.standing !== 'not_eligible') continue;
            const where = x.basis === 'per_subject' ? 'Attendance in a subject is' : 'Attendance is';
            add(x.enrolmentId, `${where} ${x.basisPercent}%, below the ${x.minimumPercent}% minimum${x.standing === 'needs_condonation' ? ' (can be condoned)' : ''}`);
          }
        }
      }
      if (s.withholdForDues) {
        const dues = (
          await tx.query(
            `select i.enrolment_id as id, sum(d.amount)::float8 as owed, min(d.since)::text as since
               from fin.invoices i join org.institutions o on o.id = i.institution_id
               cross join lateral fin.overdue(i.id, (now() at time zone o.timezone)::date) d
              where i.enrolment_id = any ($1::uuid[]) and i.status = 'issued' and d.amount > 0
              group by 1`,
            [candidates.map((c) => c.id)],
          )
        ).rows;
        for (const d of dues) add(d.id, `Fees of ${rupees(d.owed)} overdue since ${d.since}`);
      }

      const existing = new Map(
        (await tx.query('select id, enrolment_id, status, withheld_reason, decided_by from exm.hall_tickets where session_id = $1', [sessionId])).rows.map((r) => [
          r.enrolment_id as string,
          r,
        ]),
      );
      let next =
        ((await tx.query(`select max(substring(number from '(\\d+)$')::int) as n from exm.hall_tickets where session_id = $1`, [sessionId])).rows[0].n ?? 0) + 1;
      const out = { created: 0, changed: 0, removed: 0 };
      for (const c of candidates) {
        const why = reasons.get(c.id);
        const status = why ? 'withheld' : 'issued';
        const reason = why ? why.join('; ').slice(0, 500) : null;
        const cur = existing.get(c.id);
        existing.delete(c.id);
        if (!cur) {
          await tx.query(
            `insert into exm.hall_tickets (group_id, institution_id, session_id, enrolment_id, number, status, withheld_reason, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
            [s.groupId, s.institutionId, sessionId, c.id, `${s.code.toUpperCase()}-${String(next++).padStart(4, '0')}`, status, reason, access.user.id],
          );
          out.created++;
        } else if (!cur.decided_by && (cur.status !== status || cur.withheld_reason !== reason)) {
          await tx.query('update exm.hall_tickets set status = $2, withheld_reason = $3, updated_by = $4 where id = $1', [cur.id, status, reason, access.user.id]);
          if (status === 'withheld') await tx.query('delete from exm.seats where ticket_id = $1', [cur.id]);
          out.changed++;
        }
      }
      if (s.status === 'draft') {
        for (const cur of existing.values()) {
          await tx.query('delete from exm.hall_tickets where id = $1', [cur.id]);
          out.removed++;
        }
      }
      return { ...out, session: await this.detail(tx, sessionId) };
    });
  }

  listTickets(access: AccessContext, sessionId: string, status?: string) {
    return this.db.tx(access, async (tx) => {
      await this.session(tx, access, sessionId);
      const { rows } = await tx.query(`${TICKET} where h.session_id = $1 and ($2::exm.ticket_status is null or h.status = $2) order by h.number`, [
        sessionId,
        status ?? null,
      ]);
      return { data: rows };
    });
  }

  /** Releases a withheld ticket (say, attendance condoned) or withholds an issued one, with a reason. */
  decideTicket(access: AccessContext, ticketId: string, version: number, to: 'issued' | 'withheld', reason: string) {
    return this.run(access, async (tx) => {
      const t = (await tx.query(`${TICKET} where h.id = $1`, [ticketId])).rows[0];
      if (!t || !this.can(access, M, t) && !this.can(access, R, t)) throw notFound('Hall ticket');
      access.assert(R, this.target(t));
      if (t.status === to) throw conflict(to === 'issued' ? 'The hall ticket is already issued' : 'The hall ticket is already withheld');
      const u = await tx.query(
        `update exm.hall_tickets set status = $3, withheld_reason = $4, decided_by = $5, decided_reason = $6, updated_by = $5 where id = $1 and version = $2`,
        [ticketId, version, to, to === 'withheld' ? reason : null, access.user.id, reason],
      );
      if (!u.rowCount) throw precondition();
      if (to === 'withheld') await tx.query('delete from exm.seats where ticket_id = $1', [ticketId]);
      return (await tx.query(`${TICKET} where h.id = $1`, [ticketId])).rows[0];
    });
  }

  /** The office's copy of an issued hall ticket. */
  ticketPdf(access: AccessContext, ticketId: string) {
    return this.db.tx(access, async (tx) => {
      const t = (await tx.query(`${TICKET} where h.id = $1`, [ticketId])).rows[0];
      if (!t || !this.can(access, M, t)) throw notFound('Hall ticket');
      return this.renderTicket(tx, ticketId);
    });
  }

  /** The student's own hall ticket, once the session is published and the ticket issued. */
  myTicketPdf(access: AccessContext, enrolmentId: string, ticketId: string) {
    return this.mine(access, async (tx) => {
      const mine = (await tx.query('select ticket_id, ticket_status from portal.my_exam_sessions($1) where ticket_id = $2', [enrolmentId, ticketId])).rows[0];
      if (!mine) throw notFound('Hall ticket');
      if (mine.ticket_status !== 'issued') throw conflict('Your hall ticket is withheld; speak to the examination office');
      return this.renderTicket(tx, ticketId, { enrolmentId });
    });
  }

  myExams(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => {
      const { rows } = await tx.query(
        `select session_id as "sessionId", session_name as "sessionName", instructions, ticket_id as "ticketId", ticket_number as "ticketNumber",
                ticket_status as "ticketStatus", withheld_reason as "withheldReason", papers
           from portal.my_exam_sessions($1)`,
        [enrolmentId],
      );
      return { data: rows };
    });
  }

  // ------------------------------------------------------------ seating

  /**
   * Seats every sitting of the session again. Papers that overlap form one sitting; its
   * candidates are dealt into the session's rooms, room by room, taking one candidate from each
   * paper in turn so neighbours write different papers wherever the numbers allow.
   */
  planSeating(access: AccessContext, sessionId: string) {
    return this.run(access, async (tx) => {
      await this.session(tx, access, sessionId);
      const rooms = (
        await tx.query(
          `select r.id, r.code::text as code, sr.seats from exm.session_rooms sr join tt.rooms r on r.id = sr.room_id where sr.session_id = $1 order by r.code`,
          [sessionId],
        )
      ).rows as { id: string; code: string; seats: number }[];
      if (!rooms.length) throw conflict('Choose the rooms for this session first');
      const capacity = rooms.reduce((n, r) => n + r.seats, 0);
      await tx.query('delete from exm.seats x using exm.exam_papers p where p.id = x.paper_id and p.session_id = $1', [sessionId]);
      const sittings = await this.sittings(tx, sessionId);
      const summary: { examDate: string; startsAt: string; candidates: number; rooms: number }[] = [];
      for (const sit of sittings) {
        const queues: { paperId: string; tickets: string[] }[] = [];
        for (const paperId of sit.paperIds) {
          const tickets = (
            await tx.query(
              `select h.id from exm.hall_tickets h join stu.enrolments e on e.id = h.enrolment_id
                where h.session_id = $1 and h.status = 'issued' and exm.is_candidate($2, e.id)
                order by e.enrolment_no`,
              [sessionId, paperId],
            )
          ).rows.map((r) => r.id as string);
          if (tickets.length) queues.push({ paperId, tickets });
        }
        const total = queues.reduce((n, q) => n + q.tickets.length, 0);
        if (total > capacity) {
          throw conflict(`The sitting on ${sit.examDate} at ${sit.startsAt} has ${total} candidates but the rooms hold ${capacity}; add rooms or seats`);
        }
        queues.sort((a, b) => b.tickets.length - a.tickets.length);
        const order: { paperId: string; ticketId: string }[] = [];
        while (queues.some((q) => q.tickets.length)) {
          for (const q of queues) {
            const t = q.tickets.shift();
            if (t) order.push({ paperId: q.paperId, ticketId: t });
          }
        }
        const rows: { paperId: string; ticketId: string; roomId: string; seat: number }[] = [];
        let i = 0;
        let used = 0;
        for (const room of rooms) {
          if (i >= order.length) break;
          used++;
          for (let seat = 1; seat <= room.seats && i < order.length; seat++, i++) rows.push({ ...order[i], roomId: room.id, seat });
        }
        if (rows.length) {
          await tx.query(
            `insert into exm.seats (group_id, institution_id, paper_id, ticket_id, room_id, seat_no, created_by)
             select '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', p, t, r, n, $5
               from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::int[]) as x(p, t, r, n)`,
            [rows.map((r) => r.paperId), rows.map((r) => r.ticketId), rows.map((r) => r.roomId), rows.map((r) => r.seat), access.user.id],
          );
        }
        summary.push({ examDate: sit.examDate, startsAt: sit.startsAt, candidates: total, rooms: used });
      }
      return { sittings: summary };
    });
  }

  seating(access: AccessContext, sessionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.session(tx, access, sessionId);
      return { data: await this.seatRows(tx, sessionId) };
    });
  }

  seatingPdf(access: AccessContext, sessionId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      const rows = await this.seatRows(tx, sessionId);
      return {
        filename: `seating-${s.code}.pdf`,
        content: toPdf({
          title: `Seating plan: ${s.name}`,
          subtitle: [`${rows.length} seats given out`],
          columns: [
            { key: 'examDate', label: 'Date', type: 'date' },
            { key: 'time', label: 'Time', type: 'text' },
            { key: 'room', label: 'Room', type: 'text' },
            { key: 'seat', label: 'Seat', type: 'number' },
            { key: 'ticketNumber', label: 'Hall ticket', type: 'text' },
            { key: 'enrolmentNo', label: 'Enrolment no.', type: 'text' },
            { key: 'subject', label: 'Paper', type: 'text' },
          ],
          rows: rows.map((r) => ({ ...r, time: `${r.startsAt} to ${r.endsAt}`, subject: `${r.subjectCode} ${r.subjectName}` })),
        }),
      };
    });
  }

  // ------------------------------------------------------------ invigilation

  staff(access: AccessContext, sessionId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      return { data: (await tx.query('select id, name from wfl.staff_of($1)', [s.institutionId])).rows };
    });
  }

  duties(access: AccessContext, sessionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.session(tx, access, sessionId);
      return { data: await this.dutyRows(tx, 'i.session_id = $1', [sessionId]) };
    });
  }

  addDuty(access: AccessContext, sessionId: string, input: z.infer<typeof dutyFields>) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      await tx.query(
        `insert into exm.invigilations (group_id, institution_id, session_id, exam_date, starts_at, room_id, staff_user_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [s.groupId, s.institutionId, sessionId, input.examDate, input.startsAt, input.roomId, input.staffUserId, access.user.id],
      );
      return { data: await this.dutyRows(tx, 'i.session_id = $1', [sessionId]) };
    });
  }

  removeDuty(access: AccessContext, sessionId: string, dutyId: string) {
    return this.run(access, async (tx) => {
      await this.session(tx, access, sessionId);
      const d = await tx.query('delete from exm.invigilations where id = $1 and session_id = $2', [dutyId, sessionId]);
      if (!d.rowCount) throw notFound('Duty');
      return { data: await this.dutyRows(tx, 'i.session_id = $1', [sessionId]) };
    });
  }

  dutiesPdf(access: AccessContext, sessionId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.session(tx, access, sessionId);
      const rows = await this.dutyRows(tx, 'i.session_id = $1', [sessionId]);
      return {
        filename: `invigilation-${s.code}.pdf`,
        content: toPdf({
          title: `Invigilator duties: ${s.name}`,
          subtitle: [`${rows.length} duties`],
          columns: [
            { key: 'examDate', label: 'Date', type: 'date' },
            { key: 'time', label: 'Time', type: 'text' },
            { key: 'room', label: 'Room', type: 'text' },
            { key: 'staffName', label: 'Invigilator', type: 'text' },
            { key: 'candidates', label: 'Candidates', type: 'number' },
          ],
          rows: rows.map((r) => ({ ...r, time: `${r.startsAt} to ${r.endsAt}` })),
        }),
      };
    });
  }

  /** The signed-in person's own invigilation duties from today on. */
  myDuties(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({
      data: await this.dutyRows(tx, `i.staff_user_id = $1 and s.status = 'published'
          and i.exam_date >= (select (now() at time zone o.timezone)::date from org.institutions o where o.id = i.institution_id)`, [access.user.id]),
    }));
  }

  // ------------------------------------------------------------ helpers

  private async dutyRows(tx: Tx, where: string, params: unknown[]) {
    const { rows } = await tx.query(
      `select i.id, i.session_id as "sessionId", s.name as "sessionName", i.exam_date::text as "examDate", to_char(i.starts_at, 'HH24:MI') as "startsAt",
              (select to_char(max(p.ends_at), 'HH24:MI') from exm.exam_papers p where p.session_id = i.session_id and p.exam_date = i.exam_date and p.starts_at = i.starts_at) as "endsAt",
              r.id as "roomId", r.code::text as room, r.name as "roomName", i.staff_user_id as "staffUserId", u.display_name as "staffName",
              (select count(*)::int from exm.seats x join exm.exam_papers p on p.id = x.paper_id
                where x.room_id = i.room_id and p.session_id = i.session_id and p.exam_date = i.exam_date and p.starts_at = i.starts_at) as candidates
         from exm.invigilations i join exm.exam_sessions s on s.id = i.session_id join tt.rooms r on r.id = i.room_id join iam.users u on u.id = i.staff_user_id
        where ${where}
        order by i.exam_date, i.starts_at, r.code, u.display_name`,
      params,
    );
    return rows as { examDate: string; startsAt: string; endsAt: string; room: string; staffName: string; candidates: number }[];
  }

  private async seatRows(tx: Tx, sessionId: string) {
    const { rows } = await tx.query(
      `select p.exam_date::text as "examDate", to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt",
              r.code::text as room, x.seat_no as seat, h.number as "ticketNumber", e.enrolment_no::text as "enrolmentNo",
              sub.code::text as "subjectCode", sub.name as "subjectName"
         from exm.seats x join exm.exam_papers p on p.id = x.paper_id join tt.rooms r on r.id = x.room_id
         join exm.hall_tickets h on h.id = x.ticket_id join stu.enrolments e on e.id = h.enrolment_id join acad.subjects sub on sub.id = p.subject_id
        where p.session_id = $1
        order by p.exam_date, p.starts_at, r.code, x.seat_no`,
      [sessionId],
    );
    return rows as { examDate: string; startsAt: string; endsAt: string; room: string; seat: number; ticketNumber: string; enrolmentNo: string; subjectCode: string; subjectName: string }[];
  }

  /** Papers grouped into sittings: those on the same day whose times overlap sit together. */
  private async sittings(tx: Tx, sessionId: string): Promise<Sitting[]> {
    const papers = (
      await tx.query(
        `select id, exam_date::text as d, to_char(starts_at, 'HH24:MI') as s, to_char(ends_at, 'HH24:MI') as e from exm.exam_papers where session_id = $1 order by exam_date, starts_at`,
        [sessionId],
      )
    ).rows as { id: string; d: string; s: string; e: string }[];
    const out: Sitting[] = [];
    for (const p of papers) {
      const last = out[out.length - 1];
      if (last && last.examDate === p.d && p.s < last.endsAt) {
        last.paperIds.push(p.id);
        if (p.e > last.endsAt) last.endsAt = p.e;
      } else {
        out.push({ examDate: p.d, startsAt: p.s, endsAt: p.e, paperIds: [p.id] });
      }
    }
    return out;
  }

  private async renderTicket(tx: Tx, ticketId: string, own?: { enrolmentId: string }) {
    const row = own
      ? (
          await tx.query(
            `select number, session_name as "sessionName", instructions, institution_name as "institutionName", name, enrolment_no as "enrolmentNo",
                    programme, batch, papers, verify_code as "verifyCode" from portal.my_hall_ticket($1, $2)`,
            [own.enrolmentId, ticketId],
          )
        ).rows[0]
      : (
          await tx.query(
            `select h.number, h.status, h.verify_code as "verifyCode", s.name as "sessionName", s.instructions, i.name as "institutionName",
                    concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name, e.enrolment_no::text as "enrolmentNo", p.name as programme, b.code::text as batch,
                    (select coalesce(jsonb_agg(jsonb_build_object('date', q.exam_date, 'startsAt', to_char(q.starts_at, 'HH24:MI'), 'endsAt', to_char(q.ends_at, 'HH24:MI'),
                              'subjectCode', sub.code, 'subjectName', sub.name, 'room', r.code, 'seat', x.seat_no) order by q.exam_date, q.starts_at), '[]')
                       from exm.exam_papers q join acad.subjects sub on sub.id = q.subject_id
                       left join exm.seats x on x.paper_id = q.id and x.ticket_id = h.id left join tt.rooms r on r.id = x.room_id
                      where q.session_id = h.session_id and exm.is_candidate(q.id, e.id)) as papers
               from exm.hall_tickets h join exm.exam_sessions s on s.id = h.session_id join org.institutions i on i.id = s.institution_id
               join stu.enrolments e on e.id = h.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
               join acad.programme_versions pv on pv.id = e.programme_version_id join acad.programmes p on p.id = pv.programme_id
              where h.id = $1`,
            [ticketId],
          )
        ).rows[0];
    if (!row) throw notFound('Hall ticket');
    if (row.status === 'withheld') throw conflict('The hall ticket is withheld');
    // The student's verified photo, when the college keeps one; a file we cannot draw is left out.
    const pic = (await tx.query('select storage_key as key from exm.ticket_photo($1)', [ticketId])).rows[0];
    const photo = pic ? pdfImage(await this.store.read(pic.key)) : null;
    type P = { date: string; startsAt: string; endsAt: string; subjectCode: string; subjectName: string; room: string | null; seat: number | null };
    return {
      filename: `hall-ticket-${row.number}.pdf`,
      content: hallTicketPdf({
        institutionName: row.institutionName,
        sessionName: row.sessionName,
        number: row.number,
        instructions: row.instructions,
        name: row.name,
        enrolmentNo: row.enrolmentNo,
        programme: row.programme,
        batch: row.batch,
        verify: { url: verifyUrl(this.config.WEB_BASE_URL, row.number, row.verifyCode), code: row.verifyCode },
        photo,
        papers: ((row.papers ?? []) as P[]).map((p) => ({ ...p, date: String(p.date).slice(0, 10), room: p.room ?? null, seat: p.seat ?? null })),
      }),
    };
  }

  private async setBatches(tx: Tx, paperId: string, batchIds: string[]) {
    for (const b of new Set(batchIds)) {
      await tx.query(`insert into exm.paper_batches (paper_id, batch_id, group_id, institution_id) values ($1, $2, '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000')`, [paperId, b]);
    }
  }

  private async detail(tx: Tx, id: string) {
    const s = (await tx.query(`${SESSION} where s.id = $1`, [id])).rows[0];
    if (!s) throw notFound('Exam session');
    const papers = (
      await tx.query(
        `select p.id, p.version, p.subject_id as "subjectId", sub.code::text as "subjectCode", sub.name as "subjectName", p.exam_date::text as "examDate",
                to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt",
                coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'code', b.code) order by b.code) filter (where b.id is not null), '[]') as batches,
                (select count(*)::int from exm.hall_tickets h join stu.enrolments e on e.id = h.enrolment_id
                  where h.session_id = p.session_id and h.status = 'issued' and exm.is_candidate(p.id, e.id)) as candidates,
                (select count(*)::int from exm.seats x where x.paper_id = p.id) as seated
           from exm.exam_papers p join acad.subjects sub on sub.id = p.subject_id
           left join exm.paper_batches pb on pb.paper_id = p.id left join acad.batches b on b.id = pb.batch_id
          where p.session_id = $1
          group by p.id, sub.code, sub.name order by p.exam_date, p.starts_at, sub.code`,
        [id],
      )
    ).rows;
    const rooms = (
      await tx.query(
        `select r.id as "roomId", r.code::text as code, r.name, sr.seats from exm.session_rooms sr join tt.rooms r on r.id = sr.room_id where sr.session_id = $1 order by r.code`,
        [id],
      )
    ).rows;
    const sittings = (await this.sittings(tx, id)).map(({ paperIds, ...x }) => ({ ...x, papers: paperIds.length }));
    return { ...s, papers, rooms, sittings };
  }

  private target(row: { groupId: string; institutionId: string }): Target {
    return { groupId: row.groupId, institutionId: row.institutionId };
  }

  private can(access: AccessContext, perm: string, row: { groupId: string; institutionId: string }) {
    return access.hasInInstitution(perm, row.groupId, row.institutionId);
  }

  private async session(tx: Tx, access: AccessContext, id: string): Promise<Session> {
    const s = (
      await tx.query(
        `select id, version, institution_id as "institutionId", group_id as "groupId", term_id as "termId", code::text as code, name, instructions,
                withhold_for_attendance as "withholdForAttendance", withhold_for_dues as "withholdForDues", status, reexam_round_id as "reexamRoundId"
           from exm.exam_sessions where id = $1`,
        [id],
      )
    ).rows[0] as Session | undefined;
    if (!s || !this.can(access, M, s)) throw notFound('Exam session');
    return s;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0] || !access.hasInInstitution(M, rows[0].group_id, institutionId)) throw notFound('Institution');
    return { groupId: rows[0].group_id as string, institutionId };
  }

  /** The student's own records; another student's enrolment is simply not found. */
  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        if ((e as { code?: string }).code === 'P0002') throw notFound('Enrolment');
        throw e;
      }
    });
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
        if (code === '22023') throw invalid(nice);
        if (code === '23505') {
          const c = (e as { constraint?: string }).constraint ?? '';
          if (c.includes('code')) throw conflict('That code is already used in this institution');
          if (c.includes('subject')) throw conflict('That subject already has a paper in this session');
          if (c.includes('invigilations')) throw conflict('That invigilator is already on duty in that room');
          throw conflict('That is already there');
        }
        throw e;
      }
    });
  }
}
