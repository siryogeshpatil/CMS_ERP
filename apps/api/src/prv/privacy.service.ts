import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const HANDLE = 'prv.request.handle';
const BREACH = 'prv.breach.manage';
const VIEW = 'prv.record.view';
export const ERASABLE = ['aadhaar', 'abc_id', 'mobile', 'email', 'guardian_contacts', 'education'] as const;
const KINDS = ['access', 'correction', 'erasure', 'nomination', 'grievance'] as const;
const at = z.string().datetime({ offset: true });

export const settingsPut = z.strictObject({
  institutionId: uuid,
  officerName: z.string().trim().min(2).max(120),
  officerEmail: z.string().trim().email().max(254),
  officerPhone: z.string().trim().regex(/^\+?[0-9]{10,15}$/, '10 to 15 digits, optional +').nullable().default(null),
  responseDays: z.number().int().min(1).max(90),
  noticeUrl: z.string().trim().url().startsWith('https://', 'must start with https://').max(500).nullable().default(null),
});
export const requestQuery = z.object({
  institutionId: uuid,
  status: z.enum(['open', 'completed', 'rejected']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
});
export const decidePost = z
  .strictObject({
    status: z.enum(['completed', 'rejected']),
    resolution: z.string().trim().min(5).max(5000),
    erase: z.array(z.enum(ERASABLE)).max(ERASABLE.length).default([]),
  })
  .refine((d) => d.status === 'completed' || d.erase.length === 0, { path: ['erase'], message: 'nothing is erased when a request is declined' });
export const myRequestPost = z.strictObject({ kind: z.enum(KINDS), details: z.string().trim().min(10).max(5000) });
/** Leave a field out to keep it; send an empty string to have it removed. */
export const myContactPost = z.strictObject({
  mobile: z.string().max(20).optional(),
  email: z.string().max(200).optional(),
  guardians: z.array(z.strictObject({ id: uuid, mobile: z.string().max(20).optional(), email: z.string().max(200).optional() })).max(10).default([]),
  note: z.string().trim().max(500).default(''),
});

const breachBase = {
  title: z.string().trim().min(5).max(200),
  description: z.string().trim().min(10).max(5000),
  discoveredAt: at,
  occurredFrom: at.nullable().default(null),
  occurredTo: at.nullable().default(null),
  dataCategories: z.array(z.string().trim().min(2).max(60)).min(1).max(20),
  affectedCount: z.number().int().min(0).max(100_000_000).nullable().default(null),
  severity: z.enum(['low', 'medium', 'high']),
  actionsTaken: z.string().trim().max(5000).default(''),
};
export const breachCreate = z.strictObject({ institutionId: uuid, ...breachBase });
export const breachUpdate = z.strictObject({
  ...breachBase,
  status: z.enum(['open', 'contained', 'closed']),
  boardNotifiedAt: at.nullable().default(null),
  principalsNotifiedAt: at.nullable().default(null),
});
export const breachQuery = z.object({ institutionId: uuid });

const REQUEST = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", r.kind, r.details, r.status, r.due_at as "dueAt",
         r.status = 'open' and r.due_at < now() as overdue, r.resolution, r.erased, r.created_at as "createdAt", r.decided_at as "decidedAt",
         du.display_name as "decidedByName",
         case when r.staff_id is not null then 'staff' when r.application_id is not null then 'applicant' else 'student' end as "subject",
         r.student_id as "studentId", s.student_no as "studentNo",
         case when r.staff_id is not null then su.display_name::text
              when r.application_id is not null then concat_ws(' ', ap.first_name, ap.middle_name, ap.last_name)
              else concat_ws(' ', s.first_name, s.middle_name, s.last_name) end as "studentName", e.enrolment_no as "enrolmentNo",
         r.application_id as "applicationId", ap.application_no::text as "applicationNo",
         r.staff_id as "staffId", st.employee_code::text as "employeeCode", st.designation,
         cc.changes as "contactChanges", cc.applied_at as "contactAppliedAt"
    from prv.requests r left join prv.contact_corrections cc on cc.request_id = r.id
    left join stu.students s on s.id = r.student_id left join stu.enrolments e on e.id = r.enrolment_id
    left join hrm.staff st on st.id = r.staff_id left join iam.users su on su.id = st.user_id
    left join adm.applications ap on ap.id = r.application_id
    left join iam.users du on du.id = r.decided_by`;

const BREACH_ROW = `
  select b.id, b.version, b.group_id as "groupId", b.institution_id as "institutionId", b.title, b.description,
         b.discovered_at as "discoveredAt", b.occurred_from as "occurredFrom", b.occurred_to as "occurredTo",
         b.data_categories as "dataCategories", b.affected_count as "affectedCount", b.severity, b.status, b.actions_taken as "actionsTaken",
         b.board_notified_at as "boardNotifiedAt", b.principals_notified_at as "principalsNotifiedAt", b.closed_at as "closedAt",
         b.discovered_at + interval '72 hours' as "boardDueAt",
         b.board_notified_at is null and now() > b.discovered_at + interval '72 hours' as "boardOverdue",
         b.created_at as "createdAt", u.display_name as "recordedBy"
    from prv.breaches b left join iam.users u on u.id = b.created_by`;

type Row = Record<string, unknown> & { id: string; version: number; groupId: string; institutionId: string };
const target = (r: { groupId: string; institutionId: string }): Target => ({ groupId: r.groupId, institutionId: r.institutionId });

@Injectable()
export class PrivacyService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ settings

  settings(access: AccessContext, institutionId: string) {
    return this.run(access, (tx) => this.settingsIn(tx, access, institutionId));
  }

  private async settingsIn(tx: Tx, access: AccessContext, institutionId: string) {
    {
      const t = await this.institution(tx, institutionId);
      if (!access.has(HANDLE, t) && !access.has(VIEW, t)) throw notFound('Institution');
      const { rows } = await tx.query(
        `select version, officer_name as "officerName", officer_email as "officerEmail", officer_phone as "officerPhone",
                response_days as "responseDays", notice_url as "noticeUrl" from prv.settings where institution_id = $1`,
        [institutionId],
      );
      return { settings: rows[0] ?? null, canManage: access.has(HANDLE, t) };
    }
  }

  putSettings(access: AccessContext, input: z.infer<typeof settingsPut>, version: number | null) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, input.institutionId);
      access.assert(HANDLE, t);
      const values = [input.officerName, input.officerEmail, input.officerPhone, input.responseDays, input.noticeUrl, access.user.id];
      if (version === null) {
        await tx.query(
          `insert into prv.settings (institution_id, group_id, officer_name, officer_email, officer_phone, response_days, notice_url, created_by, updated_by)
           values ($7, $8, $1, $2, $3, $4, $5, $6, $6)`,
          [...values, input.institutionId, t.groupId],
        );
      } else {
        const r = await tx.query(
          `update prv.settings set officer_name = $1, officer_email = $2, officer_phone = $3, response_days = $4, notice_url = $5, updated_by = $6
            where institution_id = $7 and version = $8`,
          [...values, input.institutionId, version],
        );
        if (r.rowCount !== 1) throw precondition();
      }
      return (await this.settingsIn(tx, access, input.institutionId)).settings;
    });
  }

  // ------------------------------------------------------------ requests (staff)

  listRequests(access: AccessContext, q: z.infer<typeof requestQuery>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, q.institutionId);
      if (!access.has(HANDLE, t) && !access.has(VIEW, t)) throw notFound('Institution');
      const { rows } = await tx.query(
        `${REQUEST} where r.institution_id = $1 and ($2::text is null or r.status::text = $2)
            and ($3::boolean is null or (r.status = 'open' and r.due_at < now()) = $3)
          order by r.status = 'open' desc, r.due_at, r.created_at desc limit 500`,
        [q.institutionId, q.status ?? null, q.overdue === undefined ? null : q.overdue === 'true'],
      );
      return { data: rows };
    });
  }

  getRequest(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      const r = await this.request(tx, access, id);
      return { ...r, canDecide: r.status === 'open' && access.has(HANDLE, target(r)) };
    });
  }

  requestData(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      await this.request(tx, access, id);
      return (await tx.query('select prv.request_data($1) as d', [id])).rows[0].d;
    });
  }

  decide(access: AccessContext, id: string, version: number, input: z.infer<typeof decidePost>) {
    return this.run(
      access,
      async (tx) => {
        const r = await this.request(tx, access, id);
        access.assert(HANDLE, target(r));
        if (r.version !== version) throw precondition();
        if (r.status !== 'open') throw new Problem(409, 'conflict', 'Conflict', 'This request is already decided');
        if (input.erase.length && r.kind !== 'erasure') throw new Problem(422, 'validation', 'Validation failed', 'Only an erasure request erases data');
        if (input.erase.length && r.subject !== 'student') {
          throw new Problem(422, 'validation', 'Validation failed', `Nothing is erased automatically for ${r.subject === 'staff' ? 'staff' : 'applicants'}; record in the resolution what was removed or why it is kept`);
        }
        const sid = r.studentId as string;
        const erase = new Set(input.erase);
        if (erase.has('aadhaar')) await tx.query('update stu.students set aadhaar_enc = null, aadhaar_hash = null, aadhaar_last4 = null where id = $1', [sid]);
        if (erase.has('abc_id')) await tx.query('update stu.students set abc_id = null where id = $1', [sid]);
        if (erase.has('mobile')) await tx.query('update stu.students set mobile = null where id = $1', [sid]);
        if (erase.has('email')) await tx.query('update stu.students set email = null where id = $1', [sid]);
        if (erase.has('guardian_contacts')) await tx.query('update stu.guardians set mobile = null, email = null where student_id = $1', [sid]);
        if (erase.has('education')) await tx.query('delete from stu.education_history where student_id = $1', [sid]);
        if (input.status === 'completed' && r.contactChanges && !r.contactAppliedAt) await this.applyContact(tx, id, sid, r.contactChanges as ContactChange[]);
        const done = await tx.query(
          `update prv.requests set status = $3, resolution = $4, erased = $5::text[], decided_by = $6, decided_at = now(), updated_by = $6
            where id = $1 and version = $2 and status = 'open'`,
          [id, version, input.status, input.resolution, [...erase], access.user.id],
        );
        if (done.rowCount !== 1) throw precondition();
        await tx.query('select prv.tell_student($1)', [id]);
        return { ...(await this.request(tx, access, id)), canDecide: false };
      },
      `Privacy request decided: ${input.status}`,
    );
  }

  // ------------------------------------------------------------ breaches

  listBreaches(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      if (!access.has(BREACH, t) && !access.has(VIEW, t)) throw notFound('Institution');
      const { rows } = await tx.query(`${BREACH_ROW} where b.institution_id = $1 order by b.discovered_at desc limit 500`, [institutionId]);
      return { data: rows, canManage: access.has(BREACH, t) };
    });
  }

  createBreach(access: AccessContext, input: z.infer<typeof breachCreate>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, input.institutionId);
      access.assert(BREACH, t);
      const id = (
        await tx.query(
          `insert into prv.breaches (group_id, institution_id, title, description, discovered_at, occurred_from, occurred_to, data_categories,
                                     affected_count, severity, actions_taken, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) returning id`,
          [t.groupId, input.institutionId, input.title, input.description, input.discoveredAt, input.occurredFrom, input.occurredTo,
           input.dataCategories, input.affectedCount, input.severity, input.actionsTaken, access.user.id],
        )
      ).rows[0].id as string;
      return this.breach(tx, access, id);
    });
  }

  updateBreach(access: AccessContext, id: string, version: number, input: z.infer<typeof breachUpdate>) {
    return this.run(access, async (tx) => {
      const b = await this.breach(tx, access, id);
      access.assert(BREACH, target(b));
      if (b.status === 'closed') throw new Problem(409, 'conflict', 'Conflict', 'A closed breach record does not change');
      if (input.status === 'closed' && (!input.boardNotifiedAt || input.actionsTaken.length < 10)) {
        throw new Problem(422, 'validation', 'Validation failed', 'Before closing, record when the Data Protection Board was told and the actions taken');
      }
      const r = await tx.query(
        `update prv.breaches set title = $3, description = $4, discovered_at = $5, occurred_from = $6, occurred_to = $7, data_categories = $8,
                affected_count = $9, severity = $10, actions_taken = $11, status = $12::prv.breach_status, board_notified_at = $13, principals_notified_at = $14,
                closed_at = case when $12::text = 'closed' then now() end, updated_by = $15
          where id = $1 and version = $2`,
        [id, version, input.title, input.description, input.discoveredAt, input.occurredFrom, input.occurredTo, input.dataCategories,
         input.affectedCount, input.severity, input.actionsTaken, input.status, input.boardNotifiedAt, input.principalsNotifiedAt, access.user.id],
      );
      if (r.rowCount !== 1) throw precondition();
      return this.breach(tx, access, id);
    });
  }

  // ------------------------------------------------------------ student portal

  mine(access: AccessContext, enrolmentId: string) {
    return this.run(access, async (tx) => (await tx.query('select portal.my_privacy($1) as x', [enrolmentId])).rows[0].x);
  }

  myContact(access: AccessContext, enrolmentId: string) {
    return this.run(access, async (tx) => (await tx.query('select portal.my_contact($1) as x', [enrolmentId])).rows[0].x);
  }

  correctContact(access: AccessContext, enrolmentId: string, input: z.infer<typeof myContactPost>) {
    return this.run(access, async (tx) => {
      await tx.query('select portal.correct_contact($1, $2, $3, $4::jsonb, $5)', [
        enrolmentId, input.mobile ?? null, input.email ?? null, JSON.stringify(input.guardians), input.note,
      ]);
      return (await tx.query('select portal.my_contact($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  /** Writes a completed contact correction to the record, if the record still holds what the student saw. */
  private async applyContact(tx: Tx, requestId: string, studentId: string, changes: ContactChange[]) {
    for (const c of changes) {
      const table = c.guardianId ? 'stu.guardians' : 'stu.students';
      const col = c.field === 'mobile' ? 'mobile' : 'email';
      const where = c.guardianId ? 'id = $2 and student_id = $3' : 'id = $3 and $2::uuid is null';
      const r = await tx.query(
        `update ${table} set ${col} = $1, updated_by = app.current_user_id() where ${where} and ${col}::text is not distinct from $4`,
        [c.to, c.guardianId, studentId, c.from],
      );
      if (r.rowCount !== 1) {
        throw new Problem(409, 'conflict', 'Conflict', `${c.label} has changed since the student asked; check the record, then decide again`);
      }
    }
    await tx.query('update prv.contact_corrections set applied_at = now() where request_id = $1', [requestId]);
  }

  ask(access: AccessContext, enrolmentId: string, input: z.infer<typeof myRequestPost>) {
    return this.run(access, async (tx) => {
      await tx.query('select portal.privacy_request($1, $2::prv.request_kind, $3)', [enrolmentId, input.kind, input.details]);
      return (await tx.query('select portal.my_privacy($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  myData(access: AccessContext, requestId: string) {
    return this.run(access, async (tx) => (await tx.query('select portal.my_personal_data($1) as d', [requestId])).rows[0].d);
  }

  // ------------------------------------------------------------ staff (My HR)

  staffMine(access: AccessContext, staffId: string) {
    return this.run(access, async (tx) => (await tx.query('select prv.my_staff_privacy($1) as x', [staffId])).rows[0].x);
  }

  staffAsk(access: AccessContext, staffId: string, input: z.infer<typeof myRequestPost>) {
    return this.run(access, async (tx) => {
      await tx.query('select prv.staff_request($1, $2::prv.request_kind, $3)', [staffId, input.kind, input.details]);
      return (await tx.query('select prv.my_staff_privacy($1) as x', [staffId])).rows[0].x;
    });
  }

  staffData(access: AccessContext, requestId: string) {
    return this.run(access, async (tx) => (await tx.query('select prv.my_staff_personal_data($1) as d', [requestId])).rows[0].d);
  }

  // ------------------------------------------------------------ applicants (application number and tracking token)

  applicantMine(no: string, tokenHash: string) {
    return this.pub(async (tx) => (await tx.query('select prv.applicant_privacy($1, $2) as x', [no, tokenHash])).rows[0].x);
  }

  applicantAsk(no: string, tokenHash: string, input: z.infer<typeof myRequestPost>) {
    return this.pub(async (tx) => {
      await tx.query('select prv.applicant_request($1, $2, $3::prv.request_kind, $4)', [no, tokenHash, input.kind, input.details]);
      return (await tx.query('select prv.applicant_privacy($1, $2) as x', [no, tokenHash])).rows[0].x;
    });
  }

  applicantData(no: string, tokenHash: string, requestId: string) {
    return this.pub(async (tx) => (await tx.query('select prv.applicant_data($1, $2, $3) as d', [no, tokenHash, requestId])).rows[0].d);
  }

  private pub<T>(fn: (tx: Tx) => Promise<T>) {
    return this.db.authTx(async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        throw problemOf(e);
      }
    });
  }

  // ------------------------------------------------------------ helpers

  private async institution(tx: Tx, id: string): Promise<{ groupId: string; institutionId: string }> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [id]);
    if (!rows[0]) throw notFound('Institution');
    return { groupId: rows[0].group_id, institutionId: id };
  }

  private async request(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${REQUEST} where r.id = $1`, [id]);
    const r = rows[0] as Row | undefined;
    if (!r || !(access.has(HANDLE, target(r)) || access.has(VIEW, target(r)))) throw notFound('Request');
    return r;
  }

  private async breach(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${BREACH_ROW} where b.id = $1`, [id]);
    const b = rows[0] as Row | undefined;
    if (!b || !(access.has(BREACH, target(b)) || access.has(VIEW, target(b)))) throw notFound('Breach');
    return b;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        try {
          return await fn(tx);
        } catch (e) {
          throw problemOf(e);
        }
      },
      { reason },
    );
  }
}

function problemOf(e: unknown) {
  const code = (e as { code?: string }).code;
  const msg = (e as Error).message ?? '';
  const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
  if (code === 'P0002') {
    return notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('staff') ? 'Staff record' : msg.startsWith('application') ? 'Application' : 'Request');
  }
  if (code === '55000') return new Problem(409, 'conflict', 'Conflict', nice);
  if (code === '23514') return new Problem(422, 'validation', 'Validation failed', 'The dates or values do not fit together; check them');
  if (code === '23505') return new Problem(409, 'conflict', 'Conflict', 'Already set up');
  return e;
}

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

type ContactChange = { field: 'mobile' | 'email'; guardianId: string | null; label: string; from: string | null; to: string | null };
