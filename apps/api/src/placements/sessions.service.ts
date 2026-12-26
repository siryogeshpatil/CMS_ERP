import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

const sessionShape = {
  kind: z.enum(['talk', 'training']),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(5000),
  employerId: uuid.nullable(),
  batchIds: z.array(uuid).min(1).max(50),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  venue: z.string().trim().min(2).max(200).nullable(),
  onlineUrl: z.url({ protocol: /^https$/ }).max(500).nullable(),
  capacity: z.number().int().min(1).max(5000).nullable(),
};
export const sessionFields = z.strictObject({
  institutionId: uuid,
  ...sessionShape,
  description: sessionShape.description.default(''),
  employerId: sessionShape.employerId.default(null),
  venue: sessionShape.venue.default(null),
  onlineUrl: sessionShape.onlineUrl.default(null),
  capacity: sessionShape.capacity.default(null),
});
export const sessionUpdate = z.strictObject(Object.fromEntries(Object.entries(sessionShape).map(([k, v]) => [k, v.optional()])) as {
  [K in keyof typeof sessionShape]: z.ZodOptional<(typeof sessionShape)[K]>;
});
export const sessionQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['draft', 'published', 'cancelled']).optional(),
  kind: z.enum(['talk', 'training']).optional(),
});
export const attendancePost = z.strictObject({
  marks: z.array(z.strictObject({ enrolmentId: uuid, attended: z.boolean() })).min(1).max(5000),
});

type Row = Record<string, unknown>;
type Fields = z.infer<typeof sessionFields>;
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });

const SESSION = `
  select s.id, s.version, s.group_id as "groupId", s.institution_id as "institutionId", s.kind, s.title, s.description, s.employer_id as "employerId",
         m.name as employer, s.batch_ids as "batchIds",
         (select coalesce(array_agg(b.code::text order by b.code), '{}') from acad.batches b where b.id = any (s.batch_ids)) as "batchCodes",
         s.starts_at as "startsAt", s.ends_at as "endsAt", s.venue, s.online_url as "onlineUrl", s.capacity, s.status, s.published_at as "publishedAt",
         s.cancel_reason as "cancelReason", plc.session_taken(s.id) as registered,
         (select count(*)::int from plc.session_registrations r where r.session_id = s.id and r.cancelled_at is null and r.attended) as attended
    from plc.sessions s left join plc.employers m on m.id = s.employer_id`;

/** PLC-01: pre-placement talks and placement training, with registration on the portal and attendance. */
@Injectable()
export class PlacementSessionsService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof sessionQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${SESSION} where ($1::uuid is null or s.institution_id = $1) and ($2::plc.session_status is null or s.status = $2)
            and ($3::plc.session_kind is null or s.kind = $3)
          order by (s.status = 'cancelled' or s.ends_at < now()), case when s.ends_at < now() then null else s.starts_at end, s.starts_at desc`,
        [q.institutionId ?? null, q.status ?? null, q.kind ?? null],
      );
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  create(access: AccessContext, input: Fields) {
    this.check(input);
    return this.run(access, async (tx) => {
      const { rows: g } = await tx.query('select group_id from org.institutions where id = $1', [input.institutionId]);
      if (!g[0]) throw notFound('Institution');
      access.assert('plc.drive.manage', { groupId: g[0].group_id, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into plc.sessions (group_id, institution_id, kind, title, description, employer_id, batch_ids, starts_at, ends_at, venue, online_url, capacity,
                                   created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning id`,
        [g[0].group_id, input.institutionId, input.kind, input.title, input.description, input.employerId, input.batchIds, input.startsAt, input.endsAt,
          input.venue, input.onlineUrl, input.capacity, access.user.id],
      );
      return this.detail(tx, access, rows[0].id);
    });
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof sessionUpdate>) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      access.assert('plc.drive.manage', target(s));
      const v = { ...s, ...input } as unknown as Fields;
      if (v.kind === 'training') v.employerId = null;
      this.check(v);
      if (s.status === 'published' && input.capacity != null && input.capacity < (s.registered as number)) {
        throw invalid(`${s.registered} students have already registered`);
      }
      const r = await tx.query(
        `update plc.sessions set kind = $3, title = $4, description = $5, employer_id = $6, batch_ids = $7, starts_at = $8, ends_at = $9, venue = $10,
                online_url = $11, capacity = $12, updated_by = $13
          where id = $1 and version = $2`,
        [id, version, v.kind, v.title, v.description, v.employerId, v.batchIds, v.startsAt, v.endsAt, v.venue, v.onlineUrl, v.capacity, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      access.assert('plc.drive.manage', target(s));
      const r = await tx.query('delete from plc.sessions where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  publish(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      access.assert('plc.drive.manage', target(s));
      const n = (await tx.query('select plc.publish_session($1, $2) as n', [id, version])).rows[0].n;
      if (n === null) throw precondition();
      return { notified: n, session: await this.detail(tx, access, id) };
    });
  }

  cancel(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      access.assert('plc.drive.manage', target(s));
      if (!(await tx.query('select plc.cancel_session($1, $2, $3) as ok', [id, version, reason])).rows[0].ok) throw precondition();
      return this.detail(tx, access, id);
    });
  }

  markAttendance(access: AccessContext, id: string, marks: z.infer<typeof attendancePost>['marks']) {
    return this.run(access, async (tx) => {
      const s = await this.session(tx, access, id);
      access.assert('plc.drive.manage', target(s));
      await tx.query('select plc.mark_session_attendance($1, $2::jsonb)', [id, JSON.stringify(marks)]);
      return this.detail(tx, access, id);
    });
  }

  // ------------------------------------------------------------ the student

  mine(access: AccessContext, enrolmentId: string) {
    return this.run(access, async (tx) => ({ data: (await tx.query('select portal.my_sessions($1) as x', [enrolmentId])).rows[0].x }));
  }

  register(access: AccessContext, enrolmentId: string, sessionId: string) {
    return this.run(access, async (tx) => {
      await tx.query('select portal.session_register($1, $2)', [enrolmentId, sessionId]);
      return { data: (await tx.query('select portal.my_sessions($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  unregister(access: AccessContext, enrolmentId: string, sessionId: string) {
    return this.run(access, async (tx) => {
      await tx.query('select portal.session_cancel($1, $2)', [enrolmentId, sessionId]);
      return { data: (await tx.query('select portal.my_sessions($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  // ------------------------------------------------------------ helpers

  private check(v: Pick<Fields, 'kind' | 'employerId' | 'startsAt' | 'endsAt' | 'venue' | 'onlineUrl'>) {
    if (new Date(v.endsAt) <= new Date(v.startsAt)) throw invalid('The end must be after the start');
    if (!v.venue && !v.onlineUrl) throw invalid('Give a venue, an online link, or both');
    if (v.kind === 'training' && v.employerId) throw invalid('Only a pre-placement talk names a company');
  }

  private canView(access: AccessContext, r: Row) {
    const t = target(r);
    return access.has('plc.drive.view', t) || access.has('plc.drive.manage', t) || access.has('plc.selection.manage', t);
  }

  private async session(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${SESSION} where s.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Session');
    return rows[0] as Row & { version: number };
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const s = await this.session(tx, access, id);
    s.registrations = (
      await tx.query(
        `select r.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
                b.code as "batchCode", r.registered_at as "registeredAt", r.attended
           from plc.session_registrations r join stu.enrolments e on e.id = r.enrolment_id join stu.students st on st.id = e.student_id
           join acad.batches b on b.id = e.batch_id
          where r.session_id = $1 and r.cancelled_at is null order by e.enrolment_no`,
        [id],
      )
    ).rows;
    return s;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('registration') ? 'Registration' : msg.startsWith('employer') ? 'Employer' : 'Session');
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
