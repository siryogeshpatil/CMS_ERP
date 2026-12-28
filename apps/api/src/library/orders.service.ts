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
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const money = z.number().min(0).max(9_999_999);

export const orderQuery = z.object({ institutionId: uuid, status: z.enum(['draft', 'placed', 'closed', 'cancelled']).optional() });
const orderFields = {
  orderNo: z.string().trim().regex(/^[A-Za-z0-9/_-]{1,40}$/, 'letters, digits, /, _ or -, up to 40'),
  vendor: z.string().trim().min(2).max(200),
  orderedOn: day,
  note: z.string().max(2000),
};
export const orderCreate = z.strictObject({ institutionId: uuid, ...orderFields, orderedOn: day.optional(), note: orderFields.note.default('') });
export const orderUpdate = z.strictObject(orderFields).partial();
const lineFields = { quantity: z.number().int().min(1).max(500), unitPrice: money, discountPct: z.number().min(0).max(100) };
export const lineCreate = z.strictObject({ titleId: uuid, ...lineFields, discountPct: lineFields.discountPct.default(0) });
export const lineUpdate = z.strictObject(lineFields).partial();
export const receivePost = z.strictObject({
  copies: z.number().int().min(1).max(100),
  receivedOn: day.optional(),
  invoiceRef: z.string().trim().min(1).max(100).nullable().default(null),
  shelf: z.string().trim().min(1).max(50).nullable().default(null),
});
export const cancelPost = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const documentQuery = z.object({ format: z.enum(['pdf', 'csv', 'xlsx']).optional() });

const ORDER = `select o.id, o.version, o.group_id as "groupId", o.institution_id as "institutionId", o.order_no as "orderNo", o.vendor,
                      o.ordered_on::text as "orderedOn", o.status, o.placed_at as "placedAt", u.display_name as "placedBy", o.cancel_reason as "cancelReason", o.note
                 from lib.purchase_orders o left join iam.users u on u.id = o.placed_by`;
const NET = `round(l.unit_price * (100 - l.discount_pct) / 100, 2)`;
const LINE = `select l.id, l.version, l.seq, l.title_id as "titleId", t.title, t.isbn, array_to_string(t.authors, ', ') as authors, t.publisher,
                     l.quantity, l.unit_price::float8 as "unitPrice", l.discount_pct::float8 as "discountPct", ${NET}::float8 as "netPrice",
                     (${NET} * l.quantity)::float8 as amount, l.received
                from lib.po_lines l join lib.titles t on t.id = l.title_id`;
const COLUMNS: Record<string, string> = { orderNo: 'order_no', vendor: 'vendor', orderedOn: 'ordered_on', note: 'note', quantity: 'quantity', unitPrice: 'unit_price', discountPct: 'discount_pct' };

/** Purchase orders for the library: titles ordered from a vendor, and copies received against them. */
@Injectable()
export class OrdersService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof orderQuery>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `select o.id, o.order_no as "orderNo", o.vendor, o.ordered_on::text as "orderedOn", o.status,
                count(l.id)::int as titles, coalesce(sum(l.quantity), 0)::int as copies, coalesce(sum(l.received), 0)::int as received,
                coalesce(sum(${NET} * l.quantity), 0)::float8 as amount
           from lib.purchase_orders o left join lib.po_lines l on l.order_id = o.id
          where o.institution_id = $1 and ($2::text is null or o.status = $2)
          group by o.id order by o.ordered_on desc, o.id desc limit 500`,
        [q.institutionId, q.status ?? null],
      );
      return { data: rows, canManage: access.has(MANAGE, t) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof orderCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      access.assert(MANAGE, t);
      const { rows } = await tx.query(
        `insert into lib.purchase_orders (group_id, institution_id, order_no, vendor, ordered_on, note, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [t.groupId, input.institutionId, input.orderNo, input.vendor, input.orderedOn ?? today(), input.note, access.user.id],
      ).catch(dupe);
      return this.detail(tx, access, rows[0].id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof orderUpdate>) {
    return this.onOrder(access, id, (tx) => this.set(tx, 'lib.purchase_orders', id, version, input).catch(dupe));
  }

  place(access: AccessContext, id: string, version: number) {
    return this.onOrder(access, id, (tx) => this.status(tx, id, version, 'placed'));
  }

  close(access: AccessContext, id: string, version: number) {
    return this.onOrder(access, id, (tx) => this.status(tx, id, version, 'closed'));
  }

  cancel(access: AccessContext, id: string, version: number, input: z.infer<typeof cancelPost>) {
    return this.onOrder(access, id, async (tx) => {
      const r = await tx.query(`update lib.purchase_orders set status = 'cancelled', cancel_reason = $3 where id = $1 and version = $2`, [id, version, input.reason]);
      if (!r.rowCount) throw precondition();
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const o = await this.order(tx, access, id);
      access.assert(MANAGE, o.target);
      const r = await tx.query('delete from lib.purchase_orders where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  addLine(access: AccessContext, id: string, input: z.infer<typeof lineCreate>) {
    return this.onOrder(access, id, async (tx, o) => {
      await tx.query(
        `insert into lib.po_lines (group_id, institution_id, order_id, seq, title_id, quantity, unit_price, discount_pct, created_by, updated_by)
         values ($1, $2, $3, (select coalesce(max(seq), 0) + 1 from lib.po_lines where order_id = $3), $4, $5, $6, $7, $8, $8)`,
        [o.target.groupId, o.target.institutionId, id, input.titleId, input.quantity, input.unitPrice.toFixed(2), input.discountPct, access.user.id],
      ).catch((e) => {
        if ((e as { code?: string }).code === '23505') throw conflict('This title is already on the order; change its quantity instead');
        throw e;
      });
    });
  }

  updateLine(access: AccessContext, lineId: string, version: number, input: z.infer<typeof lineUpdate>) {
    return this.onLine(access, lineId, (tx) => this.set(tx, 'lib.po_lines', lineId, version, { ...input, unitPrice: input.unitPrice?.toFixed(2) }));
  }

  removeLine(access: AccessContext, lineId: string, version: number) {
    return this.onLine(access, lineId, async (tx) => {
      const r = await tx.query('delete from lib.po_lines where id = $1 and version = $2', [lineId, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Copies delivered against a line: each is catalogued at once, numbered, at the net price. */
  receive(access: AccessContext, lineId: string, version: number, input: z.infer<typeof receivePost>) {
    return this.onLine(access, lineId, async (tx, o) => {
      const l = (await tx.query(`select l.title_id, l.quantity, l.received, ${NET}::text as net from lib.po_lines l where l.id = $1`, [lineId])).rows[0];
      if (o.row.status !== 'placed') throw conflict('Place the order before receiving copies');
      if (l.received + input.copies > l.quantity) throw conflict(`Only ${l.quantity - l.received} more copies are on order for this title`);
      const on = input.receivedOn ?? today();
      if (on > today()) throw conflict('The receiving date is in the future');
      if (on < (o.row.orderedOn as string)) throw conflict('The copies cannot arrive before the order was made');
      const r = await tx.query('update lib.po_lines set received = received + $3 where id = $1 and version = $2', [lineId, version, input.copies]);
      if (!r.rowCount) throw precondition();
      await tx.query(
        `insert into lib.po_receipts (group_id, institution_id, line_id, received_on, copies, invoice_ref, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
        [o.target.groupId, o.target.institutionId, lineId, on, input.copies, input.invoiceRef, access.user.id],
      );
      const source = `${o.row.vendor}, order ${o.row.orderNo}`.slice(0, 100);
      for (let i = 0; i < input.copies; i++) {
        const c = await tx.query(
          `insert into lib.copies (group_id, institution_id, title_id, accession_no, shelf, acquired_on, source, price, note, created_by, updated_by)
           values ($1, $2, $3, null, $4, $5, $6, $7, $8, $9, $9) returning id`,
          [o.target.groupId, o.target.institutionId, l.title_id, input.shelf, on, source, l.net, input.invoiceRef ? `Invoice ${input.invoiceRef}` : null, access.user.id],
        );
        await tx.query('select lib.copy_added($1)', [c.rows[0].id]);
      }
    });
  }

  /** The order as a document for the vendor. */
  async documentTable(access: AccessContext, id: string): Promise<Table> {
    const d = await this.get(access, id);
    const name = await this.db.tx(access, async (tx) => (await tx.query('select name from org.institutions where id = $1', [d.institutionId])).rows[0]?.name as string);
    return {
      title: `Purchase order ${d.orderNo}: ${name} library`,
      subtitle: [
        `To ${d.vendor}. Ordered on ${d.orderedOn}. ${d.lines.length} titles, ${d.copies} copies, total ₹${d.amount.toFixed(2)}.`,
        d.status === 'draft' ? 'Draft: not yet placed.' : d.status === 'cancelled' ? `Cancelled: ${d.cancelReason}` : `Placed by ${d.placedBy ?? 'the library'}.`,
        ...(d.note ? [d.note] : []),
      ],
      columns: [
        { key: 'seq', label: 'No.', type: 'number' },
        { key: 'title', label: 'Title', type: 'text' },
        { key: 'isbn', label: 'ISBN', type: 'text' },
        { key: 'quantity', label: 'Copies', type: 'number' },
        { key: 'unitPrice', label: 'Price', type: 'number' },
        { key: 'discountPct', label: 'Discount %', type: 'number' },
        { key: 'amount', label: 'Amount', type: 'number' },
        { key: 'received', label: 'Received', type: 'number' },
      ],
      rows: d.lines.map((l: Record<string, string | number | null>) => ({
        seq: l.seq,
        title: `${l.title}${l.authors ? `, ${l.authors}` : ''}${l.publisher ? ` (${l.publisher})` : ''}`,
        isbn: l.isbn ?? '',
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPct: l.discountPct,
        amount: l.amount,
        received: l.received,
      })),
    };
  }

  private async status(tx: Tx, id: string, version: number, status: string) {
    const r = await tx.query('update lib.purchase_orders set status = $3 where id = $1 and version = $2', [id, version, status]);
    if (!r.rowCount) throw precondition();
  }

  private async set(tx: Tx, table: string, id: string, version: number, values: Record<string, unknown>) {
    const sets = Object.entries(values).filter(([, v]) => v !== undefined);
    if (!sets.length) return;
    const r = await tx.query(`update ${table} set ${sets.map(([k], i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
      id, version, ...sets.map(([, v]) => v),
    ]);
    if (!r.rowCount) throw precondition();
  }

  private onOrder(access: AccessContext, id: string, fn: (tx: Tx, o: Awaited<ReturnType<OrdersService['order']>>) => Promise<unknown>) {
    return this.db.tx(access, async (tx) => {
      const o = await this.order(tx, access, id);
      access.assert(MANAGE, o.target);
      await fn(tx, o);
      return this.detail(tx, access, id);
    });
  }

  private onLine(access: AccessContext, lineId: string, fn: (tx: Tx, o: Awaited<ReturnType<OrdersService['order']>>) => Promise<unknown>) {
    return this.db.tx(access, async (tx) => {
      const r = (await tx.query('select order_id from lib.po_lines where id = $1', [lineId])).rows[0];
      if (!r) throw notFound('Order line');
      const o = await this.order(tx, access, r.order_id);
      access.assert(MANAGE, o.target);
      await fn(tx, o);
      return this.detail(tx, access, r.order_id);
    });
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const o = await this.order(tx, access, id);
    const lines = (await tx.query(`${LINE} where l.order_id = $1 order by l.seq`, [id])).rows;
    const receipts = (
      await tx.query(
        `select r.id, r.line_id as "lineId", r.received_on::text as "receivedOn", r.copies, r.invoice_ref as "invoiceRef", u.display_name as "receivedBy"
           from lib.po_receipts r join lib.po_lines l on l.id = r.line_id left join iam.users u on u.id = r.created_by
          where l.order_id = $1 order by r.received_on, r.created_at`,
        [id],
      )
    ).rows;
    const sum = (k: string) => lines.reduce((s, l) => s + Number(l[k]), 0);
    return {
      ...o.row,
      lines,
      receipts,
      copies: sum('quantity'),
      received: sum('received'),
      amount: Math.round(sum('amount') * 100) / 100,
      canManage: access.has(MANAGE, o.target),
    };
  }

  private async order(tx: Tx, access: AccessContext, id: string) {
    const row = (await tx.query(`${ORDER} where o.id = $1`, [id])).rows[0];
    const target = { groupId: row?.groupId as string, institutionId: row?.institutionId as string } satisfies Target;
    if (!row || !VIEW.some((p) => access.has(p, target))) throw notFound('Purchase order');
    return { row, target };
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    const t = { groupId: r?.group_id as string, institutionId } satisfies Target;
    if (!r || !VIEW.some((p) => access.has(p, t))) throw notFound('Institution');
    return t;
  }
}

function dupe(e: unknown): never {
  if ((e as { code?: string }).code === '23505') throw conflict('Another order of this library has this number');
  throw e;
}
