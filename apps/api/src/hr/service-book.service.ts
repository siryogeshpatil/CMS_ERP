import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const KINDS = [
  'appointment', 'probation', 'confirmation', 'promotion', 'increment', 'pay_revision', 'transfer', 'deputation',
  'suspension', 'reinstatement', 'penalty', 'award', 'correction', 'other',
] as const;
const KIND: Record<(typeof KINDS)[number], string> = {
  appointment: 'Appointment', probation: 'Probation', confirmation: 'Confirmation', promotion: 'Promotion', increment: 'Increment',
  pay_revision: 'Pay revision', transfer: 'Transfer', deputation: 'Deputation', suspension: 'Suspension', reinstatement: 'Reinstatement',
  penalty: 'Penalty', award: 'Award', correction: 'Correction', other: 'Other',
};
const fields = {
  effectiveOn: day,
  orderRef: z.string().trim().min(2).max(100).nullable(),
  orderDate: day.nullable(),
  particulars: z.string().trim().min(3).max(2000),
};
export const entryCreate = z
  .strictObject({
    kind: z.enum(KINDS),
    ...fields,
    orderRef: fields.orderRef.default(null),
    orderDate: fields.orderDate.default(null),
    /** For a correction: the attested entry it puts right. */
    correctsId: uuid.nullable().default(null),
  })
  .refine((e) => (e.kind === 'correction') === (e.correctsId !== null), { path: ['correctsId'], message: 'a correction names the entry it corrects, and only a correction does' });
export const entryUpdate = z.strictObject(fields).partial();
export const bookQuery = z.object({ format: z.enum(['pdf', 'csv', 'xlsx']).optional() });

const STAFF = `select s.id, s.group_id as "groupId", s.institution_id as "institutionId", s.department_id as "departmentId", s.user_id as "userId",
                      u.display_name as name, s.employee_code::text as "employeeCode", i.name as "institutionName", d.name as "departmentName",
                      s.category, s.employment, s.designation, s.joined_on::text as "joinedOn", s.approval_ref as "approvalRef", s.status,
                      s.relieved_on::text as "relievedOn", s.relieve_reason as "relieveReason"
                 from hrm.staff s join iam.users u on u.id = s.user_id join org.institutions i on i.id = s.institution_id
                 left join org.departments d on d.id = s.department_id`;
const ENTRY = `select e.id, e.version, e.kind, e.effective_on::text as "effectiveOn", e.order_ref as "orderRef", e.order_date::text as "orderDate",
                      e.particulars, e.corrects_id as "correctsId", e.attested_at as "attestedAt", a.display_name as "attestedBy",
                      w.display_name as "writtenBy", (e.attested_at is null and $2::uuid in (e.created_by, e.updated_by)) as "writtenByMe"
                 from hrm.service_entries e left join iam.users a on a.id = e.attested_by left join iam.users w on w.id = coalesce(e.updated_by, e.created_by)`;
const COLUMNS: Record<string, string> = { effectiveOn: 'effective_on', orderRef: 'order_ref', orderDate: 'order_date', particulars: 'particulars' };
type Staff = Record<string, unknown> & { id: string; groupId: string; institutionId: string; departmentId: string | null };

/** The service book of a staff member: dated, attested entries of their service, with joining, relieving, qualifications and leave. */
@Injectable()
export class ServiceBookService {
  constructor(private readonly db: DbService) {}

  get(access: AccessContext, staffId: string) {
    return this.db.tx(access, async (tx) => this.book(tx, access, await this.staff(tx, access, staffId)));
  }

  /** A staff member's own service book. */
  mine(access: AccessContext, staffId: string) {
    return this.db.tx(access, async (tx) => {
      const s = (await tx.query(`${STAFF} where s.id = $1 and s.user_id = $2`, [staffId, access.user.id])).rows[0] as Staff | undefined;
      if (!s) throw notFound('Staff member');
      return this.book(tx, access, s);
    });
  }

  create(access: AccessContext, staffId: string, input: z.infer<typeof entryCreate>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.staff(tx, access, staffId);
      this.assertKeeper(access, s);
      await tx.query(
        `insert into hrm.service_entries (group_id, institution_id, staff_id, kind, effective_on, order_ref, order_date, particulars, corrects_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
        [s.groupId, s.institutionId, staffId, input.kind, input.effectiveOn, input.orderRef, input.orderDate, input.particulars, input.correctsId, access.user.id],
      );
      return this.book(tx, access, s);
    });
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof entryUpdate>) {
    return this.onEntry(access, id, async (tx) => {
      const sets = Object.entries(input).filter(([, v]) => v !== undefined);
      if (!sets.length) return;
      const r = await tx.query(`update hrm.service_entries set ${sets.map(([k], i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
        id, version, ...sets.map(([, v]) => v),
      ]);
      if (!r.rowCount) throw precondition();
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.onEntry(access, id, async (tx) => {
      const r = await tx.query('delete from hrm.service_entries where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Attesting is the head of office's signature: by someone other than who wrote the entry, and final. */
  attest(access: AccessContext, id: string, version: number) {
    return this.onEntry(access, id, async (tx) => {
      const r = await tx.query('update hrm.service_entries set attested_at = now(), attested_by = $3 where id = $1 and version = $2', [id, version, access.user.id]);
      if (!r.rowCount) throw precondition();
    });
  }

  async table(access: AccessContext, staffId: string, own: boolean): Promise<Table> {
    const b = own ? await this.mine(access, staffId) : await this.get(access, staffId);
    const s = b.staff;
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const label = (v: unknown) => String(v).replace('_', ' ').replace(/^./, (c) => c.toUpperCase());
    const quals = b.qualifications.map((q) => `${q.degree}${q.subject ? ` (${q.subject})` : ''}, ${q.awardedBy}, ${q.year}`);
    const leave = b.leave.map((l) => `${l.leaveYear}: ${l.days} days ${l.typeName}`);
    return {
      title: `Service book: ${s.name} (${s.employeeCode}), ${s.institutionName}`,
      subtitle: [
        `${s.designation}${s.departmentName ? `, ${s.departmentName}` : ''}. ${label(s.category)}, ${label(s.employment)}. Joined ${s.joinedOn}${s.approvalRef ? `; approval ${s.approvalRef}` : ''}.${s.relievedOn ? ` Relieved ${s.relievedOn}: ${s.relieveReason}.` : ''}`,
        `Verified qualifications: ${quals.length ? quals.join('; ') : 'none'}.`,
        `Leave taken: ${leave.length ? leave.join('; ') : 'none'}.`,
        `Generated ${stamp} IST by ${access.user.displayName}. Unattested entries are marked as such.`,
      ],
      columns: [
        { key: 'date', label: 'With effect from', type: 'text' },
        { key: 'kind', label: 'Entry', type: 'text' },
        { key: 'order', label: 'Order', type: 'text' },
        { key: 'particulars', label: 'Particulars', type: 'text' },
        { key: 'attested', label: 'Attested', type: 'text' },
      ],
      rows: b.timeline.map((e) => ({
        date: e.effectiveOn,
        kind: e.title,
        order: e.orderRef ? `${e.orderRef}${e.orderDate ? ` dated ${e.orderDate}` : ''}` : '',
        particulars: e.particulars,
        attested: e.source !== 'entry' ? 'From the staff record' : e.attestedAt ? `${e.attestedBy}, ${new Date(e.attestedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}` : 'Not attested',
      })),
    };
  }

  private async onEntry(access: AccessContext, id: string, fn: (tx: Tx) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const r = (await tx.query('select staff_id from hrm.service_entries where id = $1', [id])).rows[0];
      if (!r) throw notFound('Service book entry');
      const s = await this.staff(tx, access, r.staff_id);
      this.assertKeeper(access, s);
      await fn(tx);
      return this.book(tx, access, s);
    });
  }

  private async book(tx: Tx, access: AccessContext, s: Staff) {
    const entries = (await tx.query(`${ENTRY} where e.staff_id = $1 order by e.effective_on, e.created_at`, [s.id, access.user.id])).rows;
    const qualifications = (
      await tx.query(
        `select q.level, q.degree, q.subject, q.awarded_by as "awardedBy", q.year from hrm.qualifications q
          where q.staff_id = $1 and q.verified_at is not null order by q.year`,
        [s.id],
      )
    ).rows;
    const leave = (
      await tx.query(
        `select r.leave_year as "leaveYear", t.name as "typeName", sum(r.days)::float8 as days
           from hrm.leave_requests r join hrm.leave_types t on t.id = r.leave_type_id
          where r.staff_id = $1 and r.status = 'approved' group by r.leave_year, t.name order by r.leave_year, t.name`,
        [s.id],
      )
    ).rows;
    // The book reads as one timeline: joining and relieving come from the staff record itself.
    const timeline = [
      { source: 'record', id: 'joined', effectiveOn: s.joinedOn as string, title: 'Joined', orderRef: (s.approvalRef as string | null) ?? null, orderDate: null, particulars: `Joined as ${s.designation}`, attestedAt: null, attestedBy: null },
      ...entries.map((e) => ({ source: 'entry', ...e, title: KIND[e.kind as keyof typeof KIND] })),
      ...(s.relievedOn
        ? [{ source: 'record', id: 'relieved', effectiveOn: s.relievedOn as string, title: 'Relieved', orderRef: null, orderDate: null, particulars: s.relieveReason as string, attestedAt: null, attestedBy: null }]
        : []),
    ].sort((a, b) => (a.effectiveOn < b.effectiveOn ? -1 : a.effectiveOn > b.effectiveOn ? 1 : 0));
    const own = s.userId === access.user.id;
    return {
      staff: s,
      timeline,
      entries,
      qualifications,
      leave,
      canManage: !own && access.has('hrm.staff.manage', target(s)),
    };
  }

  /** HR keeps the book, but nobody writes or attests entries in their own. */
  private assertKeeper(access: AccessContext, s: Staff) {
    access.assert('hrm.staff.manage', target(s));
    if (s.userId === access.user.id) throw forbidden('Someone else in the HR office keeps your own service book');
  }

  private async staff(tx: Tx, access: AccessContext, id: string) {
    const s = (await tx.query(`${STAFF} where s.id = $1`, [id])).rows[0] as Staff | undefined;
    if (!s || !(access.has('hrm.staff.view', target(s)) || access.has('hrm.staff.manage', target(s)))) throw notFound('Staff member');
    return s;
  }
}

const target = (s: Staff): Target & { departmentId: string | null } => ({ groupId: s.groupId, institutionId: s.institutionId, departmentId: s.departmentId });
