import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const VIEW = ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.report.view'];
const MANAGE = 'lib.catalogue.manage';
const TODAY = `(now() at time zone 'Asia/Kolkata')::date`;
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const FREQUENCIES = ['weekly', 'fortnightly', 'monthly', 'bimonthly', 'quarterly', 'half_yearly', 'yearly'] as const;
export const listQuery = z.object({ institutionId: uuid });
export const claimsQuery = z.object({ institutionId: uuid, format: z.enum(['pdf', 'csv', 'xlsx']).optional() });
const editable = {
  vendor: z.string().trim().min(2).max(200),
  orderRef: z.string().trim().min(1).max(100).nullable(),
  copies: z.number().int().min(1).max(50),
  cost: z.number().min(0).max(99_999_999),
  graceDays: z.number().int().min(0).max(365),
  note: z.string().max(2000),
};
export const subscriptionCreate = z
  .strictObject({
    institutionId: uuid,
    titleId: uuid,
    startsOn: day,
    endsOn: day,
    frequency: z.enum(FREQUENCIES),
    /** When the first issue of the period is due; the start of the period if left out. */
    firstIssueOn: day.optional(),
    ...editable,
    orderRef: editable.orderRef.default(null),
    copies: editable.copies.default(1),
    cost: editable.cost.default(0),
    graceDays: editable.graceDays.default(30),
    note: editable.note.default(''),
  })
  .refine((s) => s.endsOn > s.startsOn, { path: ['endsOn'], message: 'the subscription must end after it starts' });
export const subscriptionUpdate = z.strictObject(editable).partial();
export const cancelPost = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const issueCreate = z.strictObject({ expectedOn: day, label: z.string().trim().min(1).max(100) });
export const receivePost = z.strictObject({
  receivedOn: day.optional(),
  label: z.string().trim().min(1).max(100).optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const SUB = `select s.id, s.version, s.group_id as "groupId", s.institution_id as "institutionId", s.title_id as "titleId", t.title, t.issn,
                    s.vendor, s.order_ref as "orderRef", s.starts_on::text as "startsOn", s.ends_on::text as "endsOn", s.frequency,
                    s.first_issue_on::text as "firstIssueOn", s.copies, s.cost::float8 as cost, s.grace_days as "graceDays", s.status,
                    s.cancel_reason as "cancelReason", s.note
               from lib.subscriptions s join lib.titles t on t.id = s.title_id`;
const ISSUE = `select i.id, i.version, i.expected_on::text as "expectedOn", i.label, i.special, i.status, i.received_on::text as "receivedOn",
                      i.claims, i.last_claimed_on::text as "lastClaimedOn", i.note,
                      (i.status <> 'received' and i.expected_on + s.grace_days < ${TODAY}) as "dueForClaim"
                 from lib.serial_issues i join lib.subscriptions s on s.id = i.subscription_id`;
const COLUMNS: Record<string, string> = { vendor: 'vendor', orderRef: 'order_ref', copies: 'copies', cost: 'cost', graceDays: 'grace_days', note: 'note' };

/** Journal subscriptions and serials control: expected issues, check-in and claims. */
@Injectable()
export class SerialsService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof listQuery>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `select s.id, t.title, t.issn, s.vendor, s.frequency, s.starts_on::text as "startsOn", s.ends_on::text as "endsOn", s.status, s.cost::float8 as cost,
                count(i.id)::int as issues, count(i.id) filter (where i.status = 'received')::int as received,
                count(i.id) filter (where i.status <> 'received' and i.expected_on + s.grace_days < ${TODAY})::int as "dueForClaim",
                (s.status = 'active' and s.ends_on between ${TODAY} and ${TODAY} + 60) as "renewalDue"
           from lib.subscriptions s join lib.titles t on t.id = s.title_id left join lib.serial_issues i on i.subscription_id = s.id
          where s.institution_id = $1 group by s.id, t.id order by s.status, t.title, s.starts_on desc limit 500`,
        [q.institutionId],
      );
      return { data: rows, canManage: access.hasInInstitution(MANAGE, t.groupId, q.institutionId) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof subscriptionCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      access.assert(MANAGE, t);
      const { rows } = await tx.query(
        `insert into lib.subscriptions (group_id, institution_id, title_id, vendor, order_ref, starts_on, ends_on, frequency, first_issue_on, copies, cost, grace_days, note, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) returning id`,
        [t.groupId, input.institutionId, input.titleId, input.vendor, input.orderRef, input.startsOn, input.endsOn, input.frequency,
          input.firstIssueOn ?? input.startsOn, input.copies, input.cost, input.graceDays, input.note, access.user.id],
      );
      await tx.query('select lib.lay_out_issues($1)', [rows[0].id]);
      return this.detail(tx, access, rows[0].id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof subscriptionUpdate>) {
    return this.onSub(access, id, async (tx) => {
      const sets = Object.entries(input).filter(([, v]) => v !== undefined);
      if (!sets.length) return;
      const r = await tx.query(`update lib.subscriptions set ${sets.map(([k], i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
        id, version, ...sets.map(([, v]) => v),
      ]);
      if (!r.rowCount) throw precondition();
    });
  }

  cancel(access: AccessContext, id: string, version: number, input: z.infer<typeof cancelPost>) {
    return this.onSub(access, id, async (tx) => {
      const r = await tx.query(`update lib.subscriptions set status = 'cancelled', cancel_reason = $3 where id = $1 and version = $2`, [id, version, input.reason]);
      if (!r.rowCount) throw precondition();
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const s = await this.sub(tx, access, id);
      access.assert(MANAGE, s.target);
      const r = await tx.query('delete from lib.subscriptions where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  addIssue(access: AccessContext, id: string, input: z.infer<typeof issueCreate>) {
    return this.onSub(access, id, async (tx, s) => {
      await tx.query(
        `insert into lib.serial_issues (group_id, institution_id, subscription_id, expected_on, label, special, created_by, updated_by) values ($1, $2, $3, $4, $5, true, $6, $6)`,
        [s.target.groupId, s.target.institutionId, id, input.expectedOn, input.label, access.user.id],
      );
    });
  }

  receive(access: AccessContext, issueId: string, version: number, input: z.infer<typeof receivePost>) {
    return this.onIssue(access, issueId, async (tx, i) => {
      if (i.status === 'received') throw conflict('This issue has already been received');
      const r = await tx.query(
        `update lib.serial_issues set status = 'received', received_on = coalesce($3::date, ${TODAY}), label = coalesce($4, label), note = coalesce($5, note)
          where id = $1 and version = $2`,
        [issueId, version, input.receivedOn ?? null, input.label ?? null, input.note ?? null],
      );
      if (!r.rowCount) throw precondition();
    });
  }

  /** Records that the vendor was asked for an issue that has not come. */
  claim(access: AccessContext, issueId: string, version: number) {
    return this.onIssue(access, issueId, async (tx, i) => {
      if (i.status === 'received') throw conflict('This issue has been received');
      if (i.expected_on > i.today) throw conflict('This issue is not due yet');
      const r = await tx.query(`update lib.serial_issues set status = 'claimed', claims = claims + 1, last_claimed_on = ${TODAY} where id = $1 and version = $2`, [issueId, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Puts back an issue checked in by mistake. */
  undoReceive(access: AccessContext, issueId: string, version: number) {
    return this.onIssue(access, issueId, async (tx, i) => {
      if (i.status !== 'received') throw conflict('This issue has not been received');
      const r = await tx.query(
        `update lib.serial_issues set status = case when claims > 0 then 'claimed' else 'expected' end, received_on = null where id = $1 and version = $2`,
        [issueId, version],
      );
      if (!r.rowCount) throw precondition();
    });
  }

  removeIssue(access: AccessContext, issueId: string, version: number) {
    return this.onIssue(access, issueId, async (tx) => {
      const r = await tx.query('delete from lib.serial_issues where id = $1 and version = $2', [issueId, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Issues past their grace days and not received, by vendor: the claims to send. */
  claims(access: AccessContext, q: z.infer<typeof claimsQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `select i.id, s.id as "subscriptionId", s.vendor, s.order_ref as "orderRef", t.title, t.issn, i.label, i.expected_on::text as "expectedOn",
                (${TODAY} - i.expected_on) as "daysLate", i.claims, i.last_claimed_on::text as "lastClaimedOn"
           from lib.serial_issues i join lib.subscriptions s on s.id = i.subscription_id join lib.titles t on t.id = s.title_id
          where s.institution_id = $1 and s.status = 'active' and i.status <> 'received' and i.expected_on + s.grace_days < ${TODAY}
          order by s.vendor, t.title, i.expected_on`,
        [q.institutionId],
      );
      return { data: rows };
    });
  }

  async claimsTable(access: AccessContext, q: z.infer<typeof claimsQuery>): Promise<Table> {
    const { data } = await this.claims(access, q);
    const name = await this.db.tx(access, async (tx) => (await tx.query('select name from org.institutions where id = $1', [q.institutionId])).rows[0]?.name as string);
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    return {
      title: `Journal issues to claim: ${name}`,
      subtitle: [`${data.length} issues not received after their grace days, by vendor.`, `Generated ${stamp} IST by ${access.user.displayName}.`],
      columns: [
        { key: 'vendor', label: 'Vendor', type: 'text' },
        { key: 'orderRef', label: 'Order', type: 'text' },
        { key: 'title', label: 'Journal', type: 'text' },
        { key: 'issue', label: 'Issue', type: 'text' },
        { key: 'expectedOn', label: 'Due', type: 'text' },
        { key: 'daysLate', label: 'Days late', type: 'number' },
        { key: 'claims', label: 'Claimed before', type: 'text' },
      ],
      rows: data.map((r) => ({
        vendor: r.vendor,
        orderRef: r.orderRef ?? '',
        title: `${r.title}${r.issn ? ` (ISSN ${r.issn})` : ''}`,
        issue: r.label,
        expectedOn: r.expectedOn,
        daysLate: r.daysLate,
        claims: r.claims ? `${r.claims} (last ${r.lastClaimedOn})` : 'No',
      })),
    };
  }

  private async onSub(access: AccessContext, id: string, fn: (tx: Tx, s: { target: Target }) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.sub(tx, access, id);
      access.assert(MANAGE, s.target);
      await fn(tx, s);
      return this.detail(tx, access, id);
    });
  }

  private async onIssue(access: AccessContext, issueId: string, fn: (tx: Tx, i: { status: string; expected_on: string; today: string }) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const i = (await tx.query(`select subscription_id, status, expected_on::text, ${TODAY}::text as today from lib.serial_issues where id = $1`, [issueId])).rows[0];
      if (!i) throw notFound('Issue');
      const s = await this.sub(tx, access, i.subscription_id);
      access.assert(MANAGE, s.target);
      await fn(tx, i);
      return this.detail(tx, access, i.subscription_id);
    });
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const s = await this.sub(tx, access, id);
    const issues = (await tx.query(`${ISSUE} where i.subscription_id = $1 order by i.expected_on, i.created_at`, [id])).rows;
    return {
      ...s.row,
      issues,
      received: issues.filter((i) => i.status === 'received').length,
      dueForClaim: issues.filter((i) => i.dueForClaim).length,
      canManage: access.has(MANAGE, s.target),
    };
  }

  private async sub(tx: Tx, access: AccessContext, id: string) {
    const row = (await tx.query(`${SUB} where s.id = $1`, [id])).rows[0];
    if (!row || !VIEW.some((p) => access.hasInInstitution(p, row.groupId, row.institutionId))) throw notFound('Subscription');
    return { row, target: { groupId: row.groupId as string, institutionId: row.institutionId as string } };
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!r || !VIEW.some((p) => access.hasInInstitution(p, r.group_id, institutionId))) throw notFound('Institution');
    return { groupId: r.group_id as string, institutionId } satisfies Target;
  }
}
