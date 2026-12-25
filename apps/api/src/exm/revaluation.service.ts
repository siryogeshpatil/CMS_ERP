import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

export const requestPost = z.strictObject({ markId: uuid, reason: z.string().trim().max(500).optional() });
export const decidePost = z.strictObject({
  revaluedMarks: z.number().min(0).max(1000).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals'),
  note: z.string().trim().min(1).max(1000).optional(),
});
export const rejectPost = z.strictObject({ note: z.string().trim().min(5).max(1000) });
export const listQuery = z.object({
  institutionId: uuid.optional(),
  batchId: uuid.optional(),
  status: z.enum(['requested', 'decided', 'rejected', 'withdrawn']).optional(),
});

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

const SELECT = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", p.department_id as "departmentId",
         r.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
         r.batch_id as "batchId", b.code as "batchCode", r.period_seq as "periodSeq", sub.code as "subjectCode", sub.name as "subjectName",
         c.name as "componentName", r.status, r.reason, r.original_marks::float8 as "originalMarks", r.max_marks::float8 as "maxMarks",
         r.revalued_marks::float8 as "revaluedMarks", r.final_marks::float8 as "finalMarks", r.rule, r.note,
         r.requested_at as "requestedAt", du.display_name as "decidedBy", r.decided_at as "decidedAt", eu.display_name as "enteredBy",
         ms.submitted_by = app.current_user_id() as "enteredByMe", exm.fee_json(r.invoice_id) as fee,
         -- Whether a result published since the decision already carries the final marks.
         (r.status = 'decided' and exists (select 1 from exm.result_runs rr where rr.batch_id = r.batch_id and rr.period_seq = r.period_seq
                                             and rr.status = 'published' and rr.computed_at > r.decided_at)) as "inResult"
    from exm.revaluations r join stu.enrolments e on e.id = r.enrolment_id join stu.students st on st.id = e.student_id
    join acad.batches b on b.id = r.batch_id join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
    join acad.subjects sub on sub.id = r.subject_id join exm.scheme_components c on c.id = r.component_id
    join exm.marks m on m.id = r.mark_id join exm.mark_sheets ms on ms.id = m.sheet_id
    left join iam.users du on du.id = r.decided_by left join iam.users eu on eu.id = ms.submitted_by`;

type Row = Record<string, unknown> & { version: number };
const targetOf = (r: Row): Target => ({
  groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string) ?? null,
});

/** Revaluation of published marks: students ask from the portal, the examination office records revalued marks. */
@Injectable()
export class RevaluationService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ student

  mine(access: AccessContext, enrolmentId: string) {
    return this.portal(access, async (tx) => ({ data: (await tx.query('select portal.my_revaluations($1) as x', [enrolmentId])).rows[0].x }));
  }

  request(access: AccessContext, enrolmentId: string, input: z.infer<typeof requestPost>) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.request_revaluation($1, $2, $3)', [enrolmentId, input.markId, input.reason ?? null]);
      return { data: (await tx.query('select portal.my_revaluations($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  withdraw(access: AccessContext, enrolmentId: string, id: string) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.withdraw_revaluation($1, $2)', [enrolmentId, id]);
      return { data: (await tx.query('select portal.my_revaluations($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  // ------------------------------------------------------------ examination office

  list(access: AccessContext, q: z.infer<typeof listQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${SELECT} where ($1::uuid is null or r.institution_id = $1) and ($2::uuid is null or r.batch_id = $2)
            and ($3::exm.revaluation_status is null or r.status = $3) order by r.status = 'requested' desc, r.requested_at limit 1000`,
        [q.institutionId ?? null, q.batchId ?? null, q.status ?? null],
      );
      return { data: rows.filter((r) => this.can(access, r)) };
    });
  }

  decide(access: AccessContext, id: string, version: number, input: z.infer<typeof decidePost>) {
    return this.act(access, id, async (tx, r) => {
      if (input.revaluedMarks > (r.maxMarks as number)) throw invalid(`Marks cannot exceed the maximum of ${r.maxMarks}`);
      return tx.query(
        `update exm.revaluations set status = 'decided', revalued_marks = $3, note = $4, updated_by = app.current_user_id() where id = $1 and version = $2`,
        [id, version, input.revaluedMarks.toFixed(2), input.note ?? null],
      );
    });
  }

  reject(access: AccessContext, id: string, version: number, note: string) {
    return this.act(access, id, (tx) =>
      tx.query(`update exm.revaluations set status = 'rejected', note = $3, updated_by = app.current_user_id() where id = $1 and version = $2`, [id, version, note]),
    );
  }

  // ------------------------------------------------------------ helpers

  private act(access: AccessContext, id: string, fn: (tx: Tx, r: Row) => Promise<{ rowCount: number | null }>) {
    return this.db.tx(access, async (tx) => {
      const r = await this.one(tx, access, id);
      access.assert('exm.result.compute', targetOf(r));
      if (r.status !== 'requested') throw conflict(`This revaluation is already ${r.status}`);
      try {
        const res = await fn(tx, r);
        if (!res.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      } catch (e) {
        if ((e as { code?: string }).code === '22023') throw invalid((e as Error).message);
        throw e;
      }
      return this.one(tx, access, id);
    });
  }

  private async one(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${SELECT} where r.id = $1`, [id])).rows[0];
    if (!r || !this.can(access, r)) throw notFound('Revaluation');
    return r as Row;
  }

  private can(access: AccessContext, r: Row) {
    const t = targetOf(r);
    return access.has('exm.result.compute', t) || access.has('exm.result.view', t);
  }

  private portal<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('mark') ? 'Mark' : 'Revaluation');
        throw e;
      }
    });
  }
}
