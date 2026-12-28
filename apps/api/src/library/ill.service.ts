import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const VIEW = ['lib.circulation.manage', 'lib.report.view'];
const MANAGE = 'lib.circulation.manage';
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export const illQuery = z.object({
  institutionId: uuid,
  direction: z.enum(['borrowing', 'lending']).optional(),
  status: z.enum(['requested', 'in_hand', 'overdue', 'returned', 'cancelled']).optional(),
});
const common = {
  institutionId: uuid,
  partner: z.string().trim().min(2).max(200),
  partnerRef: z.string().trim().min(1).max(100).nullable().default(null),
  requestedOn: day.optional(),
  note: z.string().max(2000).default(''),
};
export const illCreate = z.discriminatedUnion('direction', [
  z.strictObject({
    direction: z.literal('borrowing'),
    ...common,
    itemTitle: z.string().trim().min(1).max(500),
    itemDetails: z.string().trim().max(1000).default(''),
    borrower: z
      .strictObject({ kind: z.enum(['student', 'staff']), enrolmentId: uuid.optional(), userId: uuid.optional() })
      .refine((b) => (b.kind === 'student' ? b.enrolmentId && !b.userId : b.userId && !b.enrolmentId), 'a student needs enrolmentId, staff need userId'),
  }),
  z
    .strictObject({ direction: z.literal('lending'), ...common, copyId: uuid.optional(), accessionNo: z.string().trim().min(1).max(30).optional() })
    .refine((l) => l.copyId || l.accessionNo, { path: ['accessionNo'], message: 'give the accession number of the copy to lend' }),
]);
export const illUpdate = z
  .strictObject({
    partner: z.string().trim().min(2).max(200),
    partnerRef: z.string().trim().min(1).max(100).nullable(),
    itemTitle: z.string().trim().min(1).max(500),
    itemDetails: z.string().trim().max(1000),
    dueBackOn: day,
    charges: z.number().min(0).max(1_000_000),
    note: z.string().max(2000),
  })
  .partial();
/** Borrowing: the item has arrived. Lending: the copy has been sent. */
export const inHandPost = z.strictObject({ on: day.optional(), dueBackOn: day, charges: z.number().min(0).max(1_000_000).optional() });
export const returnPost = z.strictObject({ on: day.optional() });
export const cancelPost = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const registerQuery = z
  .object({ institutionId: uuid, from: day, to: day, format: z.enum(['pdf', 'csv', 'xlsx']).optional() })
  .refine((q) => q.to >= q.from, { path: ['to'], message: 'the period ends before it starts' });

const ROW = `select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", r.direction, r.partner, r.partner_ref as "partnerRef",
                    r.item_title as "itemTitle", r.item_details as "itemDetails", r.copy_id as "copyId", c.accession_no as "accessionNo",
                    r.borrower_kind as "borrowerKind", r.enrolment_id as "enrolmentId", r.user_id as "userId",
                    case when r.borrower_kind is not null then lib.borrower_name(r.borrower_kind, r.enrolment_id, r.user_id) end as "readerName",
                    r.status, r.requested_on::text as "requestedOn", r.in_hand_on::text as "inHandOn", r.due_back_on::text as "dueBackOn",
                    r.returned_on::text as "returnedOn", r.charges::float8 as charges, r.cancel_reason as "cancelReason", r.note,
                    (r.status = 'in_hand' and r.due_back_on < (now() at time zone 'Asia/Kolkata')::date) as overdue
               from lib.ill_requests r left join lib.copies c on c.id = r.copy_id`;
const COLUMNS: Record<string, string> = {
  partner: 'partner', partnerRef: 'partner_ref', itemTitle: 'item_title', itemDetails: 'item_details', dueBackOn: 'due_back_on', charges: 'charges', note: 'note',
};
const STATUS: Record<string, string> = { requested: 'Requested', in_hand: 'Out', returned: 'Returned', cancelled: 'Cancelled' };

/** Inter-library loans: items borrowed from partner libraries for readers, and copies lent to them. */
@Injectable()
export class IllService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof illQuery>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId);
      const status = q.status === 'overdue' ? 'in_hand' : (q.status ?? null);
      const { rows } = await tx.query(
        `${ROW} where r.institution_id = $1 and ($2::text is null or r.direction = $2) and ($3::text is null or r.status = $3)
           and (not $4 or r.due_back_on < (now() at time zone 'Asia/Kolkata')::date)
         order by (r.status in ('requested', 'in_hand')) desc, r.requested_on desc, r.id desc limit 500`,
        [q.institutionId, q.direction ?? null, status, q.status === 'overdue'],
      );
      return { data: rows, canManage: access.has(MANAGE, t) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof illCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      access.assert(MANAGE, t);
      const requestedOn = input.requestedOn ?? today();
      let id: string;
      if (input.direction === 'borrowing') {
        const b = input.borrower;
        id = (
          await tx.query(
            `insert into lib.ill_requests (group_id, institution_id, direction, partner, partner_ref, item_title, item_details, borrower_kind, enrolment_id, user_id, requested_on, note, created_by, updated_by)
             values ($1, $2, 'borrowing', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) returning id`,
            [t.groupId, input.institutionId, input.partner, input.partnerRef, input.itemTitle, input.itemDetails, b.kind, b.enrolmentId ?? null, b.userId ?? null, requestedOn, input.note, access.user.id],
          )
        ).rows[0].id;
      } else {
        const copy = input.copyId
          ? input.copyId
          : (await tx.query('select id from lib.copies where institution_id = $1 and accession_no = $2', [input.institutionId, input.accessionNo])).rows[0]?.id;
        if (!copy) throw notFound('Copy');
        id = (
          await tx.query(
            `insert into lib.ill_requests (group_id, institution_id, direction, partner, partner_ref, item_title, copy_id, requested_on, note, created_by, updated_by)
             values ($1, $2, 'lending', $3, $4, '-', $5, $6, $7, $8, $8) returning id`,
            [t.groupId, input.institutionId, input.partner, input.partnerRef, copy, requestedOn, input.note, access.user.id],
          ).catch((e) => {
            if ((e as { code?: string }).code === '23505') throw conflict('This copy is already on an open inter-library request');
            throw e;
          })
        ).rows[0].id;
      }
      return this.one(tx, access, id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.one(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof illUpdate>) {
    return this.change(access, id, version, async (r) => {
      if (r.direction === 'lending' && (input.itemTitle !== undefined || input.itemDetails !== undefined)) throw conflict('A lent item is described by its copy');
      if (input.dueBackOn !== undefined && r.status !== 'in_hand') throw conflict('The due date is set when the item is in hand');
      return input;
    });
  }

  inHand(access: AccessContext, id: string, version: number, input: z.infer<typeof inHandPost>) {
    return this.change(access, id, version, async (r) => {
      if (r.status !== 'requested') throw conflict(`This request is ${STATUS[r.status as string].toLowerCase()}`);
      return { status: 'in_hand', inHandOn: input.on ?? today(), dueBackOn: input.dueBackOn, charges: input.charges };
    });
  }

  returned(access: AccessContext, id: string, version: number, input: z.infer<typeof returnPost>) {
    return this.change(access, id, version, async (r) => {
      if (r.status !== 'in_hand') throw conflict('Only an item in hand is returned');
      return { status: 'returned', returnedOn: input.on ?? today() };
    });
  }

  cancel(access: AccessContext, id: string, version: number, input: z.infer<typeof cancelPost>) {
    return this.change(access, id, version, async (r) => {
      if (r.status !== 'requested') throw conflict('Only a request not yet in hand can be cancelled');
      return { status: 'cancelled', cancelReason: input.reason };
    });
  }

  /** The inter-library loan register of a period: every request made in it. */
  async registerTable(access: AccessContext, q: z.infer<typeof registerQuery>): Promise<Table> {
    const { rows, name } = await this.db.tx(access, async (tx) => {
      await this.institution(tx, access, q.institutionId);
      const rows = (await tx.query(`${ROW} where r.institution_id = $1 and r.requested_on between $2 and $3 order by r.requested_on, r.id`, [q.institutionId, q.from, q.to])).rows;
      return { rows, name: (await tx.query('select name from org.institutions where id = $1', [q.institutionId])).rows[0].name as string };
    });
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const n = (d: string) => rows.filter((r) => r.direction === d).length;
    return {
      title: `Inter-library loans: ${name}, ${q.from} to ${q.to}`,
      subtitle: [`${n('borrowing')} borrowed from other libraries, ${n('lending')} lent to them.`, `Generated ${stamp} IST by ${access.user.displayName}.`],
      columns: [
        { key: 'requestedOn', label: 'Requested', type: 'text' },
        { key: 'direction', label: 'Kind', type: 'text' },
        { key: 'partner', label: 'Library', type: 'text' },
        { key: 'item', label: 'Item', type: 'text' },
        { key: 'reader', label: 'For', type: 'text' },
        { key: 'dates', label: 'Out', type: 'text' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'charges', label: 'Charges', type: 'number' },
      ],
      rows: rows.map((r) => ({
        requestedOn: r.requestedOn,
        direction: r.direction === 'borrowing' ? 'Borrowed' : 'Lent',
        partner: `${r.partner}${r.partnerRef ? ` (${r.partnerRef})` : ''}`,
        item: `${r.itemTitle}${r.itemDetails ? `, ${r.itemDetails}` : ''}`,
        reader: r.readerName ?? '',
        dates: r.inHandOn ? `${r.inHandOn}, due back ${r.dueBackOn}` : '',
        status: r.status === 'returned' ? `Returned ${r.returnedOn}` : r.status === 'cancelled' ? `Cancelled: ${r.cancelReason}` : `${STATUS[r.status]}${r.overdue ? ' (overdue)' : ''}`,
        charges: r.charges,
      })),
    };
  }

  private change(access: AccessContext, id: string, version: number, decide: (r: Record<string, unknown>) => Promise<Record<string, unknown>>) {
    return this.db.tx(access, async (tx) => {
      const r = await this.row(tx, access, id);
      access.assert(MANAGE, target(r));
      const values = Object.entries(await decide(r)).filter(([, v]) => v !== undefined);
      if (values.length) {
        const col = (k: string) => COLUMNS[k] ?? { status: 'status', inHandOn: 'in_hand_on', returnedOn: 'returned_on', cancelReason: 'cancel_reason' }[k];
        const res = await tx.query(`update lib.ill_requests set ${values.map(([k], i) => `${col(k)} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
          id, version, ...values.map(([, v]) => v),
        ]);
        if (!res.rowCount) throw precondition();
      }
      return this.one(tx, access, id);
    });
  }

  private async one(tx: Tx, access: AccessContext, id: string) {
    const r = await this.row(tx, access, id);
    return { ...r, canManage: access.has(MANAGE, target(r)) };
  }

  private async row(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${ROW} where r.id = $1`, [id])).rows[0];
    if (!r || !VIEW.some((p) => access.has(p, target(r)))) throw notFound('Inter-library loan');
    return r as Record<string, unknown>;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    const t = { groupId: r?.group_id as string, institutionId } satisfies Target;
    if (!r || !VIEW.some((p) => access.has(p, t))) throw notFound('Institution');
    return t;
  }
}

const target = (r: Record<string, unknown>): Target => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });
