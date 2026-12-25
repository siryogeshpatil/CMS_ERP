import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Gateway } from './gateway/gateway';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem } from '../common/problem';
import { updateOf, uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

/** Rupees with at most two decimals, sent to the database as text so no float rounding reaches it. */
const money = z
  .number()
  .min(0)
  .max(100_000_000)
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals');
const positive = money.refine((v) => v > 0, 'must be more than zero');
const toDb = (v: number) => v.toFixed(2);
const code = (max: number) => z.string().trim().toUpperCase().regex(new RegExp(`^[A-Z0-9_-]{1,${max}}$`), `letters, digits, _ or -, up to ${max}`);

export const headFields = z.strictObject({
  institutionId: uuid,
  code: code(20),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  refundable: z.boolean().default(true),
});
// Updates list their fields without defaults, so a partial update never resets what it leaves out.
export const headUpdate = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(1000).optional(),
  refundable: z.boolean().optional(),
  active: z.boolean().optional(),
});

export const schemeFields = z.strictObject({
  institutionId: uuid,
  code: code(20),
  name: z.string().trim().min(2).max(200),
  kind: z.enum(['scholarship', 'freeship', 'discount', 'concession']),
  fundedBy: z.enum(['government', 'institution', 'other']),
  basis: z.enum(['fixed', 'percent', 'full']),
  value: z.number().positive().max(100_000_000).nullable().default(null),
  headIds: z.array(uuid).max(50).default([]),
  description: z.string().trim().max(1000).default(''),
});
export const schemeUpdate = z.strictObject({
  name: z.string().trim().min(2).max(200).optional(),
  kind: z.enum(['scholarship', 'freeship', 'discount', 'concession']).optional(),
  fundedBy: z.enum(['government', 'institution', 'other']).optional(),
  basis: z.enum(['fixed', 'percent', 'full']).optional(),
  value: z.number().positive().max(100_000_000).nullable().optional(),
  headIds: z.array(uuid).max(50).optional(),
  description: z.string().trim().max(1000).optional(),
  active: z.boolean().optional(),
});

/** A late fee rule: none, a fixed fine, or a fine per day, after some grace days, with an optional cap for fines per day. */
export const lateFeeRule = z
  .strictObject({
    basis: z.enum(['none', 'fixed', 'per_day']),
    amount: positive.nullable().default(null),
    graceDays: z.number().int().min(0).max(365).default(0),
    cap: positive.nullable().default(null),
  })
  .superRefine((r, ctx) => {
    if (r.basis === 'none') {
      if (r.amount !== null || r.cap !== null) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'no amount without a late fee' });
      return;
    }
    if (r.amount === null) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'give the late fee amount' });
    else if (r.amount > (r.basis === 'fixed' ? 1_000_000 : 100_000)) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'too large' });
    if (r.basis === 'fixed' && r.cap !== null) ctx.addIssue({ code: 'custom', path: ['cap'], message: 'a cap applies only to a fine per day' });
    if (r.cap !== null && r.amount !== null && r.cap < r.amount) ctx.addIssue({ code: 'custom', path: ['cap'], message: 'the cap must be at least the daily fine' });
    if (r.cap !== null && r.cap > 1_000_000) ctx.addIssue({ code: 'custom', path: ['cap'], message: 'too large' });
  });
export const structureFields = z.strictObject({
  institutionId: uuid,
  code: code(30),
  name: z.string().trim().min(2).max(200),
  batchId: uuid,
  academicYearId: uuid,
  dueDate: z.iso.date(),
  lateFee: lateFeeRule.default({ basis: 'none', amount: null, graceDays: 0, cap: null }),
});
export const structureUpdate = updateOf(structureFields.omit({ institutionId: true }));
/** An instalment plan: shares of the bill on increasing dates, adding up to 100 percent; an empty list means one payment. */
export const instalmentsPut = z.strictObject({
  instalments: z
    .array(z.strictObject({ dueDate: z.iso.date(), percent: z.number().positive().max(100).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals') }))
    .max(24)
    .superRefine((list, ctx) => {
      if (!list.length) return;
      const sum = Math.round(list.reduce((t, x) => t + x.percent * 100, 0));
      if (sum !== 10000) ctx.addIssue({ code: 'custom', message: `the instalments must add up to 100 percent (now ${sum / 100})` });
      for (let i = 1; i < list.length; i++) {
        if (list[i].dueDate <= list[i - 1].dueDate) ctx.addIssue({ code: 'custom', path: [i, 'dueDate'], message: 'each instalment must fall after the one before' });
      }
    }),
});
export const instalmentDatePut = z.strictObject({ dueDate: z.iso.date() });
export const linesPost = z.strictObject({
  lines: z.array(z.strictObject({ headId: uuid, categoryId: uuid.nullable().default(null), amount: money })).max(200),
});

export const invoiceQuery = z.object({
  institutionId: uuid.optional(),
  batchId: uuid.optional(),
  structureId: uuid.optional(),
  enrolmentId: uuid.optional(),
  status: z.enum(['due', 'overdue', 'paid', 'credit', 'cancelled']).optional(),
  q: z.string().trim().max(100).optional(),
});
export const invoiceUpdate = z.strictObject({ dueDate: z.iso.date() });
export const reasonPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });
export const paymentPost = z.strictObject({
  amount: positive,
  mode: z.enum(['cash', 'cheque', 'demand_draft', 'upi', 'bank_transfer', 'card', 'online']),
  reference: z.string().trim().min(2).max(100).optional(),
  paidOn: z.iso.date(),
});
export const feeSettingsPut = z.strictObject({
  institutionId: uuid,
  /** The workflow scholarships, freeships, discounts and concessions go through; null to decide them directly. */
  concessionWorkflowId: uuid.nullable().default(null),
  /** Let students pay fees online through the server's payment gateway; left out keeps the current setting. */
  onlinePayments: z.boolean().optional(),
});

export const concessionPost = z.strictObject({
  schemeId: uuid,
  amount: positive.optional(),
  reference: z.string().trim().min(2).max(100).optional(),
  reason: z.string().trim().min(5).max(1000),
});
export const refundPost = z.strictObject({ amount: positive, reason: z.string().trim().min(5).max(1000) });
export const decisionPost = z.strictObject({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(1000).optional(),
  mode: z.enum(['cash', 'cheque', 'demand_draft', 'upi', 'bank_transfer', 'card', 'online']).optional(),
  reference: z.string().trim().min(2).max(100).optional(),
});
export const queueQuery = z.object({ institutionId: uuid.optional(), status: z.enum(['pending', 'approved', 'rejected']).optional() });
export const reportQuery = z.object({ institutionId: uuid, from: z.iso.date(), to: z.iso.date() });

type Row = Record<string, unknown>;
/** One fee structure from an FS-v1 file: a new draft, or an existing draft whose details and lines it replaces. */
export interface ImportedStructure {
  code: string;
  structureId: string | null;
  name: string;
  batchId: string;
  academicYearId: string;
  dueDate: string;
  lines: { head: { id: string | null; code: string; name: string; refundable: boolean }; categoryId: string | null; amount: number }[];
}

const lateFeeParams = (r: z.infer<typeof lateFeeRule>) => [
  r.basis, r.amount === null ? null : toDb(r.amount), r.basis === 'none' ? 0 : r.graceDays, r.cap === null ? null : toDb(r.cap),
];
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });

const HEAD = `select h.id, h.version, h.group_id as "groupId", h.institution_id as "institutionId", h.code, h.name, h.description, h.refundable, h.active from fin.fee_heads h`;
const SCHEME = `
  select s.id, s.version, s.group_id as "groupId", s.institution_id as "institutionId", s.code, s.name, s.kind, s.funded_by as "fundedBy",
         s.basis, s.value::float8 as value, s.head_ids as "headIds",
         (select coalesce(array_agg(h.name order by h.name), '{}') from fin.fee_heads h where h.id = any (s.head_ids)) as "headNames",
         s.description, s.active
    from fin.schemes s`;
const STRUCTURE = `
  select s.id, s.version, s.group_id as "groupId", s.institution_id as "institutionId", s.code, s.name, s.batch_id as "batchId", b.code as "batchCode",
         s.academic_year_id as "academicYearId", y.label as "academicYear", s.due_date as "dueDate", s.status, s.published_at as "publishedAt",
         jsonb_build_object('basis', s.late_fee_basis, 'amount', s.late_fee_amount::float8, 'graceDays', s.late_fee_grace_days, 'cap', s.late_fee_cap::float8) as "lateFee",
         (select coalesce(jsonb_agg(jsonb_build_object('seq', x.seq, 'dueDate', x.due_date, 'percent', x.percent::float8) order by x.seq), '[]')
            from fin.structure_instalments x where x.structure_id = s.id) as instalments,
         (select count(*)::int from fin.invoices i where i.structure_id = s.id and i.status = 'issued') as "invoiceCount",
         (select count(*)::int from stu.enrolments e where e.batch_id = s.batch_id and e.status in ('admitted', 'active')) as "studentCount"
    from fin.fee_structures s join acad.batches b on b.id = s.batch_id join acad.academic_years y on y.id = s.academic_year_id`;
const BALANCE = `(case when i.status = 'cancelled' then 0 else i.total - i.concession - i.paid + i.refunded end)`;
const INVOICE = `
  select i.id, i.version, i.group_id as "groupId", i.institution_id as "institutionId", i.number, i.enrolment_id as "enrolmentId",
         e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName", b.code as "batchCode",
         rc.code as "categoryCode", i.structure_id as "structureId", coalesce(s.name, i.title) as "title", y.label as "academicYear", i.issued_on as "issuedOn",
         i.due_date as "dueDate", i.status, i.total::float8 as total, i.concession::float8 as concession, i.paid::float8 as paid,
         i.refunded::float8 as refunded, i.late_fee::float8 as "lateFee", ${BALANCE}::float8 as balance,
         fin.overdue_amount(i.id)::float8 as "overdueAmount", (fin.overdue_amount(i.id) > 0) as overdue,
         i.cancel_reason as "cancelReason", i.cancelled_at as "cancelledAt"
    from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id join stu.students st on st.id = e.student_id
    join acad.batches b on b.id = e.batch_id left join stu.reservation_categories rc on rc.id = e.category_id
    left join fin.fee_structures s on s.id = i.structure_id left join acad.academic_years y on y.id = coalesce(s.academic_year_id, i.academic_year_id)`;
const CONCESSION = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.invoice_id as "invoiceId", i.number as "invoiceNumber",
         e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.last_name) as "studentName",
         c.scheme_id as "schemeId", c.scheme_name as "schemeName", c.kind, c.funded_by as "fundedBy", c.amount::float8 as amount, c.reference,
         c.reason, c.status, c.requested_by as "requestedById", ru.display_name as "requestedBy", du.display_name as "decidedBy",
         c.decided_at as "decidedAt", c.decision_note as "decisionNote", c.created_at as "createdAt",
         c.workflow_request_id as "workflowRequestId", wq.status as "workflowStatus",
         case when wq.status = 'in_progress' then wq.steps -> (wq.current_seq - 1) ->> 'name' end as "workflowStep"
    from fin.concessions c join fin.invoices i on i.id = c.invoice_id join stu.enrolments e on e.id = i.enrolment_id
    join stu.students st on st.id = e.student_id join iam.users ru on ru.id = c.requested_by left join iam.users du on du.id = c.decided_by
    left join wfl.requests wq on wq.id = c.workflow_request_id`;
const REFUND = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", r.invoice_id as "invoiceId", i.number as "invoiceNumber",
         e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.last_name) as "studentName",
         r.refund_no as "refundNo", r.amount::float8 as amount, r.reason, r.mode, r.reference, r.status, r.requested_by as "requestedById",
         ru.display_name as "requestedBy", du.display_name as "decidedBy", r.decided_at as "decidedAt", r.decision_note as "decisionNote",
         r.created_at as "createdAt"
    from fin.refunds r join fin.invoices i on i.id = r.invoice_id join stu.enrolments e on e.id = i.enrolment_id
    join stu.students st on st.id = e.student_id join iam.users ru on ru.id = r.requested_by left join iam.users du on du.id = r.decided_by`;

/** FIN-01 and FIN-02: fee heads, structures, relief schemes, invoices, receipts, two-person approvals and the dues report. */
const LATE_FEE_EVERY_MS = 60 * 60_000;

@Injectable()
export class FeesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Fees');
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly db: DbService,
    private readonly gateway: Gateway,
  ) {}

  /** Late fees are worked out shortly after start and then every hour, in each institution's own date. */
  onModuleInit() {
    const charge = () => void this.chargeLateFees().catch((e) => this.log.error(`Late fee check failed: ${(e as Error).message}`));
    this.timers = [setTimeout(charge, 10_000), setInterval(charge, LATE_FEE_EVERY_MS)];
    for (const t of this.timers) t.unref();
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
  }

  // ------------------------------------------------------------ configuration

  listHeads(access: AccessContext, institutionId?: string) {
    return this.list(access, `${HEAD} where ($1::uuid is null or h.institution_id = $1) order by h.active desc, h.name`, [institutionId ?? null], 'config');
  }

  createHead(access: AccessContext, input: z.infer<typeof headFields>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.manageIn(tx, access, input.institutionId);
      const { rows } = await tx.query(
        `insert into fin.fee_heads (group_id, institution_id, code, name, description, refundable, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [groupId, input.institutionId, input.code, input.name, input.description, input.refundable, access.user.id],
      );
      return this.one(tx, access, `${HEAD} where h.id = $1`, rows[0].id, 'Fee head', 'config');
    });
  }

  updateHead(access: AccessContext, id: string, version: number, input: z.infer<typeof headUpdate>) {
    return this.db.tx(access, async (tx) => {
      const h = await this.one(tx, access, `${HEAD} where h.id = $1`, id, 'Fee head', 'config');
      access.assert('fin.config.manage', target(h));
      const v = { ...h, ...input };
      const r = await tx.query('update fin.fee_heads set name = $3, description = $4, refundable = $5, active = $6 where id = $1 and version = $2', [
        id, version, v.name, v.description, v.refundable, v.active,
      ]);
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${HEAD} where h.id = $1`, id, 'Fee head', 'config');
    });
  }

  // ------------------------------------------------------------ settings

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!['fin.config.manage', 'fin.invoice.view'].some((p) => access.hasInInstitution(p, groupId, institutionId))) throw notFound('Institution');
      return this.settingsOf(tx, institutionId);
    });
  }

  putSettings(access: AccessContext, version: number | null, input: z.infer<typeof feeSettingsPut>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.manageIn(tx, access, input.institutionId);
      if (input.concessionWorkflowId) {
        const wf = (await tx.query('select active from wfl.workflows where id = $1 and institution_id = $2', [input.concessionWorkflowId, input.institutionId])).rows[0];
        if (!wf) throw invalid('Choose a workflow of this institution for fee relief');
        if (!wf.active) throw invalid('This workflow is inactive');
      }
      const s = (await tx.query('select version from fin.settings where institution_id = $1', [input.institutionId])).rows[0];
      if (input.onlinePayments && !this.gateway.name) throw invalid('No payment gateway is set up on this server; ask whoever runs it to add one first');
      if (!s) {
        await tx.query(
          'insert into fin.settings (institution_id, group_id, concession_workflow_id, online_payments, created_by, updated_by) values ($1, $2, $3, $5, $4, $4)',
          [input.institutionId, groupId, input.concessionWorkflowId, access.user.id, input.onlinePayments ?? false],
        );
      } else {
        if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
        const r = await tx.query(
          'update fin.settings set concession_workflow_id = $2, online_payments = coalesce($5, online_payments), updated_by = $3 where institution_id = $1 and version = $4',
          [input.institutionId, input.concessionWorkflowId, access.user.id, version, input.onlinePayments ?? null],
        );
        if (!r.rowCount) throw precondition();
      }
      return this.settingsOf(tx, input.institutionId);
    });
  }

  private async settingsOf(tx: Tx, institutionId: string) {
    const s = (
      await tx.query(
        `select f.version, f.concession_workflow_id as wf, w.name as wfname, f.online_payments as online
           from fin.settings f left join wfl.workflows w on w.id = f.concession_workflow_id where f.institution_id = $1`,
        [institutionId],
      )
    ).rows[0];
    return {
      institutionId,
      version: s?.version ?? null,
      concessionWorkflowId: s?.wf ?? null,
      concessionWorkflowName: s?.wfname ?? null,
      onlinePayments: s?.online ?? false,
      /** The gateway this server is set up with, if any; its keys are never sent. */
      gateway: this.gateway.name,
    };
  }

  listSchemes(access: AccessContext, institutionId?: string) {
    return this.list(access, `${SCHEME} where ($1::uuid is null or s.institution_id = $1) order by s.active desc, s.kind, s.name`, [institutionId ?? null], 'config');
  }

  createScheme(access: AccessContext, input: z.infer<typeof schemeFields>) {
    this.checkScheme(input.basis, input.value, input.headIds);
    return this.db.tx(access, async (tx) => {
      const groupId = await this.manageIn(tx, access, input.institutionId);
      const { rows } = await tx.query(
        `insert into fin.schemes (group_id, institution_id, code, name, kind, funded_by, basis, value, head_ids, description, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning id`,
        [groupId, input.institutionId, input.code, input.name, input.kind, input.fundedBy, input.basis, input.value === null ? null : toDb(input.value),
          input.headIds, input.description, access.user.id],
      );
      return this.one(tx, access, `${SCHEME} where s.id = $1`, rows[0].id, 'Scheme', 'config');
    });
  }

  updateScheme(access: AccessContext, id: string, version: number, input: z.infer<typeof schemeUpdate>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.one(tx, access, `${SCHEME} where s.id = $1`, id, 'Scheme', 'config');
      access.assert('fin.config.manage', target(s));
      const v = { ...s, ...input } as unknown as z.infer<typeof schemeFields> & { active: boolean };
      this.checkScheme(v.basis, v.value, v.headIds);
      const r = await tx.query(
        `update fin.schemes set name = $3, kind = $4, funded_by = $5, basis = $6, value = $7, head_ids = $8, description = $9, active = $10
          where id = $1 and version = $2`,
        [id, version, v.name, v.kind, v.fundedBy, v.basis, v.value === null ? null : toDb(v.value), v.headIds, v.description, v.active],
      );
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${SCHEME} where s.id = $1`, id, 'Scheme', 'config');
    });
  }

  listStructures(access: AccessContext, q: { institutionId?: string; batchId?: string }) {
    return this.list(
      access,
      `${STRUCTURE} where ($1::uuid is null or s.institution_id = $1) and ($2::uuid is null or s.batch_id = $2) order by s.created_at desc`,
      [q.institutionId ?? null, q.batchId ?? null],
      'config',
    );
  }

  getStructure(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.structure(tx, access, id));
  }

  createStructure(access: AccessContext, input: z.infer<typeof structureFields>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.manageIn(tx, access, input.institutionId);
      const { rows } = await tx.query(
        `insert into fin.fee_structures (group_id, institution_id, code, name, batch_id, academic_year_id, due_date,
                                         late_fee_basis, late_fee_amount, late_fee_grace_days, late_fee_cap, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $9, $10, $11, $12, $8, $8) returning id`,
        [groupId, input.institutionId, input.code, input.name, input.batchId, input.academicYearId, input.dueDate, access.user.id, ...lateFeeParams(input.lateFee)],
      );
      return this.structure(tx, access, rows[0].id);
    });
  }

  updateStructure(access: AccessContext, id: string, version: number, input: z.infer<typeof structureUpdate>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      const v = { ...s, ...input } as unknown as Row & z.infer<typeof structureFields>;
      if (input.dueDate && (s.instalments as unknown[]).length && input.dueDate !== s.dueDate) {
        throw invalid('This structure is paid in instalments; its due date is the last instalment\'s date');
      }
      const r = await tx.query(
        `update fin.fee_structures set code = $3, name = $4, batch_id = $5, academic_year_id = $6, due_date = $7,
                late_fee_basis = $8, late_fee_amount = $9, late_fee_grace_days = $10, late_fee_cap = $11 where id = $1 and version = $2`,
        [id, version, v.code, v.name, v.batchId, v.academicYearId, v.dueDate, ...lateFeeParams(v.lateFee)],
      );
      if (!r.rowCount) throw precondition();
      return this.structure(tx, access, id);
    });
  }

  /** Replaces a draft structure's instalment plan; the structure's due date becomes the last instalment's. */
  setInstalments(access: AccessContext, id: string, version: number, list: z.infer<typeof instalmentsPut>['instalments']) {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      const last = list.length ? list[list.length - 1].dueDate : s.dueDate;
      const r = await tx.query('update fin.fee_structures set due_date = $3, updated_by = $4 where id = $1 and version = $2', [id, version, last, access.user.id]);
      if (!r.rowCount) throw precondition();
      await tx.query('delete from fin.structure_instalments where structure_id = $1', [id]);
      for (const [i, x] of list.entries()) {
        await tx.query('insert into fin.structure_instalments (structure_id, seq, due_date, percent) values ($1, $2, $3, $4)', [id, i + 1, x.dueDate, x.percent.toFixed(2)]);
      }
      return this.structure(tx, access, id);
    });
  }

  setLines(access: AccessContext, id: string, version: number, lines: z.infer<typeof linesPost>['lines']) {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      // Bump the version first, so two people editing the same draft cannot both win.
      const r = await tx.query('update fin.fee_structures set updated_by = $3 where id = $1 and version = $2', [id, version, access.user.id]);
      if (!r.rowCount) throw precondition();
      await tx.query('delete from fin.fee_structure_lines where structure_id = $1', [id]);
      for (const l of lines) {
        await tx.query('insert into fin.fee_structure_lines (structure_id, institution_id, head_id, category_id, amount) values ($1, $2, $3, $4, $5)', [
          id, s.institutionId, l.headId, l.categoryId, toDb(l.amount),
        ]);
      }
      return this.structure(tx, access, id);
    });
  }

  setStructureStatus(access: AccessContext, id: string, version: number, to: 'published' | 'archived') {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      if (to === 'published' && s.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', 'Only a draft can be published');
      if (to === 'archived' && s.status !== 'published') throw new Problem(409, 'conflict', 'Conflict', 'Only a published structure can be archived');
      const r = await tx.query('update fin.fee_structures set status = $3::fin.structure_status where id = $1 and version = $2', [id, version, to]);
      if (!r.rowCount) throw precondition();
      return this.structure(tx, access, id);
    });
  }

  removeStructure(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      if (s.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', 'Only a draft can be deleted');
      const r = await tx.query('delete from fin.fee_structures where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  raiseInvoices(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.structure(tx, access, id);
      access.assert('fin.config.manage', target(s));
      const raised = (await tx.query('select fin.raise_invoices($1) as n', [id])).rows[0].n as number;
      return { raised, structure: await this.structure(tx, access, id) };
    }).then(async (out) => {
      // Instalments already past their date (an invoice raised late) are fined straight away.
      await this.chargeLateFees(id);
      return out;
    });
  }

  /** Charges or grows late fees due today, for one structure or across every institution. */
  chargeLateFees(structureId: string | null = null): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select fin.charge_late_fees($1) as n', [structureId])).rows[0].n as number);
  }

  // ------------------------------------------------------------ invoices

  listInvoices(access: AccessContext, q: z.infer<typeof invoiceQuery>) {
    const status: Record<string, string> = {
      due: `i.status = 'issued' and ${BALANCE} > 0`,
      overdue: `fin.overdue_amount(i.id) > 0`,
      paid: `i.status = 'issued' and ${BALANCE} = 0`,
      credit: `${BALANCE} < 0 or (i.status = 'cancelled' and i.paid > i.refunded)`,
      cancelled: `i.status = 'cancelled'`,
    };
    return this.list(
      access,
      `${INVOICE}
        where ($1::uuid is null or i.institution_id = $1) and ($2::uuid is null or e.batch_id = $2) and ($3::uuid is null or i.structure_id = $3)
          and ($4::uuid is null or i.enrolment_id = $4)
          and ($5::text is null or e.enrolment_no ilike '%' || $5 || '%' or concat_ws(' ', st.first_name, st.middle_name, st.last_name) ilike '%' || $5 || '%'
               or i.number ilike '%' || $5 || '%')
          ${q.status ? `and (${status[q.status]})` : ''}
        order by i.due_date, e.enrolment_no limit 1000`,
      [q.institutionId ?? null, q.batchId ?? null, q.structureId ?? null, q.enrolmentId ?? null, q.q || null],
      'invoice',
    );
  }

  getInvoice(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.invoiceDetail(tx, access, id));
  }

  /** Moves one instalment's date on one invoice. */
  moveInstalment(access: AccessContext, id: string, seq: number, dueDate: string) {
    return this.invoiceAction(access, id, 'fin.invoice.manage', async (tx, inv) => {
      if (inv.status !== 'issued') throw new Problem(409, 'conflict', 'Conflict', 'This invoice is cancelled');
      const r = await this.run(() => tx.query('update fin.invoice_instalments set due_date = $3 where invoice_id = $1 and seq = $2', [id, seq, dueDate]));
      if (!r.rowCount) throw notFound('Instalment');
    });
  }

  /** Waives a late fee with a reason; it is not charged again. */
  waiveLateFee(access: AccessContext, lateFeeId: string, reason: string) {
    return this.db.tx(access, async (tx) => {
      const f = (await tx.query('select invoice_id, status from fin.late_fees where id = $1', [lateFeeId])).rows[0];
      if (!f) throw notFound('Late fee');
      const inv = await this.invoice(tx, access, f.invoice_id);
      access.assert('fin.concession.approve', target(inv));
      if (f.status !== 'charged') throw new Problem(409, 'conflict', 'Conflict', 'This late fee is already waived');
      await tx.query(`update fin.late_fees set status = 'waived', waive_reason = $2, updated_by = $3 where id = $1`, [lateFeeId, reason, access.user.id]);
      return this.invoiceDetail(tx, access, f.invoice_id);
    });
  }

  updateInvoice(access: AccessContext, id: string, version: number, dueDate: string) {
    return this.invoiceAction(access, id, 'fin.invoice.manage', async (tx, inv) => {
      if (inv.status !== 'issued') throw new Problem(409, 'conflict', 'Conflict', 'This invoice is cancelled');
      const r = await tx.query('update fin.invoices set due_date = $3, updated_by = $4 where id = $1 and version = $2', [id, version, dueDate, access.user.id]);
      if (!r.rowCount) throw precondition();
    });
  }

  cancelInvoice(access: AccessContext, id: string, version: number, reason: string) {
    return this.invoiceAction(access, id, 'fin.invoice.manage', async (tx, inv) => {
      if (inv.status !== 'issued') throw new Problem(409, 'conflict', 'Conflict', 'This invoice is already cancelled');
      const r = await tx.query(`update fin.invoices set status = 'cancelled', cancel_reason = $3, updated_by = $4 where id = $1 and version = $2`, [
        id, version, reason, access.user.id,
      ]);
      if (!r.rowCount) throw precondition();
    });
  }

  recordPayment(access: AccessContext, invoiceId: string, input: z.infer<typeof paymentPost>) {
    if (input.mode !== 'cash' && !input.reference) throw invalid('Give the cheque, draft, UPI or bank reference');
    return this.db.tx(access, async (tx) => {
      const inv = await this.invoice(tx, access, invoiceId);
      access.assert('fin.payment.record', target(inv));
      if (input.paidOn > (await this.today(tx, inv.institutionId as string))) throw invalid('The payment date is in the future');
      const no = (await tx.query('select fin.next_number($1, $2) as n', [inv.institutionId, 'receipt'])).rows[0].n;
      const { rows } = await tx.query(
        `insert into fin.payments (group_id, institution_id, invoice_id, receipt_no, amount, mode, reference, paid_on, received_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) returning id`,
        [inv.groupId, inv.institutionId, invoiceId, no, toDb(input.amount), input.mode, input.reference ?? null, input.paidOn, access.user.id],
      );
      return this.receiptIn(tx, rows[0].id);
    });
  }

  receipt(access: AccessContext, paymentId: string) {
    return this.db.tx(access, async (tx) => {
      const p = (await tx.query('select invoice_id from fin.payments where id = $1', [paymentId])).rows[0];
      if (!p) throw notFound('Receipt');
      await this.invoice(tx, access, p.invoice_id);
      return this.receiptIn(tx, paymentId);
    });
  }

  cancelPayment(access: AccessContext, paymentId: string, reason: string) {
    return this.db.tx(access, async (tx) => {
      const p = (await tx.query('select invoice_id, status from fin.payments where id = $1', [paymentId])).rows[0];
      if (!p) throw notFound('Receipt');
      const inv = await this.invoice(tx, access, p.invoice_id);
      access.assert('fin.payment.cancel', target(inv));
      if (p.status !== 'recorded') throw new Problem(409, 'conflict', 'Conflict', 'This receipt is already cancelled');
      await tx.query(`update fin.payments set status = 'cancelled', cancel_reason = $2, updated_by = $3 where id = $1`, [paymentId, reason, access.user.id]);
      return this.receiptIn(tx, paymentId);
    });
  }

  previewScheme(access: AccessContext, invoiceId: string, schemeId: string) {
    return this.db.tx(access, async (tx) => {
      await this.invoice(tx, access, invoiceId);
      const amount = (await tx.query('select fin.scheme_amount($1, $2)::float8 as a', [schemeId, invoiceId])).rows[0].a;
      if (amount === null) throw notFound('Scheme');
      return { amount };
    });
  }

  requestConcession(access: AccessContext, invoiceId: string, input: z.infer<typeof concessionPost>) {
    return this.invoiceAction(access, invoiceId, 'fin.concession.request', async (tx, inv) => {
      const worth = (await tx.query('select fin.scheme_amount($1, $2) as a', [input.schemeId, invoiceId])).rows[0].a;
      if (worth === null) throw notFound('Scheme');
      const amount = input.amount === undefined ? Number(worth) : input.amount;
      if (amount <= 0) throw invalid('The scheme is worth nothing on this invoice; check the fee heads it covers');
      if (amount > Number(inv.total) - Number(inv.concession)) throw invalid('The amount is more than what is left of the bill after other schemes');
      await tx.query(
        `insert into fin.concessions (group_id, institution_id, invoice_id, scheme_id, amount, reference, reason, requested_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [inv.groupId, inv.institutionId, invoiceId, input.schemeId, toDb(amount), input.reference ?? null, input.reason, access.user.id],
      );
    });
  }

  requestRefund(access: AccessContext, invoiceId: string, input: z.infer<typeof refundPost>) {
    return this.invoiceAction(access, invoiceId, 'fin.refund.request', async (tx, inv) => {
      const owed = inv.status === 'cancelled' ? 0 : Number(inv.total) - Number(inv.concession);
      const pending = Number((await tx.query(`select coalesce(sum(amount), 0) as s from fin.refunds where invoice_id = $1 and status = 'pending'`, [invoiceId])).rows[0].s);
      const refundable = Math.round((Number(inv.paid) - Number(inv.refunded) - owed - pending) * 100) / 100;
      if (input.amount > refundable) {
        throw invalid(refundable > 0 ? `Only ₹${refundable.toFixed(2)} can be refunded on this invoice` : 'Nothing on this invoice can be refunded: no more has been paid than is owed');
      }
      await tx.query(
        `insert into fin.refunds (group_id, institution_id, invoice_id, amount, reason, requested_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6)`,
        [inv.groupId, inv.institutionId, invoiceId, toDb(input.amount), input.reason, access.user.id],
      );
    });
  }

  listConcessions(access: AccessContext, q: z.infer<typeof queueQuery>) {
    return this.list(
      access,
      `${CONCESSION} where ($1::uuid is null or c.institution_id = $1) and ($2::text is null or c.status::text = $2) order by c.created_at desc limit 500`,
      [q.institutionId ?? null, q.status ?? null],
      'invoice',
    );
  }

  listRefunds(access: AccessContext, q: z.infer<typeof queueQuery>) {
    return this.list(
      access,
      `${REFUND} where ($1::uuid is null or r.institution_id = $1) and ($2::text is null or r.status::text = $2) order by r.created_at desc limit 500`,
      [q.institutionId ?? null, q.status ?? null],
      'invoice',
    );
  }

  decideConcession(access: AccessContext, id: string, version: number, input: z.infer<typeof decisionPost>) {
    return this.db.tx(access, async (tx) => {
      const c = await this.one(tx, access, `${CONCESSION} where c.id = $1`, id, 'Request', 'invoice');
      access.assert('fin.concession.approve', target(c));
      this.checkDecidable(access, c);
      if (c.workflowStatus === 'in_progress') throw new Problem(409, 'conflict', 'Conflict', 'This relief is in an approval workflow; it is decided in Approvals');
      const r = await tx.query('update fin.concessions set status = $3::fin.decision, decision_note = $4, updated_by = $5 where id = $1 and version = $2', [
        id, version, input.decision, input.note ?? null, access.user.id,
      ]);
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${CONCESSION} where c.id = $1`, id, 'Request', 'invoice');
    });
  }

  decideRefund(access: AccessContext, id: string, version: number, input: z.infer<typeof decisionPost>) {
    return this.db.tx(access, async (tx) => {
      const f = await this.one(tx, access, `${REFUND} where r.id = $1`, id, 'Request', 'invoice');
      access.assert('fin.refund.approve', target(f));
      this.checkDecidable(access, f);
      let no: string | null = null;
      if (input.decision === 'approved') {
        if (!input.mode) throw invalid('Say how the refund is paid out');
        if (input.mode !== 'cash' && !input.reference) throw invalid('Give the cheque, UPI or bank reference of the refund');
        no = (await tx.query('select fin.next_number($1, $2) as n', [f.institutionId, 'refund'])).rows[0].n;
      }
      const r = await tx.query(
        `update fin.refunds set status = $3::fin.decision, decision_note = $4, mode = $5::fin.payment_mode, reference = $6, refund_no = $7, updated_by = $8
          where id = $1 and version = $2`,
        [id, version, input.decision, input.note ?? null, input.decision === 'approved' ? input.mode : null,
          input.decision === 'approved' ? (input.reference ?? null) : null, no, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${REFUND} where r.id = $1`, id, 'Request', 'invoice');
    });
  }

  // ------------------------------------------------------------ report

  report(access: AccessContext, q: z.infer<typeof reportQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      if (!access.has('fin.report.view', { groupId, institutionId: q.institutionId })) throw forbidden();
      if (q.from > q.to) throw invalid('The start date is after the end date');
      const dues = `
        count(*)::int as invoices,
        coalesce(sum(i.total), 0)::float8 as billed,
        coalesce(sum(i.concession), 0)::float8 as relief,
        coalesce(sum(i.paid - i.refunded), 0)::float8 as "netPaid",
        coalesce(sum(greatest(${BALANCE}, 0)), 0)::float8 as outstanding,
        coalesce(sum((select d.amount from fin.overdue(i.id, app.today(i.institution_id)) d)), 0)::float8 as overdue,
        count(*) filter (where (select d.amount from fin.overdue(i.id, app.today(i.institution_id)) d) > 0)::int as "overdueInvoices"`;
      const summary = (await tx.query(`select ${dues} from fin.invoices i where i.institution_id = $1 and i.status = 'issued'`, [q.institutionId])).rows[0];
      const byBatch = (
        await tx.query(
          `select b.id, b.code, b.name, ${dues} from fin.invoices i join stu.enrolments e on e.id = i.enrolment_id join acad.batches b on b.id = e.batch_id
            where i.institution_id = $1 and i.status = 'issued' group by b.id, b.code, b.name order by b.code`,
          [q.institutionId],
        )
      ).rows;
      const relief = (
        await tx.query(
          `select c.kind, c.funded_by as "fundedBy", count(*)::int as count, sum(c.amount)::float8 as amount
             from fin.concessions c join fin.invoices i on i.id = c.invoice_id
            where c.institution_id = $1 and c.status = 'approved' and i.status = 'issued' group by c.kind, c.funded_by order by c.kind, c.funded_by`,
          [q.institutionId],
        )
      ).rows;
      const collections = (
        await tx.query(
          `select p.mode, count(*)::int as count, sum(p.amount)::float8 as amount from fin.payments p
            where p.institution_id = $1 and p.status = 'recorded' and p.paid_on between $2::date and $3::date group by p.mode order by p.mode::text`,
          [q.institutionId, q.from, q.to],
        )
      ).rows;
      const refunds = (
        await tx.query(
          `select count(*)::int as count, coalesce(sum(r.amount), 0)::float8 as amount from fin.refunds r
            where r.institution_id = $1 and r.status = 'approved' and (r.decided_at at time zone (select timezone from org.institutions where id = $1))::date between $2::date and $3::date`,
          [q.institutionId, q.from, q.to],
        )
      ).rows[0];
      const collected = collections.reduce((s, c) => s + Number(c.amount), 0);
      return { institutionId: q.institutionId, from: q.from, to: q.to, summary, byBatch, relief, collections, collected, refunds };
    });
  }

  // ------------------------------------------------------------ student portal

  myFees(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select portal.my_fees($1) as x', [enrolmentId])).rows[0].x }));
  }

  myReceipt(access: AccessContext, enrolmentId: string, paymentId: string) {
    return this.mine(access, async (tx) => (await tx.query('select portal.my_receipt($1, $2) as x', [enrolmentId, paymentId])).rows[0].x);
  }

  // ------------------------------------------------------------ helpers

  /** Database checks that explain themselves (errcode 22023) become validation errors. */
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if ((e as { code?: string }).code === '22023') throw invalid((e as Error).message);
      throw e;
    }
  }

  private checkScheme(basis: string, value: number | null, headIds: string[]) {
    if (basis === 'fixed' && (value === null || value <= 0)) throw invalid('A fixed scheme needs an amount');
    if (basis === 'fixed' && headIds.length) throw invalid('A fixed amount applies to the whole invoice; leave the fee heads empty');
    if (basis === 'percent' && (value === null || value <= 0 || value > 100)) throw invalid('A percentage scheme needs a percentage from 0.01 to 100');
    if (basis === 'full' && value !== null) throw invalid('A scheme that waives heads in full takes no amount');
  }

  private checkDecidable(access: AccessContext, r: Row) {
    if (r.status !== 'pending') throw new Problem(409, 'conflict', 'Conflict', 'This request has already been decided');
    if (r.requestedById === access.user.id) throw new Problem(403, 'forbidden', 'Forbidden', 'Someone other than the requester must decide it');
  }

  private can(access: AccessContext, r: Row, area: 'config' | 'invoice') {
    const t = target(r);
    return area === 'config'
      ? access.has('fin.config.manage', t) || access.has('fin.invoice.view', t)
      : access.has('fin.invoice.view', t);
  }

  private list(access: AccessContext, sql: string, params: unknown[], area: 'config' | 'invoice') {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(sql, params);
      return { data: rows.filter((r) => this.can(access, r, area)) };
    });
  }

  private async one(tx: Tx, access: AccessContext, sql: string, id: string, what: string, area: 'config' | 'invoice') {
    const { rows } = await tx.query(sql, [id]);
    if (!rows[0] || !this.can(access, rows[0], area)) throw notFound(what);
    return rows[0] as Row & { version: number };
  }

  // ------------------------------------------------------------ fee structures from Excel (FS-v1)

  /** What an FS-v1 import for an institution needs: its batches, years, fee heads, categories and structures. */
  async importContext(tx: Tx, access: AccessContext, institutionId: string) {
    const groupId = await this.manageIn(tx, access, institutionId);
    const q = async <T>(sql: string, args: unknown[]) => (await tx.query(sql, args)).rows as T[];
    return {
      target: { groupId, institutionId },
      institution: (await tx.query('select code, name from org.institutions where id = $1', [institutionId])).rows[0] as { code: string; name: string },
      batches: await q<{ id: string; code: string; name: string; status: string }>(
        `select id, code::text as code, name, status::text as status from acad.batches where institution_id = $1 order by code`,
        [institutionId],
      ),
      years: await q<{ id: string; label: string }>('select id, label from acad.academic_years where institution_id = $1 order by start_date', [institutionId]),
      heads: await q<{ id: string; code: string; name: string; refundable: boolean; active: boolean }>(
        'select id, code, name, refundable, active from fin.fee_heads where institution_id = $1 order by code',
        [institutionId],
      ),
      categories: await q<{ id: string; code: string; name: string }>(
        `select id, code::text as code, name from stu.reservation_categories where group_id = $1 and status = 'active' order by code`,
        [groupId],
      ),
      structures: await q<{ id: string; code: string; name: string; batchId: string; academicYearId: string; dueDate: string; status: string; lines: number }>(
        `select s.id, s.code, s.name, s.batch_id as "batchId", s.academic_year_id as "academicYearId", to_char(s.due_date, 'YYYY-MM-DD') as "dueDate",
                s.status::text as status, (select count(*)::int from fin.fee_structure_lines l where l.structure_id = s.id) as lines
           from fin.fee_structures s where s.institution_id = $1 order by s.code`,
        [institutionId],
      ),
    };
  }

  /** Writes FS-v1 structures as drafts: new fee heads first, then each structure and its lines. Publishing stays a separate step. */
  importStructures(access: AccessContext, institutionId: string, list: ImportedStructure[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, institutionId);
      const heads = new Map(ctx.heads.map((h) => [h.code, h.id]));
      const ids: string[] = [];
      for (const st of list) {
        for (const l of st.lines) {
          if (l.head.id || heads.has(l.head.code)) continue;
          const { rows } = await tx.query(
            `insert into fin.fee_heads (group_id, institution_id, code, name, refundable, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
            [ctx.target.groupId, institutionId, l.head.code, l.head.name, l.head.refundable, access.user.id],
          );
          heads.set(l.head.code, rows[0].id);
          ids.push(rows[0].id);
        }
        let id = st.structureId;
        if (id) {
          const now = ctx.structures.find((x) => x.id === id);
          if (now?.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', `Fee structure ${st.code} is no longer a draft; upload the file again`);
          await tx.query('update fin.fee_structures set name = $2, batch_id = $3, academic_year_id = $4, due_date = $5, updated_by = $6 where id = $1', [
            id, st.name, st.batchId, st.academicYearId, st.dueDate, access.user.id,
          ]);
          await tx.query('delete from fin.fee_structure_lines where structure_id = $1', [id]);
        } else {
          if (ctx.structures.some((x) => x.code === st.code)) throw new Problem(409, 'conflict', 'Conflict', `Fee structure ${st.code} was created meanwhile; upload the file again`);
          const { rows } = await tx.query(
            `insert into fin.fee_structures (group_id, institution_id, code, name, batch_id, academic_year_id, due_date, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
            [ctx.target.groupId, institutionId, st.code, st.name, st.batchId, st.academicYearId, st.dueDate, access.user.id],
          );
          id = rows[0].id as string;
        }
        for (const l of st.lines) {
          await tx.query('insert into fin.fee_structure_lines (structure_id, institution_id, head_id, category_id, amount) values ($1, $2, $3, $4, $5)', [
            id, institutionId, l.head.id ?? heads.get(l.head.code), l.categoryId, toDb(l.amount),
          ]);
        }
        ids.push(id!);
      }
      await after(tx, ids);
      return ids;
    });
  }

  private async structure(tx: Tx, access: AccessContext, id: string) {
    const s = await this.one(tx, access, `${STRUCTURE} where s.id = $1`, id, 'Fee structure', 'config');
    s.lines = (
      await tx.query(
        `select l.id, l.head_id as "headId", h.code as "headCode", h.name as "headName", l.category_id as "categoryId", c.code as "categoryCode",
                l.amount::float8 as amount
           from fin.fee_structure_lines l join fin.fee_heads h on h.id = l.head_id left join stu.reservation_categories c on c.id = l.category_id
          where l.structure_id = $1 order by h.name, c.code nulls first`,
        [id],
      )
    ).rows;
    return s;
  }

  private invoice(tx: Tx, access: AccessContext, id: string) {
    return this.one(tx, access, `${INVOICE} where i.id = $1`, id, 'Invoice', 'invoice');
  }

  private async invoiceDetail(tx: Tx, access: AccessContext, id: string) {
    const inv = await this.invoice(tx, access, id);
    inv.lines = (await tx.query('select head_id as "headId", head_name as head, refundable, amount::float8 as amount from fin.invoice_lines where invoice_id = $1 order by head_name', [id])).rows;
    inv.payments = (
      await tx.query(
        `select p.id, p.receipt_no as "receiptNo", p.amount::float8 as amount, p.mode, p.reference, p.paid_on as "paidOn", p.status,
                p.cancel_reason as "cancelReason", u.display_name as "receivedBy"
           from fin.payments p left join iam.users u on u.id = p.received_by where p.invoice_id = $1 order by p.created_at`,
        [id],
      )
    ).rows;
    inv.concessions = (await tx.query(`${CONCESSION} where c.invoice_id = $1 order by c.created_at`, [id])).rows;
    inv.refunds = (await tx.query(`${REFUND} where r.invoice_id = $1 order by r.created_at`, [id])).rows;
    inv.instalments = (await tx.query('select fin.plan_of($1) as j', [id])).rows[0].j;
    inv.lateFees = (
      await tx.query(
        `select f.id, f.seq, f.due_date as "dueDate", f.basis, f.days_late as "daysLate", f.amount::float8 as amount, f.status,
                f.waive_reason as "waiveReason", u.display_name as "waivedBy", f.waived_at as "waivedAt", f.created_at as "createdAt"
           from fin.late_fees f left join iam.users u on u.id = f.waived_by where f.invoice_id = $1 order by f.seq`,
        [id],
      )
    ).rows;
    return inv;
  }

  private invoiceAction(access: AccessContext, id: string, permission: string, fn: (tx: Tx, inv: Row & { version: number }) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const inv = await this.invoice(tx, access, id);
      access.assert(permission, target(inv));
      // Re-read the totals under a row lock so two clerks cannot both spend the same balance.
      const fresh = (await tx.query('select total, concession, paid, refunded, status from fin.invoices where id = $1 for update', [id])).rows[0];
      await fn(tx, { ...inv, ...fresh });
      return this.invoiceDetail(tx, access, id);
    });
  }

  private async receiptIn(tx: Tx, paymentId: string) {
    const r = (await tx.query('select fin.receipt($1) as x', [paymentId])).rows[0].x;
    if (!r) throw notFound('Receipt');
    return r;
  }

  private async today(tx: Tx, institutionId: string): Promise<string> {
    return (await tx.query(`select to_char(now() at time zone timezone, 'YYYY-MM-DD') as d from org.institutions where id = $1`, [institutionId])).rows[0].d;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private async manageIn(tx: Tx, access: AccessContext, institutionId: string) {
    const groupId = await this.groupOf(tx, institutionId);
    access.assert('fin.config.manage', { groupId, institutionId });
    return groupId;
  }

  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : 'Receipt');
        throw e;
      }
    });
  }
}
