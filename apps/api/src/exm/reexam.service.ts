import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
export const roundCreate = z.strictObject({
  institutionId: uuid,
  name: z.string().trim().min(2).max(120),
  registrationClosesOn: isoDate,
});
export const roundUpdate = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  registrationClosesOn: isoDate.optional(),
});
export const roundListQuery = z.object({ institutionId: uuid.optional() });
export const registerFailedPost = z.strictObject({ batchId: uuid.optional() });
export const attemptListQuery = z.object({
  roundId: uuid.optional(),
  batchId: uuid.optional(),
  status: z.enum(['registered', 'entered', 'approved', 'withdrawn']).optional(),
});
const twoDecimals = (v: number) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6;
export const enterPost = z.discriminatedUnion('attendance', [
  z.strictObject({ attendance: z.literal('present'), marks: z.number().min(0).max(1000).refine(twoDecimals, 'at most two decimals') }),
  z.strictObject({ attendance: z.literal('absent') }),
]);
export const myRegisterPost = z.strictObject({ roundId: uuid, markId: uuid });

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

const ROUND_SELECT = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", i.name as "institutionName", r.name,
         to_char(r.registration_closes_on, 'YYYY-MM-DD') as "registrationClosesOn",
         r.registration_closes_on >= (now() at time zone i.timezone)::date as open,
         (select count(*)::int from exm.reattempts a where a.round_id = r.id and a.status <> 'withdrawn') as registrations,
         (select count(*)::int from exm.reattempts a where a.round_id = r.id and a.status = 'approved') as approved
    from exm.reexam_rounds r join org.institutions i on i.id = r.institution_id`;

const ATTEMPT_SELECT = `
  select a.id, a.version, a.group_id as "groupId", a.institution_id as "institutionId", p.department_id as "departmentId", a.round_id as "roundId",
         a.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
         a.batch_id as "batchId", b.code as "batchCode", a.period_seq as "periodSeq", sub.code as "subjectCode", sub.name as "subjectName",
         c.name as "componentName", a.subject_id as "subjectId", c.evaluator_user_id as "evaluatorUserId", a.kind, a.status, a.attendance, a.marks::float8 as marks, a.max_marks::float8 as "maxMarks",
         m.attendance as "earlierAttendance", m.marks::float8 as "earlierMarks",
         a.registered_at as "registeredAt", ru.display_name as "registeredBy", eu.display_name as "enteredBy", a.entered_at as "enteredAt",
         a.entered_by = app.current_user_id() as "enteredByMe", exm.fee_json(a.invoice_id) as fee, au.display_name as "approvedBy", a.approved_at as "approvedAt",
         -- Whether a result published since the approval already counts the attempt.
         (a.status = 'approved' and exists (select 1 from exm.result_runs rr where rr.batch_id = a.batch_id and rr.period_seq = a.period_seq
                                              and rr.status = 'published' and rr.computed_at > a.approved_at)) as "inResult"
    from exm.reattempts a join stu.enrolments e on e.id = a.enrolment_id join stu.students st on st.id = e.student_id
    join acad.batches b on b.id = a.batch_id join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
    join acad.subjects sub on sub.id = a.subject_id join exm.scheme_components c on c.id = a.component_id join exm.marks m on m.id = a.mark_id
    join iam.users ru on ru.id = a.registered_by left join iam.users eu on eu.id = a.entered_by left join iam.users au on au.id = a.approved_by`;

type Row = Record<string, unknown> & { version: number };
const ENTRY = ['exm.marks.enter_any', 'exm.marks.enter_own'];
const OFFICE = ['exm.result.compute', 'exm.result.view'];
const targetOf = (r: Row): Target => ({
  groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string) ?? null,
});

/** Re-exams for failed papers and improvement attempts, in rounds the examination office opens. */
@Injectable()
export class ReexamService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ rounds

  listRounds(access: AccessContext, q: z.infer<typeof roundListQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${ROUND_SELECT} where ($1::uuid is null or r.institution_id = $1) order by r.registration_closes_on desc, r.name`, [
        q.institutionId ?? null,
      ]);
      return { data: rows.filter((r) => this.seesRound(access, r)) };
    });
  }

  createRound(access: AccessContext, input: z.infer<typeof roundCreate>) {
    return this.db.tx(access, async (tx) => {
      const inst = (await tx.query('select group_id from org.institutions where id = $1', [input.institutionId])).rows[0];
      if (!inst) throw notFound('Institution');
      this.assertInstitution(access, inst.group_id, input.institutionId);
      const id = await this.unique(() =>
        tx.query(
          `insert into exm.reexam_rounds (group_id, institution_id, name, registration_closes_on, created_by, updated_by)
           values ($1, $2, $3, $4, app.current_user_id(), app.current_user_id()) returning id`,
          [inst.group_id, input.institutionId, input.name, input.registrationClosesOn],
        ),
      );
      return this.round(tx, access, id);
    });
  }

  updateRound(access: AccessContext, id: string, version: number, input: z.infer<typeof roundUpdate>) {
    return this.db.tx(access, async (tx) => {
      const r = await this.round(tx, access, id);
      this.assertInstitution(access, r.groupId as string, r.institutionId as string);
      const res = await this.unique(() =>
        tx.query(
          `update exm.reexam_rounds set name = coalesce($3, name), registration_closes_on = coalesce($4::date, registration_closes_on),
                  updated_by = app.current_user_id() where id = $1 and version = $2 returning id`,
          [id, version, input.name ?? null, input.registrationClosesOn ?? null],
        ),
      );
      if (!res) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return this.round(tx, access, id);
    });
  }

  /** Registers every student on the roll (of one batch, or all) for each paper they failed. */
  registerFailed(access: AccessContext, roundId: string, batchId: string | undefined) {
    return this.db.tx(access, async (tx) => {
      const r = await this.round(tx, access, roundId);
      this.assertInstitution(access, r.groupId as string, r.institutionId as string);
      const before = r.registrations as number;
      const after = (await tx.query('select exm.register_failed($1, $2) as n', [roundId, batchId ?? null])).rows[0].n as number;
      return { ...(await this.round(tx, access, roundId)), added: after - before };
    });
  }

  // ------------------------------------------------------------ attempts

  listAttempts(access: AccessContext, q: z.infer<typeof attemptListQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${ATTEMPT_SELECT} where ($1::uuid is null or a.round_id = $1) and ($2::uuid is null or a.batch_id = $2)
            and ($3::exm.reattempt_status is null or a.status = $3)
          order by array_position(array['entered', 'registered', 'approved', 'withdrawn']::exm.reattempt_status[], a.status), b.code, e.enrolment_no, sub.code
          limit 2000`,
        [q.roundId ?? null, q.batchId ?? null, q.status ?? null],
      );
      const teaches = await this.teaching(tx, access);
      return { data: rows.filter((r) => this.can(access, r, teaches)) };
    });
  }

  enter(access: AccessContext, id: string, version: number, input: z.infer<typeof enterPost>) {
    return this.act(access, id, ['registered', 'entered'], 'enter', async (tx, a) => {
      const marks = input.attendance === 'present' ? input.marks : null;
      if (marks !== null && marks > (a.maxMarks as number)) throw invalid(`Marks cannot exceed the maximum of ${a.maxMarks}`);
      return tx.query(
        `update exm.reattempts set status = 'entered', attendance = $3, marks = $4, updated_by = app.current_user_id() where id = $1 and version = $2`,
        [id, version, input.attendance, marks === null ? null : marks.toFixed(2)],
      );
    });
  }

  approve(access: AccessContext, id: string, version: number) {
    return this.act(access, id, ['entered'], 'exm.marks.approve', (tx) =>
      tx.query(`update exm.reattempts set status = 'approved', updated_by = app.current_user_id() where id = $1 and version = $2`, [id, version]),
    );
  }

  withdraw(access: AccessContext, id: string, version: number) {
    return this.act(access, id, ['registered'], 'exm.result.compute', (tx) =>
      tx.query(`update exm.reattempts set status = 'withdrawn', updated_by = app.current_user_id() where id = $1 and version = $2`, [id, version]),
    );
  }

  // ------------------------------------------------------------ student

  mine(access: AccessContext, enrolmentId: string) {
    return this.portal(access, async (tx) => ({ data: (await tx.query('select portal.my_reattempts($1) as x', [enrolmentId])).rows[0].x }));
  }

  register(access: AccessContext, enrolmentId: string, input: z.infer<typeof myRegisterPost>) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.register_reattempt($1, $2, $3)', [enrolmentId, input.roundId, input.markId]);
      return { data: (await tx.query('select portal.my_reattempts($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  withdrawMine(access: AccessContext, enrolmentId: string, id: string) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.withdraw_reattempt($1, $2)', [enrolmentId, id]);
      return { data: (await tx.query('select portal.my_reattempts($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  // ------------------------------------------------------------ helpers

  /** `enter`: exm.marks.enter_any in scope, or exm.marks.enter_own as the paper's evaluator or a teacher of the subject for the batch. */
  private act(access: AccessContext, id: string, from: string[], permission: string, fn: (tx: Tx, a: Row) => Promise<{ rowCount: number | null }>) {
    return this.db.tx(access, async (tx) => {
      const a = await this.attempt(tx, access, id);
      if (permission === 'enter') {
        if (!this.mayEnter(access, a, await this.teaching(tx, access))) throw forbidden('Missing permission to enter marks for this paper');
      } else {
        access.assert(permission, targetOf(a));
      }
      if (!from.includes(a.status as string)) throw conflict(`This attempt is already ${a.status}`);
      try {
        const res = await fn(tx, a);
        if (!res.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      } catch (e) {
        if ((e as { code?: string }).code === '22023') throw invalid((e as Error).message);
        throw e;
      }
      return this.attempt(tx, access, id);
    });
  }

  private async round(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${ROUND_SELECT} where r.id = $1`, [id])).rows[0];
    if (!r || !this.seesRound(access, r)) throw notFound('Re-exam round');
    return r as Row;
  }

  private async attempt(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${ATTEMPT_SELECT} where a.id = $1`, [id])).rows[0];
    if (!r || !this.can(access, r, await this.teaching(tx, access))) throw notFound('Re-exam attempt');
    return r as Row;
  }

  private assertInstitution(access: AccessContext, groupId: string, institutionId: string) {
    if (!access.hasInInstitution('exm.result.compute', groupId, institutionId)) throw forbidden('Missing permission exm.result.compute for this institution');
  }

  private seesRound(access: AccessContext, r: Row) {
    return [...OFFICE, ...ENTRY].some((p) => access.hasInInstitution(p, r.groupId as string, r.institutionId as string));
  }

  /** The office sees every attempt in scope; a teacher sees the attempts they may enter marks for. */
  private can(access: AccessContext, r: Row, teaches: Set<string>) {
    const t = targetOf(r);
    return OFFICE.some((p) => access.has(p, t)) || access.has('exm.marks.approve', t) || this.mayEnter(access, r, teaches);
  }

  private mayEnter(access: AccessContext, r: Row, teaches: Set<string>) {
    const t = targetOf(r);
    if (access.has('exm.marks.enter_any', t)) return true;
    if (!access.has('exm.marks.enter_own', t)) return false;
    return r.evaluatorUserId === access.user.id || teaches.has(`${r.subjectId}:${r.batchId}`);
  }

  /** The subject and batch pairs the user teaches. */
  private async teaching(tx: Tx, access: AccessContext) {
    const { rows } = await tx.query(`select subject_id, batch_id from tt.teaching_assignments where faculty_user_id = $1 and status = 'active'`, [access.user.id]);
    return new Set(rows.map((r) => `${r.subject_id}:${r.batch_id}`));
  }

  private async unique(fn: () => Promise<{ rows: { id: string }[] }>) {
    try {
      return (await fn()).rows[0]?.id as string;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('A round with this name already exists in the institution');
      throw e;
    }
  }

  private portal<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') {
          throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('mark') ? 'Paper' : msg.startsWith('round') ? 'Re-exam round' : 'Registration');
        }
        throw e;
      }
    });
  }
}
