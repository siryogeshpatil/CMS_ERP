import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const money = z.number().positive().max(100000000).multipleOf(0.01);

export const claimListQuery = z.object({
  institutionId: uuid,
  schemeId: uuid.optional(),
  academicYearId: uuid.optional(),
  status: z.enum(['draft', 'submitted', 'closed']).optional(),
});
export const candidateQuery = z.object({ institutionId: uuid, schemeId: uuid, academicYearId: uuid });
export const claimCreate = z.strictObject({
  institutionId: uuid,
  schemeId: uuid,
  academicYearId: uuid,
  note: z.string().trim().max(1000).default(''),
  /** Add every approved concession of the scheme and year not yet claimed. */
  addAll: z.boolean().default(true),
});
export const linesAdd = z.strictObject({ concessionIds: z.array(uuid).min(1).max(5000) });
export const claimSubmit = z.strictObject({ reference: z.string().trim().min(2).max(100), submittedOn: isoDate });
export const lineDecision = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('sanctioned'), amount: money.optional(), decidedOn: isoDate }),
  z.strictObject({ decision: z.literal('rejected'), reason: z.string().trim().min(2).max(500), decidedOn: isoDate }),
]);
export const sanctionRest = z.strictObject({ decidedOn: isoDate });
export const receiptCreate = z.strictObject({
  receivedOn: isoDate,
  amount: money,
  reference: z.string().trim().min(2).max(100),
  note: z.string().trim().max(500).default(''),
});
export const recoveryCreate = z.strictObject({
  headId: uuid,
  dueDate: isoDate,
  note: z.string().trim().max(300).default(''),
});
export const receiptCancel = z.strictObject({ reason: z.string().trim().min(5).max(500) });

const MANAGE = 'fin.claim.manage';
/** Raising a recovery invoice bills the student, so it also takes the right to manage invoices. */
const RECOVER = [MANAGE, 'fin.invoice.manage'];
const VIEW = ['fin.claim.manage', 'fin.invoice.view', 'fin.report.view'];
const precondition = () => new Problem(412, 'precondition-failed', 'Precondition failed', 'The record has changed; reload it and try again');

/** Each claim with its money: claimed, sanctioned, rejected, received and outstanding. */
const CLAIMS = `
  select c.id, c.version, c.claim_no as "claimNo", c.status, c.reference, to_char(c.submitted_on, 'YYYY-MM-DD') as "submittedOn", c.closed_at as "closedAt",
         c.note, c.scheme_id as "schemeId", sc.code as "schemeCode", sc.name as "schemeName", sc.kind as "schemeKind",
         c.academic_year_id as "academicYearId", y.label as "yearLabel", c.institution_id as "institutionId", c.group_id as "groupId",
         t.students::int, t.pending::int, t.claimed::float8, t.sanctioned::float8, t.rejected::float8,
         r.received::float8, (t.sanctioned - r.received)::float8 as outstanding
    from fin.claims c
    join fin.schemes sc on sc.id = c.scheme_id
    join acad.academic_years y on y.id = c.academic_year_id
    cross join lateral (
      select count(*) as students, count(*) filter (where l.decision = 'pending') as pending, coalesce(sum(l.amount), 0) as claimed,
             coalesce(sum(l.sanctioned), 0) as sanctioned, coalesce(sum(l.amount) filter (where l.decision = 'rejected'), 0) as rejected
        from fin.claim_lines l where l.claim_id = c.id
    ) t
    cross join lateral (select coalesce(sum(x.amount), 0) as received from fin.claim_receipts x where x.claim_id = c.id and x.cancelled_at is null) r`;

const STUDENT = `concat_ws(' ', s.first_name, s.middle_name, s.last_name)`;

@Injectable()
export class ClaimsService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof claimListQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.assertView(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `${CLAIMS} where c.institution_id = $1 and ($2::uuid is null or c.scheme_id = $2) and ($3::uuid is null or c.academic_year_id = $3)
            and ($4::text is null or c.status::text = $4) order by c.created_at desc`,
        [q.institutionId, q.schemeId ?? null, q.academicYearId ?? null, q.status ?? null],
      );
      // What is still to claim, by scheme and year: approved government concessions not in a live claim.
      const unclaimed = (
        await tx.query(
          `select x.scheme_id as "schemeId", sc.code as "schemeCode", sc.name as "schemeName", y.id as "academicYearId", y.label as "yearLabel",
                  count(*)::int as students, sum(x.amount)::float8 as amount
             from fin.concessions x join fin.schemes sc on sc.id = x.scheme_id
             join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
             join acad.academic_years y on y.id = coalesce(fs.academic_year_id, i.academic_year_id)
            where x.institution_id = $1 and x.status = 'approved' and x.funded_by = 'government' and i.status = 'issued'
              and not exists (select 1 from fin.claim_lines l left join fin.invoices ri on ri.id = l.recovery_invoice_id
                             where l.concession_id = x.id and (l.decision <> 'rejected' or ri.status = 'issued'))
            group by x.scheme_id, sc.code, sc.name, y.id, y.label order by y.label desc, sc.code`,
          [q.institutionId],
        )
      ).rows;
      return { data: rows.map(strip), unclaimed, canManage: access.has(MANAGE, { groupId, institutionId: q.institutionId }) };
    });
  }

  /** Approved government concessions of a scheme and year that are not yet in a live claim. */
  candidates(access: AccessContext, q: z.infer<typeof candidateQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.assertView(tx, access, q.institutionId);
      return { data: await this.unclaimed(tx, q.institutionId, q.schemeId, q.academicYearId) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const c = await this.claim(tx, id);
      await this.assertView(tx, access, c.institutionId as string);
      return this.detail(tx, access, await this.claim(tx, c.id as string));
    });
  }

  create(access: AccessContext, input: z.infer<typeof claimCreate>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert(MANAGE, { groupId, institutionId: input.institutionId });
      const scheme = (await tx.query('select funded_by from fin.schemes where id = $1 and institution_id = $2', [input.schemeId, input.institutionId])).rows[0];
      if (!scheme) throw unprocessable('Unknown scheme', [{ path: 'schemeId', message: 'not a scheme of this institution' }]);
      if (scheme.funded_by !== 'government') throw unprocessable('Not a government scheme', [{ path: 'schemeId', message: 'only government-funded freeships and scholarships are claimed back' }]);
      const no = (await tx.query('select fin.next_number($1, $2) as n', [input.institutionId, 'claim'])).rows[0].n;
      const id = (
        await tx.query(
          `insert into fin.claims (group_id, institution_id, claim_no, scheme_id, academic_year_id, note, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
          [groupId, input.institutionId, no, input.schemeId, input.academicYearId, input.note, access.user.id],
        )
      ).rows[0].id;
      if (input.addAll) {
        const all = await this.unclaimed(tx, input.institutionId, input.schemeId, input.academicYearId);
        await this.insertLines(tx, access, id, all.map((x) => x.concessionId as string));
      }
      return this.detail(tx, access, await this.claim(tx, id));
    });
  }

  addLines(access: AccessContext, id: string, concessionIds: string[]) {
    return this.managed(access, id, async (tx, c) => {
      await this.insertLines(tx, access, id, [...new Set(concessionIds)]);
      return c;
    });
  }

  removeLine(access: AccessContext, lineId: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const l = (await tx.query('select claim_id from fin.claim_lines where id = $1', [lineId])).rows[0];
      if (!l) throw notFound('Claim line');
      const c = await this.claim(tx, l.claim_id);
      access.assert(MANAGE, target(c));
      const r = await tx.query('delete from fin.claim_lines where id = $1 and version = $2', [lineId, version]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, await this.claim(tx, c.id as string));
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const c = await this.claim(tx, id);
      access.assert(MANAGE, target(c));
      const r = await tx.query('delete from fin.claims where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  submit(access: AccessContext, id: string, version: number, input: z.infer<typeof claimSubmit>) {
    return this.managed(access, id, async (tx) => {
      const r = await tx.query(
        `update fin.claims set status = 'submitted', reference = $3, submitted_on = $4, updated_by = app.current_user_id() where id = $1 and version = $2`,
        [id, version, input.reference, input.submittedOn],
      );
      if (!r.rowCount) throw precondition();
    });
  }

  setStatus(access: AccessContext, id: string, version: number, to: 'closed' | 'submitted') {
    return this.managed(access, id, async (tx) => {
      const r = await tx.query(`update fin.claims set status = $3::fin.claim_status, updated_by = app.current_user_id() where id = $1 and version = $2`, [id, version, to]);
      if (!r.rowCount) throw precondition();
    });
  }

  decide(access: AccessContext, lineId: string, version: number, input: z.infer<typeof lineDecision>) {
    return this.db.tx(access, async (tx) => {
      const l = (await tx.query('select claim_id, amount::float8 as amount from fin.claim_lines where id = $1', [lineId])).rows[0];
      if (!l) throw notFound('Claim line');
      const c = await this.claim(tx, l.claim_id);
      access.assert(MANAGE, target(c));
      const amount = input.decision === 'sanctioned' ? (input.amount ?? l.amount) : null;
      if (amount !== null && amount > l.amount) throw unprocessable('Too much', [{ path: 'amount', message: `the government cannot sanction more than the ₹${l.amount} claimed` }]);
      const r = await tx.query(
        `update fin.claim_lines set decision = $3::fin.claim_decision, sanctioned = $4, reason = $5, decided_on = $6, updated_by = app.current_user_id()
          where id = $1 and version = $2`,
        [lineId, version, input.decision, amount, input.decision === 'rejected' ? input.reason : null, input.decidedOn],
      );
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, await this.claim(tx, c.id as string));
    });
  }

  /** Sanctions every student still pending in full, as on a government order that passes the whole claim. */
  sanctionRest(access: AccessContext, id: string, decidedOn: string) {
    return this.managed(access, id, async (tx) => {
      await tx.query(
        `update fin.claim_lines set decision = 'sanctioned', sanctioned = amount, decided_on = $2, updated_by = app.current_user_id() where claim_id = $1 and decision = 'pending'`,
        [id, decidedOn],
      );
    });
  }

  addReceipt(access: AccessContext, id: string, input: z.infer<typeof receiptCreate>) {
    return this.managed(access, id, async (tx, c) => {
      await tx.query(
        `insert into fin.claim_receipts (group_id, institution_id, claim_id, received_on, amount, reference, note, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [c.groupId, c.institutionId, id, input.receivedOn, input.amount, input.reference, input.note, access.user.id],
      );
    });
  }

  /** Bills the student for what the government turned down or did not sanction, on a new invoice. */
  recover(access: AccessContext, lineId: string, input: z.infer<typeof recoveryCreate>) {
    return this.db.tx(access, async (tx) => {
      const x = (await tx.query('select claim_id from fin.claim_lines where id = $1', [lineId])).rows[0];
      if (!x) throw notFound('Claim line');
      const c = await this.claim(tx, x.claim_id);
      for (const p of RECOVER) access.assert(p, target(c));
      await tx.query('select fin.recover_claim_line($1, $2, $3, $4)', [lineId, input.headId, input.dueDate, input.note]);
      return this.detail(tx, access, await this.claim(tx, c.id as string));
    });
  }

  cancelReceipt(access: AccessContext, receiptId: string, version: number, reason: string) {
    return this.db.tx(access, async (tx) => {
      const x = (await tx.query('select claim_id from fin.claim_receipts where id = $1', [receiptId])).rows[0];
      if (!x) throw notFound('Receipt');
      const c = await this.claim(tx, x.claim_id);
      access.assert(MANAGE, target(c));
      const r = await tx.query('update fin.claim_receipts set cancel_reason = $3, updated_by = app.current_user_id() where id = $1 and version = $2', [receiptId, version, reason]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, await this.claim(tx, c.id as string));
    }, { reason });
  }

  // ------------------------------------------------------------ helpers

  private managed(access: AccessContext, id: string, fn: (tx: Tx, c: Row) => Promise<unknown>) {
    return this.db.tx(access, async (tx) => {
      const c = await this.claim(tx, id);
      access.assert(MANAGE, target(c));
      await fn(tx, c);
      // The money check runs at commit; run it now so the error comes back with this request.
      await tx.query('set constraints fin.check_money immediate');
      return this.detail(tx, access, await this.claim(tx, id));
    });
  }

  private async insertLines(tx: Tx, access: AccessContext, claimId: string, concessionIds: string[]) {
    for (const cid of concessionIds) {
      const taken = (await tx.query(`select c.claim_no from fin.claim_lines l join fin.claims c on c.id = l.claim_id where l.concession_id = $1 and l.decision <> 'rejected'`, [cid])).rows[0];
      if (taken) throw conflict(`A concession is already in claim ${taken.claim_no}`);
      const recovered = (await tx.query(`select ri.number from fin.claim_lines l join fin.invoices ri on ri.id = l.recovery_invoice_id where l.concession_id = $1 and ri.status = 'issued'`, [cid])).rows[0];
      if (recovered) throw conflict(`A concession is being recovered from the student on invoice ${recovered.number}; cancel that invoice to claim it again`);
      await tx.query('insert into fin.claim_lines (group_id, institution_id, claim_id, concession_id, amount, created_by, updated_by) values (null, null, $1, $2, 1, $3, $3)', [
        claimId, cid, access.user.id,
      ]);
    }
  }

  private async unclaimed(tx: Tx, institutionId: string, schemeId: string, yearId: string) {
    return (
      await tx.query(
        `select x.id as "concessionId", x.amount::float8 as amount, x.reference, i.number as "invoiceNo", e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name,
                b.code::text as batch, (select count(*)::int from fin.claim_lines l where l.concession_id = x.id and l.decision = 'rejected') as "rejectedBefore"
           from fin.concessions x join fin.invoices i on i.id = x.invoice_id left join fin.fee_structures fs on fs.id = i.structure_id
           join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id join acad.batches b on b.id = e.batch_id
          where x.institution_id = $1 and x.scheme_id = $2 and coalesce(fs.academic_year_id, i.academic_year_id) = $3
            and x.status = 'approved' and i.status = 'issued'
            and not exists (select 1 from fin.claim_lines l left join fin.invoices ri on ri.id = l.recovery_invoice_id
                             where l.concession_id = x.id and (l.decision <> 'rejected' or ri.status = 'issued'))
          order by b.code, e.enrolment_no`,
        [institutionId, schemeId, yearId],
      )
    ).rows;
  }

  private async detail(tx: Tx, access: AccessContext, c: Row) {
    const lines = (
      await tx.query(
        `select l.id, l.version, l.concession_id as "concessionId", l.amount::float8 as amount, l.decision, l.sanctioned::float8 as sanctioned, l.reason,
                to_char(l.decided_on, 'YYYY-MM-DD') as "decidedOn", x.reference as "concessionReference", i.number as "invoiceNo",
                e.enrolment_no::text as "enrolmentNo", ${STUDENT} as name, b.code::text as batch,
                (l.amount - coalesce(l.sanctioned, 0))::float8 as shortfall,
                case when ri.id is null then null else jsonb_build_object('id', ri.id, 'number', ri.number, 'status', ri.status,
                  'dueDate', to_char(ri.due_date, 'YYYY-MM-DD'), 'amount', ri.total::float8,
                  'balance', (case when ri.status = 'cancelled' then 0 else ri.total - ri.concession - ri.paid + ri.refunded end)::float8) end as recovery
           from fin.claim_lines l join fin.concessions x on x.id = l.concession_id join fin.invoices i on i.id = x.invoice_id
           left join fin.invoices ri on ri.id = l.recovery_invoice_id
           join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id join acad.batches b on b.id = e.batch_id
          where l.claim_id = $1 order by b.code, e.enrolment_no`,
        [c.id],
      )
    ).rows;
    const receipts = (
      await tx.query(
        `select r.id, r.version, to_char(r.received_on, 'YYYY-MM-DD') as "receivedOn", r.amount::float8 as amount, r.reference, r.note, r.cancel_reason as "cancelReason",
                r.cancelled_at as "cancelledAt", u.display_name as "recordedBy"
           from fin.claim_receipts r left join iam.users u on u.id = r.created_by where r.claim_id = $1 order by r.received_on, r.created_at`,
        [c.id],
      )
    ).rows;
    const canManage = access.has(MANAGE, target(c));
    const canRecover = c.status !== 'draft' && RECOVER.every((p) => access.has(p, target(c)));
    return {
      ...strip(c),
      lines,
      canRecover,
      feeHeads: canRecover
        ? (await tx.query('select id, code, name from fin.fee_heads where institution_id = $1 and active order by code', [c.institutionId])).rows
        : [],
      receipts,
      candidates: c.status === 'draft' && canManage ? await this.unclaimed(tx, c.institutionId as string, c.schemeId as string, c.academicYearId as string) : [],
      canManage,
    };
  }

  private async claim(tx: Tx, id: string): Promise<Row> {
    const r = (await tx.query(`${CLAIMS} where c.id = $1`, [id])).rows[0];
    if (!r) throw notFound('Claim');
    return r;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!r) throw notFound('Institution');
    return r.group_id;
  }

  private async assertView(tx: Tx, access: AccessContext, institutionId: string) {
    const groupId = await this.groupOf(tx, institutionId);
    const t = { groupId, institutionId };
    if (!VIEW.some((p) => access.has(p, t))) access.assert(MANAGE, t);
    return groupId;
  }
}

type Row = Record<string, unknown>;
const target = (c: Row) => ({ groupId: c.groupId as string, institutionId: c.institutionId as string });
const strip = ({ groupId: _g, ...r }: Row) => r;
