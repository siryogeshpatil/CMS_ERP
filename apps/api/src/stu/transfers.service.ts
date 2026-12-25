import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { DbService, type Tx } from '../common/db.service';
import { notFound } from '../common/problem';
import { uuid } from '../common/validation';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const reason = z.string().trim().min(5).max(500);
const credits = z.array(z.strictObject({ fromSubjectId: uuid, toSubjectId: uuid })).max(80).default([]);
const placement = {
  batchId: uuid,
  divisionId: uuid.nullable().optional(),
  periodSeq: z.number().int().min(1).max(40).optional(),
  enrolmentNo: z.string().trim().regex(/^[A-Za-z0-9/_-]{2,40}$/).optional(),
  credits,
};
export const transferCreate = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('division'), toDivisionId: uuid, effectiveOn: isoDate, reason }),
  z.strictObject({ kind: z.literal('batch'), effectiveOn: isoDate, reason, ...placement }),
  z.strictObject({ kind: z.literal('institution'), toInstitutionId: uuid, effectiveOn: isoDate, reason }),
]);
export const acceptPost = z.strictObject(placement);
export const notePost = z.strictObject({ note: z.string().trim().min(3).max(500) });
export const listQuery = z.object({
  institutionId: uuid.optional(),
  direction: z.enum(['incoming', 'outgoing']).optional(),
  status: z.enum(['pending', 'completed', 'rejected', 'cancelled']).optional(),
  enrolmentId: uuid.optional(),
});

/** Transfers between divisions, batches and colleges of a group, with credits carried over. */
@Injectable()
export class TransfersService {
  constructor(private readonly db: DbService) {}

  create(access: AccessContext, enrolmentId: string, input: z.infer<typeof transferCreate>) {
    return this.run(access, async (tx) => {
      const t = await this.enrolmentTarget(tx, enrolmentId);
      access.assert('stu.enrolment.status', t);
      const id = (
        await tx.query('select stu.request_transfer($1, $2, $3, $4, $5, $6) as id', [
          enrolmentId, input.kind, input.kind === 'institution' ? input.toInstitutionId : null, input.kind === 'division' ? input.toDivisionId : null,
          input.effectiveOn, input.reason,
        ])
      ).rows[0].id as string;
      // Within the college, a batch or programme move is placed at once by the same office.
      if (input.kind === 'batch') await this.place(tx, access, id, input);
      return this.json(tx, id);
    });
  }

  list(access: AccessContext, q: z.infer<typeof listQuery>) {
    return this.run(access, async (tx) => {
      const { rows } = await tx.query(
        `select t.id, t.group_id as "groupId", t.institution_id as "from", t.to_institution_id as "to"
           from stu.transfers t
          where ($1::uuid is null or (case $2 when 'incoming' then t.to_institution_id = $1 and t.institution_id <> $1
                                               when 'outgoing' then t.institution_id = $1
                                               else $1 in (t.institution_id, t.to_institution_id) end))
            and ($3::stu.transfer_status is null or t.status = $3) and ($4::uuid is null or t.from_enrolment_id = $4 or t.to_enrolment_id = $4)
          order by t.created_at desc limit 200`,
        [q.institutionId ?? null, q.direction ?? null, q.status ?? null, q.enrolmentId ?? null],
      );
      const data = [];
      for (const r of rows) {
        const seeFrom = access.has('stu.student.view', { groupId: r.groupId, institutionId: r.from });
        const seeTo = access.has('stu.student.view', { groupId: r.groupId, institutionId: r.to });
        if (seeFrom || seeTo) data.push(await this.json(tx, r.id));
      }
      return { data };
    });
  }

  get(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      const t = await this.row(tx, id);
      if (!access.has('stu.student.view', { groupId: t.groupId, institutionId: t.from }) && !access.has('stu.student.view', { groupId: t.groupId, institutionId: t.to })) {
        throw notFound('Transfer');
      }
      return this.json(tx, id);
    });
  }

  accept(access: AccessContext, id: string, input: z.infer<typeof acceptPost>) {
    return this.run(access, async (tx) => {
      const t = await this.row(tx, id);
      access.assert('stu.enrolment.status', { groupId: t.groupId, institutionId: t.to });
      await this.place(tx, access, id, input);
      return this.json(tx, id);
    });
  }

  decide(access: AccessContext, id: string, status: 'rejected' | 'cancelled', note: string) {
    return this.run(access, async (tx) => {
      const t = await this.row(tx, id);
      access.assert('stu.enrolment.status', { groupId: t.groupId, institutionId: status === 'rejected' ? t.to : t.from });
      await tx.query('select stu.decide_transfer($1, $2, $3)', [id, status, note]);
      return this.json(tx, id);
    });
  }

  myCredits(access: AccessContext, enrolmentId: string) {
    return this.run(access, async (tx) => ({ data: (await tx.query('select portal.my_credits($1) as x', [enrolmentId])).rows[0].x }));
  }

  // ------------------------------------------------------------ helpers

  private async place(tx: Tx, access: AccessContext, id: string, p: z.infer<typeof acceptPost>) {
    access.assert('stu.enrolment.manage', await this.batchTarget(tx, p.batchId));
    await tx.query('select stu.accept_transfer($1, $2, $3, $4, $5, $6)', [
      id, p.batchId, p.divisionId ?? null, p.periodSeq ?? null, p.enrolmentNo ?? null, JSON.stringify(p.credits),
    ]);
  }

  private async json(tx: Tx, id: string) {
    return (await tx.query('select stu.transfer_json($1) as x', [id])).rows[0].x;
  }

  private async row(tx: Tx, id: string) {
    const r = (await tx.query('select group_id as "groupId", institution_id as "from", to_institution_id as "to" from stu.transfers where id = $1', [id])).rows[0];
    if (!r) throw notFound('Transfer');
    return r as { groupId: string; from: string; to: string };
  }

  private async enrolmentTarget(tx: Tx, id: string): Promise<Target> {
    const { rows } = await tx.query(
      `select e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId"
         from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id where e.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Enrolment');
    return targetOf(rows[0]);
  }

  private async batchTarget(tx: Tx, id: string): Promise<Target> {
    const { rows } = await tx.query(
      `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id where b.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Batch');
    return targetOf(rows[0]);
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : 'Transfer');
        throw e;
      }
    });
  }
}
