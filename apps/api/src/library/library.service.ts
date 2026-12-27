import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { updateOf, uuid } from '../common/validation';

/** One title of an LB-v1 catalogue import, with the copies to add to it. */
export interface ImportedTitle {
  /** Rows with the same key are copies of one title. */
  key: string;
  /** An existing title the copies are added to, or null to create one. */
  titleId: string | null;
  material: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  publisher: string | null;
  edition: string | null;
  year: number | null;
  isbn: string | null;
  callNumber: string | null;
  subjects: string[];
  language: string | null;
  copies: { accessionNo: string | null; shelf: string | null; acquiredOn: string | null; source: string | null; price: number | null }[];
}

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

const money = z
  .number()
  .min(0)
  .max(10_000_000)
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals');
const toDb = (v: number | null | undefined) => (v === null || v === undefined ? null : v.toFixed(2));

export const MATERIALS = ['book', 'journal', 'magazine', 'thesis', 'report', 'cd_dvd', 'map', 'ebook', 'ejournal', 'database', 'other'] as const;
const DIGITAL = new Set(['ebook', 'ejournal', 'database']);
const borrowerKind = z.enum(['student', 'staff']);

/** ISBN-10 or ISBN-13 with a valid check digit; hyphens and spaces are dropped. */
const isbn = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
  .refine(isbnOk, 'not a valid ISBN-10 or ISBN-13');
export function isbnOk(v: string): boolean {
  if (/^\d{9}[\dX]$/.test(v)) {
    const sum = [...v].reduce((s, c, i) => s + (c === 'X' ? 10 : Number(c)) * (10 - i), 0);
    return sum % 11 === 0;
  }
  if (/^\d{13}$/.test(v)) {
    const sum = [...v].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  return false;
}

export const settingsPut = z.strictObject({
  institutionId: uuid,
  closedWeekdays: z.array(z.number().int().min(0).max(6)).max(7),
  remindDaysBefore: z.number().int().min(0).max(14),
  lostDefaultCharge: money,
  lostProcessingFee: money,
});

export const policyFields = z.strictObject({
  institutionId: uuid,
  borrowerKind,
  maxLoans: z.number().int().min(1).max(100),
  loanDays: z.number().int().min(1).max(365),
  maxRenewals: z.number().int().min(0).max(20),
  maxReservations: z.number().int().min(0).max(50),
  holdDays: z.number().int().min(1).max(30),
  finePerDay: money,
  fineGraceDays: z.number().int().min(0).max(60),
  fineCap: money.nullable(),
  blockFinesAbove: money.nullable(),
  blockWhenOverdue: z.boolean(),
});
export const policyUpdate = updateOf(policyFields.omit({ institutionId: true, borrowerKind: true }));

const text = (max: number) => z.string().trim().min(1).max(max);
export const titleFields = z.strictObject({
  institutionId: uuid,
  material: z.enum(MATERIALS),
  title: text(500),
  subtitle: text(500).nullable().default(null),
  authors: z.array(text(200)).max(20).default([]),
  publisher: text(200).nullable().default(null),
  edition: text(50).nullable().default(null),
  year: z.number().int().min(1000).max(2200).nullable().default(null),
  isbn: isbn.nullable().default(null),
  issn: z.string().trim().toUpperCase().regex(/^\d{4}-\d{3}[\dX]$/, 'like 1234-567X').nullable().default(null),
  callNumber: text(50).nullable().default(null),
  subjects: z.array(text(100)).max(20).default([]),
  language: text(40).nullable().default(null),
  description: z.string().trim().max(4000).default(''),
  url: z.url({ protocol: /^https$/ }).max(2000).nullable().default(null),
  accessNote: text(500).nullable().default(null),
});
export const titleUpdate = updateOf(titleFields.omit({ institutionId: true })).extend({ active: z.boolean().optional() });

export const copiesPost = z.strictObject({
  accessionNo: z.string().trim().regex(/^[A-Za-z0-9/_-]{1,30}$/, 'letters, digits, /, _ or -, up to 30').optional(),
  count: z.number().int().min(1).max(50).default(1),
  shelf: text(50).nullable().default(null),
  acquiredOn: z.iso.date().nullable().default(null),
  source: text(100).nullable().default(null),
  price: money.nullable().default(null),
  note: text(500).nullable().default(null),
});
export const copyUpdate = z.strictObject({
  shelf: text(50).nullable().optional(),
  acquiredOn: z.iso.date().nullable().optional(),
  source: text(100).nullable().optional(),
  price: money.nullable().optional(),
  note: text(500).nullable().optional(),
});
export const copyStatusPost = z.strictObject({
  status: z.enum(['available', 'damaged', 'lost', 'withdrawn']),
  note: z.string().trim().max(500).optional(),
});

const borrower = z
  .strictObject({ kind: borrowerKind, enrolmentId: uuid.optional(), userId: uuid.optional() })
  .refine((b) => (b.kind === 'student' ? b.enrolmentId && !b.userId : b.userId && !b.enrolmentId), 'a student needs enrolmentId, staff need userId');
export const issuePost = z
  .strictObject({ copyId: uuid.optional(), institutionId: uuid.optional(), accessionNo: z.string().trim().min(1).max(30).optional(), borrower })
  .refine((b) => b.copyId || (b.institutionId && b.accessionNo), 'give copyId, or institutionId and accessionNo');
export const returnPost = z
  .strictObject({
    copyId: uuid.optional(),
    institutionId: uuid.optional(),
    accessionNo: z.string().trim().min(1).max(30).optional(),
    damageCharge: money.optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((b) => b.copyId || (b.institutionId && b.accessionNo), 'give copyId, or institutionId and accessionNo');
export const lostPost = z.strictObject({ note: z.string().trim().max(500).optional() });
export const reservePost = z.strictObject({ titleId: uuid, borrower });
export const reasonPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });
export const finePayPost = z.strictObject({
  mode: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'cheque']),
  reference: z.string().trim().min(2).max(100).optional(),
});
export const borrowerQuery = z.object({ institutionId: uuid, kind: borrowerKind, enrolmentId: uuid.optional(), userId: uuid.optional() });
export const titleQuery = z.object({
  institutionId: uuid.optional(),
  q: z.string().trim().max(200).optional(),
  material: z.enum(MATERIALS).optional(),
  active: z.enum(['true', 'false']).optional(),
});
export const loanQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['on_loan', 'overdue', 'returned', 'lost']).optional(),
  q: z.string().trim().max(100).optional(),
});
export const reservationQuery = z.object({ institutionId: uuid.optional(), status: z.enum(['waiting', 'ready', 'fulfilled', 'cancelled', 'expired']).optional() });
export const fineQuery = z.object({ institutionId: uuid.optional(), status: z.enum(['due', 'paid', 'waived']).optional() });
export const reportQuery = z.object({ institutionId: uuid, from: z.iso.date(), to: z.iso.date() });
export const searchQuery = z.object({ q: z.string().trim().max(200).optional(), material: z.enum(MATERIALS).optional() });

type Row = Record<string, unknown>;
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });

const TITLE = `
  select t.id, t.version, t.group_id as "groupId", t.institution_id as "institutionId", t.material, t.title, t.subtitle, t.authors,
         t.publisher, t.edition, t.pub_year as year, t.isbn, t.issn, t.call_number as "callNumber", t.subjects, t.language, t.description,
         t.url, t.access_note as "accessNote", t.active, lib.is_digital(t.material) as digital,
         (select count(*)::int from lib.copies c where c.title_id = t.id and c.status in ('available', 'on_loan', 'on_hold')) as "inCirculation",
         (select count(*)::int from lib.copies c where c.title_id = t.id and c.status = 'available') as available,
         (select count(*)::int from lib.reservations r where r.title_id = t.id and r.status = 'waiting') as waiting
    from lib.titles t`;
const COPY = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.title_id as "titleId", t.title, c.accession_no as "accessionNo",
         c.status, c.shelf, c.acquired_on as "acquiredOn", c.source, c.price::float8 as price, c.note,
         l.id as "loanId", l.due_on as "dueOn", l.borrower_kind as "borrowerKind", lib.borrower_name(l.borrower_kind, l.enrolment_id, l.user_id) as "borrowerName",
         lib.borrower_code(l.borrower_kind, l.enrolment_id, l.user_id) as "borrowerCode",
         r.id as "reservationId", r.hold_until as "holdUntil", lib.borrower_name(r.borrower_kind, r.enrolment_id, r.user_id) as "heldFor"
    from lib.copies c join lib.titles t on t.id = c.title_id
    left join lib.loans l on l.copy_id = c.id and l.status = 'on_loan'
    left join lib.reservations r on r.copy_id = c.id and r.status = 'ready'`;
const LOAN = `
  select l.id, l.version, l.group_id as "groupId", l.institution_id as "institutionId", l.copy_id as "copyId", c.accession_no as "accessionNo",
         l.title_id as "titleId", t.title, l.borrower_kind as "borrowerKind", l.enrolment_id as "enrolmentId", l.user_id as "userId",
         lib.borrower_name(l.borrower_kind, l.enrolment_id, l.user_id) as "borrowerName", lib.borrower_code(l.borrower_kind, l.enrolment_id, l.user_id) as "borrowerCode",
         l.status, l.issued_at as "issuedAt", iu.display_name as "issuedBy", l.due_on as "dueOn", l.renewals, l.closed_at as "closedAt",
         (l.status = 'on_loan' and l.due_on < (now() at time zone i.timezone)::date) as overdue, l.note
    from lib.loans l join lib.copies c on c.id = l.copy_id join lib.titles t on t.id = l.title_id
    join org.institutions i on i.id = l.institution_id left join iam.users iu on iu.id = l.issued_by`;
const RESERVATION = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", r.title_id as "titleId", t.title,
         r.borrower_kind as "borrowerKind", lib.borrower_name(r.borrower_kind, r.enrolment_id, r.user_id) as "borrowerName",
         lib.borrower_code(r.borrower_kind, r.enrolment_id, r.user_id) as "borrowerCode", r.status, c.accession_no as "accessionNo",
         r.hold_until as "holdUntil", r.created_at as "createdAt", r.closed_at as "closedAt", r.close_reason as "closeReason",
         case when r.status = 'waiting' then (select count(*)::int from lib.reservations q where q.title_id = r.title_id and q.status = 'waiting' and q.created_at <= r.created_at) end as position
    from lib.reservations r join lib.titles t on t.id = r.title_id left join lib.copies c on c.id = r.copy_id`;
const FINE = `
  select f.id, f.version, f.group_id as "groupId", f.institution_id as "institutionId", f.loan_id as "loanId", t.title, c.accession_no as "accessionNo",
         f.borrower_kind as "borrowerKind", f.enrolment_id as "enrolmentId", f.user_id as "userId",
         lib.borrower_name(f.borrower_kind, f.enrolment_id, f.user_id) as "borrowerName",
         lib.borrower_code(f.borrower_kind, f.enrolment_id, f.user_id) as "borrowerCode", f.kind, f.amount::float8 as amount, f.days_late as "daysLate",
         f.status, f.receipt_no as "receiptNo", f.paid_mode as "paidMode", f.paid_reference as "paidReference", f.waive_reason as "waiveReason",
         f.settled_at as "settledAt", su.display_name as "settledBy", f.created_at as "createdAt"
    from lib.fines f left join lib.loans l on l.id = f.loan_id left join lib.titles t on t.id = l.title_id left join lib.copies c on c.id = l.copy_id
    left join iam.users su on su.id = f.settled_by`;

const SWEEP_EVERY_MS = 60 * 60_000;

/** LIB-01: catalogue and digital resources, copies, issue, return, renewal, reservations, fines and the library report. */
@Injectable()
export class LibraryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Library');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`Library sweep failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Expires holds not collected in time and sends due and overdue reminders, across all institutions. */
  async sweep(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select lib.sweep() as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ settings and rules

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      const t = { groupId, institutionId };
      if (!access.has('lib.config.manage', t) && !access.has('lib.circulation.manage', t)) throw notFound('Institution');
      const s = (
        await tx.query(
          `select version, closed_weekdays as "closedWeekdays", remind_days_before as "remindDaysBefore",
                  lost_default_charge::float8 as "lostDefaultCharge", lost_processing_fee::float8 as "lostProcessingFee"
             from lib.settings where institution_id = $1`,
          [institutionId],
        )
      ).rows[0];
      const policies = (await tx.query(`${this.policySql()} where p.institution_id = $1 order by p.borrower_kind`, [institutionId])).rows;
      return { institutionId, groupId, settings: s ?? null, policies };
    });
  }

  putSettings(access: AccessContext, version: number | null, input: z.infer<typeof settingsPut>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('lib.config.manage', { groupId, institutionId: input.institutionId });
      const days = [...new Set(input.closedWeekdays)].sort();
      if (days.length === 7) throw invalid('The library must be open on at least one day of the week');
      const exists = (await tx.query('select version from lib.settings where institution_id = $1', [input.institutionId])).rows[0];
      const vals = [input.institutionId, days, input.remindDaysBefore, toDb(input.lostDefaultCharge), toDb(input.lostProcessingFee), access.user.id];
      if (!exists) {
        await tx.query(
          `insert into lib.settings (institution_id, group_id, closed_weekdays, remind_days_before, lost_default_charge, lost_processing_fee, created_by, updated_by)
           values ($1, $7, $2, $3, $4, $5, $6, $6)`,
          [...vals, groupId],
        );
      } else {
        if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
        const r = await tx.query(
          `update lib.settings set closed_weekdays = $2, remind_days_before = $3, lost_default_charge = $4, lost_processing_fee = $5, updated_by = $6
            where institution_id = $1 and version = $7`,
          [...vals, version],
        );
        if (!r.rowCount) throw precondition();
      }
    }).then(() => this.getSettings(access, input.institutionId));
  }

  createPolicy(access: AccessContext, input: z.infer<typeof policyFields>) {
    this.checkPolicy(input);
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('lib.config.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into lib.policies (group_id, institution_id, borrower_kind, max_loans, loan_days, max_renewals, max_reservations, hold_days,
                                   fine_per_day, fine_grace_days, fine_cap, block_fines_above, block_when_overdue, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) returning id`,
        [groupId, input.institutionId, input.borrowerKind, input.maxLoans, input.loanDays, input.maxRenewals, input.maxReservations, input.holdDays,
          toDb(input.finePerDay), input.fineGraceDays, toDb(input.fineCap), toDb(input.blockFinesAbove), input.blockWhenOverdue, access.user.id],
      );
      return this.policy(tx, rows[0].id);
    });
  }

  updatePolicy(access: AccessContext, id: string, version: number, input: z.infer<typeof policyUpdate>) {
    return this.db.tx(access, async (tx) => {
      const p = await this.policy(tx, id);
      access.assert('lib.config.manage', target(p));
      const v = { ...p, ...input } as unknown as z.infer<typeof policyFields>;
      this.checkPolicy(v);
      const r = await tx.query(
        `update lib.policies set max_loans = $3, loan_days = $4, max_renewals = $5, max_reservations = $6, hold_days = $7, fine_per_day = $8,
                fine_grace_days = $9, fine_cap = $10, block_fines_above = $11, block_when_overdue = $12, updated_by = $13
          where id = $1 and version = $2`,
        [id, version, v.maxLoans, v.loanDays, v.maxRenewals, v.maxReservations, v.holdDays, toDb(v.finePerDay), v.fineGraceDays, toDb(v.fineCap),
          toDb(v.blockFinesAbove), v.blockWhenOverdue, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.policy(tx, id);
    });
  }

  // ------------------------------------------------------------ catalogue

  listTitles(access: AccessContext, q: z.infer<typeof titleQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${TITLE}
          where ($1::uuid is null or t.institution_id = $1) and ($2::lib.material is null or t.material = $2)
            and ($3::boolean is null or t.active = $3)
            and ($4::text is null or t.title ilike '%' || $4 || '%' or coalesce(t.subtitle, '') ilike '%' || $4 || '%'
                 or array_to_string(t.authors, ' ') ilike '%' || $4 || '%' or array_to_string(t.subjects, ' ') ilike '%' || $4 || '%'
                 or coalesce(t.publisher, '') ilike '%' || $4 || '%' or coalesce(t.call_number, '') ilike $4 || '%'
                 or t.isbn = regexp_replace(upper($4), '[^0-9X]', '', 'g')
                 or exists (select 1 from lib.copies c where c.title_id = t.id and upper(c.accession_no) = upper($4)))
          order by t.active desc, t.title limit 500`,
        [q.institutionId ?? null, q.material ?? null, q.active === undefined ? null : q.active === 'true', q.q || null],
      );
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  getTitle(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.titleDetail(tx, access, id));
  }

  createTitle(access: AccessContext, input: z.infer<typeof titleFields>) {
    this.checkTitle(input);
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('lib.catalogue.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into lib.titles (group_id, institution_id, material, title, subtitle, authors, publisher, edition, pub_year, isbn, issn, call_number,
                                 subjects, language, description, url, access_note, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $18) returning id`,
        [groupId, input.institutionId, input.material, input.title, input.subtitle, input.authors, input.publisher, input.edition, input.year,
          input.isbn, input.issn, input.callNumber, input.subjects, input.language, input.description, input.url, input.accessNote, access.user.id],
      );
      return this.titleDetail(tx, access, rows[0].id);
    });
  }

  updateTitle(access: AccessContext, id: string, version: number, input: z.infer<typeof titleUpdate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.title(tx, access, id);
      access.assert('lib.catalogue.manage', target(t));
      const v = { ...t, ...input } as unknown as z.infer<typeof titleFields> & { active: boolean };
      this.checkTitle(v);
      const r = await tx.query(
        `update lib.titles set material = $3, title = $4, subtitle = $5, authors = $6, publisher = $7, edition = $8, pub_year = $9, isbn = $10,
                issn = $11, call_number = $12, subjects = $13, language = $14, description = $15, url = $16, access_note = $17, active = $18, updated_by = $19
          where id = $1 and version = $2`,
        [id, version, v.material, v.title, v.subtitle, v.authors, v.publisher, v.edition, v.year, v.isbn, v.issn, v.callNumber, v.subjects, v.language,
          v.description, v.url, v.accessNote, v.active, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.titleDetail(tx, access, id);
    });
  }

  addCopies(access: AccessContext, titleId: string, input: z.infer<typeof copiesPost>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.title(tx, access, titleId);
      access.assert('lib.catalogue.manage', target(t));
      if (t.digital) throw new Problem(409, 'conflict', 'Conflict', 'A digital resource has no copies to lend');
      if (input.accessionNo && input.count !== 1) throw invalid('Give an accession number for one copy, or leave it out to number several');
      for (let i = 0; i < input.count; i++) {
        const acc = input.accessionNo ?? null; // the database numbers it
        const { rows } = await tx.query(
          `insert into lib.copies (group_id, institution_id, title_id, accession_no, shelf, acquired_on, source, price, note, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
          [t.groupId, t.institutionId, titleId, acc, input.shelf, input.acquiredOn, input.source, toDb(input.price), input.note, access.user.id],
        );
        await tx.query('select lib.copy_added($1)', [rows[0].id]);
      }
      return this.titleDetail(tx, access, titleId);
    });
  }

  // ------------------------------------------------------------ catalogue from Excel (LB-v1)

  /** What an LB-v1 import for an institution needs: the institution and its printed titles. */
  async importContext(tx: Tx, access: AccessContext, institutionId: string) {
    const groupId = await this.groupOf(tx, institutionId);
    access.assert('lib.catalogue.manage', { groupId, institutionId });
    return {
      target: { groupId, institutionId },
      institution: (await tx.query('select code, name from org.institutions where id = $1', [institutionId])).rows[0] as { code: string; name: string },
      titles: (
        await tx.query(
          `select id, title, edition, authors, isbn, lib.is_digital(material) as digital from lib.titles where institution_id = $1`,
          [institutionId],
        )
      ).rows as { id: string; title: string; edition: string | null; authors: string[]; isbn: string | null; digital: boolean }[],
      materials: MATERIALS.filter((m) => !DIGITAL.has(m)),
    };
  }

  /** Which of these accession numbers the institution already uses (in upper case). */
  async accessionsTaken(tx: Tx, institutionId: string, numbers: string[]): Promise<Set<string>> {
    if (!numbers.length) return new Set();
    const { rows } = await tx.query('select upper(accession_no) as n from lib.copies where institution_id = $1 and upper(accession_no) = any($2::text[])', [
      institutionId,
      numbers.map((n) => n.toUpperCase()),
    ]);
    return new Set(rows.map((r) => r.n as string));
  }

  /** Writes LB-v1 rows: new titles, then their copies (numbered by the database when the file leaves the number out). */
  importCatalogue(access: AccessContext, institutionId: string, list: ImportedTitle[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, institutionId);
      const known = new Set(ctx.titles.filter((t) => !t.digital).map((t) => t.id));
      const given = list.flatMap((t) => t.copies.map((c) => c.accessionNo).filter((n): n is string => !!n));
      const taken = await this.accessionsTaken(tx, institutionId, given);
      if (taken.size) throw new Problem(409, 'conflict', 'Conflict', `Accession no. ${[...taken][0]} was used meanwhile; upload the file again`);
      const ids: string[] = [];
      const made = new Map<string, string>();
      for (const t of list) {
        let titleId = t.titleId ?? made.get(t.key) ?? null;
        if (t.titleId) {
          if (!known.has(t.titleId)) throw new Problem(409, 'conflict', 'Conflict', `"${t.title}" changed meanwhile; upload the file again`);
        } else if (!titleId) {
          if (t.isbn && ctx.titles.some((x) => x.isbn === t.isbn)) throw new Problem(409, 'conflict', 'Conflict', `ISBN ${t.isbn} was catalogued meanwhile; upload the file again`);
          const { rows } = await tx.query(
            `insert into lib.titles (group_id, institution_id, material, title, subtitle, authors, publisher, edition, pub_year, isbn, call_number, subjects, language, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) returning id`,
            [ctx.target.groupId, institutionId, t.material, t.title, t.subtitle, t.authors, t.publisher, t.edition, t.year, t.isbn, t.callNumber, t.subjects, t.language, access.user.id],
          );
          titleId = rows[0].id as string;
          made.set(t.key, titleId);
          ids.push(titleId);
        }
        for (const c of t.copies) {
          const { rows } = await tx.query(
            `insert into lib.copies (group_id, institution_id, title_id, accession_no, shelf, acquired_on, source, price, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) returning id`,
            [ctx.target.groupId, institutionId, titleId, c.accessionNo, c.shelf, c.acquiredOn, c.source, toDb(c.price), access.user.id],
          );
          await tx.query('select lib.copy_added($1)', [rows[0].id]);
          ids.push(rows[0].id);
        }
      }
      await after(tx, ids);
      return ids;
    });
  }

  findCopy(access: AccessContext, institutionId: string, accessionNo: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${COPY} where c.institution_id = $1 and upper(c.accession_no) = upper($2)`, [institutionId, accessionNo]);
      if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Copy');
      return rows[0];
    });
  }

  updateCopy(access: AccessContext, id: string, version: number, input: z.infer<typeof copyUpdate>) {
    return this.db.tx(access, async (tx) => {
      const c = await this.copy(tx, access, id);
      access.assert('lib.catalogue.manage', target(c));
      const v = { ...c, ...input };
      const r = await tx.query(
        'update lib.copies set shelf = $3, acquired_on = $4, source = $5, price = $6, note = $7, updated_by = $8 where id = $1 and version = $2',
        [id, version, v.shelf, v.acquiredOn, v.source, toDb(v.price as number | null), v.note, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.copy(tx, access, id);
    });
  }

  setCopyStatus(access: AccessContext, id: string, version: number, input: z.infer<typeof copyStatusPost>) {
    return this.run(access, 'Copy', async (tx) => {
      const c = await this.copy(tx, access, id);
      access.assert('lib.catalogue.manage', target(c));
      const ok = (await tx.query('select lib.set_copy_status($1, $2, $3, $4) as ok', [id, version, input.status, input.note ?? null])).rows[0].ok;
      if (!ok) throw precondition();
      return this.copy(tx, access, id);
    });
  }

  // ------------------------------------------------------------ circulation

  findBorrowers(access: AccessContext, institutionId: string, q: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('lib.circulation.manage', { groupId, institutionId });
      const { rows } = await tx.query(
        `select kind, enrolment_id as "enrolmentId", user_id as "userId", name, code, detail, open_loans as "openLoans", unpaid::float8 as unpaid
           from lib.find_borrowers($1, $2)`,
        [institutionId, q],
      );
      return { data: rows };
    });
  }

  getBorrower(access: AccessContext, q: z.infer<typeof borrowerQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      const t = { groupId, institutionId: q.institutionId };
      if (!access.has('lib.circulation.manage', t) && !access.has('lib.fine.collect', t)) throw notFound('Borrower');
      const b = (await tx.query('select lib.borrower($1, $2, $3, $4) as b', [q.institutionId, q.kind, q.enrolmentId ?? null, q.userId ?? null])).rows[0].b;
      if (!b) throw notFound('Borrower');
      return b;
    });
  }

  issue(access: AccessContext, input: z.infer<typeof issuePost>) {
    return this.run(access, 'Copy', async (tx) => {
      const c = input.copyId ? await this.copy(tx, access, input.copyId) : await this.copyByAccession(tx, access, input.institutionId!, input.accessionNo!);
      access.assert('lib.circulation.manage', target(c));
      const id = (
        await tx.query('select lib.issue($1, $2, $3, $4) as id', [c.id, input.borrower.kind, input.borrower.enrolmentId ?? null, input.borrower.userId ?? null])
      ).rows[0].id;
      return this.loan(tx, access, id);
    });
  }

  returnCopy(access: AccessContext, input: z.infer<typeof returnPost>) {
    return this.run(access, 'Copy', async (tx) => {
      const c = input.copyId ? await this.copy(tx, access, input.copyId) : await this.copyByAccession(tx, access, input.institutionId!, input.accessionNo!);
      access.assert('lib.circulation.manage', target(c));
      const r = (await tx.query('select lib.return_copy($1, $2, $3) as r', [c.id, toDb(input.damageCharge ?? 0), input.note ?? null])).rows[0].r;
      const fines = (await tx.query(`${FINE} where f.loan_id = $1 order by f.created_at`, [r.loanId])).rows;
      return { ...r, loan: await this.loan(tx, access, r.loanId), fines, copy: await this.copy(tx, access, c.id) };
    });
  }

  renew(access: AccessContext, id: string) {
    return this.run(access, 'Loan', async (tx) => {
      const l = await this.loan(tx, access, id);
      access.assert('lib.circulation.manage', target(l));
      await tx.query('select lib.renew($1)', [id]);
      return this.loan(tx, access, id);
    });
  }

  markLost(access: AccessContext, id: string, note?: string) {
    return this.run(access, 'Loan', async (tx) => {
      const l = await this.loan(tx, access, id);
      access.assert('lib.circulation.manage', target(l));
      const r = (await tx.query('select lib.mark_lost($1, $2) as r', [id, note ?? null])).rows[0].r;
      const fines = (await tx.query(`${FINE} where f.loan_id = $1 order by f.created_at`, [id])).rows;
      return { ...r, loan: await this.loan(tx, access, id), fines };
    });
  }

  listLoans(access: AccessContext, q: z.infer<typeof loanQuery>) {
    const status: Record<string, string> = {
      on_loan: `l.status = 'on_loan'`,
      overdue: `l.status = 'on_loan' and l.due_on < (now() at time zone i.timezone)::date`,
      returned: `l.status = 'returned'`,
      lost: `l.status = 'lost'`,
    };
    return this.list(
      access,
      `${LOAN} where ($1::uuid is null or l.institution_id = $1) ${q.status ? `and ${status[q.status]}` : ''}
          and ($2::text is null or t.title ilike '%' || $2 || '%' or c.accession_no ilike $2 || '%'
               or lib.borrower_name(l.borrower_kind, l.enrolment_id, l.user_id) ilike '%' || $2 || '%'
               or lib.borrower_code(l.borrower_kind, l.enrolment_id, l.user_id) ilike '%' || $2 || '%')
        order by case when l.status = 'on_loan' then 0 else 1 end, l.due_on, l.issued_at desc limit 1000`,
      [q.institutionId ?? null, q.q || null],
      ['lib.circulation.manage', 'lib.report.view'],
    );
  }

  reserve(access: AccessContext, input: z.infer<typeof reservePost>) {
    return this.run(access, 'Title', async (tx) => {
      const t = await this.title(tx, access, input.titleId);
      access.assert('lib.circulation.manage', target(t));
      const id = (
        await tx.query('select lib.reserve($1, $2, $3, $4) as id', [t.id, input.borrower.kind, input.borrower.enrolmentId ?? null, input.borrower.userId ?? null])
      ).rows[0].id;
      return this.reservation(tx, access, id);
    });
  }

  listReservations(access: AccessContext, q: z.infer<typeof reservationQuery>) {
    return this.list(
      access,
      `${RESERVATION} where ($1::uuid is null or r.institution_id = $1) and ($2::lib.reservation_status is null or r.status = $2)
        order by case r.status when 'ready' then 0 when 'waiting' then 1 else 2 end, r.created_at limit 1000`,
      [q.institutionId ?? null, q.status ?? null],
      ['lib.circulation.manage'],
    );
  }

  cancelReservation(access: AccessContext, id: string, reason: string) {
    return this.run(access, 'Reservation', async (tx) => {
      const r = await this.reservation(tx, access, id);
      access.assert('lib.circulation.manage', target(r));
      await tx.query('select lib.cancel_reservation($1, $2)', [id, reason]);
      return this.reservation(tx, access, id);
    });
  }

  // ------------------------------------------------------------ fines

  listFines(access: AccessContext, q: z.infer<typeof fineQuery>) {
    return this.list(
      access,
      `${FINE} where ($1::uuid is null or f.institution_id = $1) and ($2::lib.fine_status is null or f.status = $2)
        order by case f.status when 'due' then 0 else 1 end, f.created_at desc limit 1000`,
      [q.institutionId ?? null, q.status ?? null],
      ['lib.fine.collect', 'lib.fine.waive', 'lib.circulation.manage', 'lib.report.view'],
    );
  }

  payFine(access: AccessContext, id: string, version: number, input: z.infer<typeof finePayPost>) {
    if (input.mode !== 'cash' && !input.reference) throw invalid('Give the transaction or cheque reference');
    return this.run(access, 'Fine', async (tx) => {
      const f = await this.fine(tx, access, id);
      access.assert('lib.fine.collect', target(f));
      const no = (await tx.query('select lib.pay_fine($1, $2, $3, $4) as n', [id, version, input.mode, input.reference ?? null])).rows[0].n;
      if (!no) throw precondition();
      return this.receiptIn(tx, id);
    });
  }

  waiveFine(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, 'Fine', async (tx) => {
      const f = await this.fine(tx, access, id);
      access.assert('lib.fine.waive', target(f));
      const ok = (await tx.query('select lib.waive_fine($1, $2, $3) as ok', [id, version, reason])).rows[0].ok;
      if (!ok) throw precondition();
      return this.fine(tx, access, id);
    });
  }

  receipt(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.fine(tx, access, id);
      return this.receiptIn(tx, id);
    });
  }

  // ------------------------------------------------------------ report

  report(access: AccessContext, q: z.infer<typeof reportQuery>) {
    if (q.to < q.from) throw invalid('The end date is before the start date');
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      access.assert('lib.report.view', { groupId, institutionId: q.institutionId });
      const p = [q.institutionId, q.from, q.to];
      const inRange = (col: string) => `(${col} at time zone i.timezone)::date between $2 and $3`;
      const one = async (sql: string, params: unknown[] = p) => (await tx.query(sql, params)).rows;
      const [catalogue] = await one(
        `select (select count(*)::int from lib.titles where institution_id = $1 and active and not lib.is_digital(material)) as "printTitles",
                (select count(*)::int from lib.titles where institution_id = $1 and active and lib.is_digital(material)) as "digitalResources",
                (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*)::int as n from lib.copies where institution_id = $1 group by status) s) as copies`,
        [q.institutionId],
      );
      const [circulation] = await one(
        `select (select count(*)::int from lib.loans l join org.institutions i on i.id = l.institution_id where l.institution_id = $1 and ${inRange('l.issued_at')}) as issued,
                (select count(*)::int from lib.loans l join org.institutions i on i.id = l.institution_id where l.institution_id = $1 and l.status = 'returned' and ${inRange('l.closed_at')}) as returned,
                (select count(*)::int from lib.loans l join org.institutions i on i.id = l.institution_id where l.institution_id = $1 and l.status = 'lost' and ${inRange('l.closed_at')}) as lost,
                (select count(*)::int from lib.loans l join org.institutions i on i.id = l.institution_id where l.institution_id = $1 and l.status = 'on_loan') as "onLoanNow",
                (select count(*)::int from lib.loans l join org.institutions i on i.id = l.institution_id where l.institution_id = $1 and l.status = 'on_loan'
                    and l.due_on < (now() at time zone i.timezone)::date) as "overdueNow",
                (select count(*)::int from lib.reservations where institution_id = $1 and status in ('waiting', 'ready')) as "openReservations"`,
      );
      const byBorrower = await one(
        `select l.borrower_kind as "borrowerKind", count(*)::int as issued from lib.loans l join org.institutions i on i.id = l.institution_id
          where l.institution_id = $1 and ${inRange('l.issued_at')} group by 1 order by 1`,
      );
      const topTitles = await one(
        `select t.id, t.title, count(*)::int as issued from lib.loans l join lib.titles t on t.id = l.title_id join org.institutions i on i.id = l.institution_id
          where l.institution_id = $1 and ${inRange('l.issued_at')} group by t.id, t.title order by 3 desc, 2 limit 10`,
      );
      const fines = await one(
        `select f.kind, sum(f.amount) filter (where ${inRange('f.created_at')})::float8 as raised,
                sum(f.amount) filter (where f.status = 'paid' and ${inRange('f.settled_at')})::float8 as collected,
                sum(f.amount) filter (where f.status = 'waived' and ${inRange('f.settled_at')})::float8 as waived,
                sum(f.amount) filter (where f.status = 'due')::float8 as outstanding
           from lib.fines f join org.institutions i on i.id = f.institution_id where f.institution_id = $1 group by f.kind order by f.kind`,
      );
      const overdue = await one(
        `${LOAN} where l.institution_id = $1 and l.status = 'on_loan' and l.due_on < (now() at time zone i.timezone)::date order by l.due_on limit 200`,
        [q.institutionId],
      );
      return { ...q, catalogue, circulation, byBorrower, topTitles, fines: fines.map((f) => ({ ...f, raised: f.raised ?? 0, collected: f.collected ?? 0, waived: f.waived ?? 0, outstanding: f.outstanding ?? 0 })), overdue };
    });
  }

  // ------------------------------------------------------------ borrowers' own view

  myLibrary(access: AccessContext, enrolmentId: string) {
    return this.mine(access, 'Loan', async (tx) => (await tx.query('select portal.my_library($1) as x', [enrolmentId])).rows[0].x);
  }

  mySearch(access: AccessContext, enrolmentId: string, q: z.infer<typeof searchQuery>) {
    return this.mine(access, 'Title', async (tx) => ({
      data: (await tx.query('select portal.library_search($1, $2, $3) as x', [enrolmentId, q.q ?? '', q.material ?? ''])).rows[0].x,
    }));
  }

  myReserve(access: AccessContext, enrolmentId: string, titleId: string) {
    return this.mine(access, 'Title', async (tx) => {
      await tx.query('select portal.library_reserve($1, $2)', [enrolmentId, titleId]);
      return (await tx.query('select portal.my_library($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  myCancel(access: AccessContext, enrolmentId: string, reservationId: string) {
    return this.mine(access, 'Reservation', async (tx) => {
      await tx.query('select portal.library_cancel($1, $2)', [enrolmentId, reservationId]);
      return (await tx.query('select portal.my_library($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  myRenew(access: AccessContext, enrolmentId: string, loanId: string) {
    return this.mine(access, 'Loan', async (tx) => {
      await tx.query('select portal.library_renew($1, $2)', [enrolmentId, loanId]);
      return (await tx.query('select portal.my_library($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  myReceipt(access: AccessContext, enrolmentId: string, fineId: string) {
    return this.mine(access, 'Receipt', async (tx) => (await tx.query('select portal.library_receipt($1, $2) as x', [enrolmentId, fineId])).rows[0].x);
  }

  staffLibrary(access: AccessContext) {
    return this.mine(access, 'Loan', async (tx) => ({ data: (await tx.query('select lib.my_staff_library() as x')).rows[0].x }));
  }

  staffRenew(access: AccessContext, loanId: string) {
    return this.mine(access, 'Loan', async (tx) => {
      await tx.query('select lib.my_staff_renew($1)', [loanId]);
      return { data: (await tx.query('select lib.my_staff_library() as x')).rows[0].x };
    });
  }

  staffReceipt(access: AccessContext, fineId: string) {
    return this.mine(access, 'Receipt', async (tx) => {
      const r = (await tx.query('select lib.my_staff_receipt($1) as x', [fineId])).rows[0].x;
      if (!r) throw notFound('Receipt');
      return r;
    });
  }

  // ------------------------------------------------------------ helpers

  private policySql() {
    return `select p.id, p.version, p.group_id as "groupId", p.institution_id as "institutionId", p.borrower_kind as "borrowerKind",
                   p.max_loans as "maxLoans", p.loan_days as "loanDays", p.max_renewals as "maxRenewals", p.max_reservations as "maxReservations",
                   p.hold_days as "holdDays", p.fine_per_day::float8 as "finePerDay", p.fine_grace_days as "fineGraceDays",
                   p.fine_cap::float8 as "fineCap", p.block_fines_above::float8 as "blockFinesAbove", p.block_when_overdue as "blockWhenOverdue"
              from lib.policies p`;
  }

  private async policy(tx: Tx, id: string) {
    const { rows } = await tx.query(`${this.policySql()} where p.id = $1`, [id]);
    if (!rows[0]) throw notFound('Lending rules');
    return rows[0] as Row & { version: number };
  }

  private checkPolicy(p: { finePerDay: number; fineCap: number | null }) {
    if (p.fineCap !== null && p.fineCap > 0 && p.finePerDay === 0) throw invalid('A fine cap needs a fine per day');
  }

  private checkTitle(t: { material: string; url: string | null; isbn: string | null }) {
    if (DIGITAL.has(t.material) && !t.url) throw invalid('A digital resource needs its https link');
  }

  /** The catalogue is institution-wide: staff anywhere in the institution (a department, say) with lib.catalogue.view may search it. */
  private canView(access: AccessContext, r: Row) {
    const t = target(r);
    return access.hasInInstitution('lib.catalogue.view', t.groupId, t.institutionId) || access.has('lib.catalogue.manage', t) || access.has('lib.circulation.manage', t);
  }

  private async list(access: AccessContext, sql: string, params: unknown[], perms: string[]) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(sql, params);
      return { data: rows.filter((r) => perms.some((p) => access.has(p, target(r)))) };
    });
  }

  private async title(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${TITLE} where t.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Title');
    return rows[0] as Row & { version: number; id: string; groupId: string; institutionId: string; digital: boolean };
  }

  private async titleDetail(tx: Tx, access: AccessContext, id: string) {
    const t = await this.title(tx, access, id);
    t.copies = (await tx.query(`${COPY} where c.title_id = $1 order by c.accession_no`, [id])).rows;
    t.queue = (await tx.query(`${RESERVATION} where r.title_id = $1 and r.status in ('waiting', 'ready') order by r.created_at`, [id])).rows;
    return t;
  }

  private async copy(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${COPY} where c.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Copy');
    return rows[0] as Row & { version: number; id: string };
  }

  private async copyByAccession(tx: Tx, access: AccessContext, institutionId: string, accessionNo: string) {
    const { rows } = await tx.query(`${COPY} where c.institution_id = $1 and upper(c.accession_no) = upper($2)`, [institutionId, accessionNo]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Copy');
    return rows[0] as Row & { version: number; id: string };
  }

  private async loan(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${LOAN} where l.id = $1`, [id]);
    const t = rows[0] && target(rows[0]);
    if (!rows[0] || !['lib.circulation.manage', 'lib.report.view'].some((p) => access.has(p, t))) throw notFound('Loan');
    return rows[0] as Row & { version: number };
  }

  private async reservation(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${RESERVATION} where r.id = $1`, [id]);
    if (!rows[0] || !access.has('lib.circulation.manage', target(rows[0]))) throw notFound('Reservation');
    return rows[0] as Row & { version: number };
  }

  private async fine(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${FINE} where f.id = $1`, [id]);
    const t = rows[0] && target(rows[0]);
    if (!rows[0] || !['lib.fine.collect', 'lib.fine.waive', 'lib.circulation.manage', 'lib.report.view'].some((p) => access.has(p, t))) throw notFound('Fine');
    return rows[0] as Row & { version: number };
  }

  private async receiptIn(tx: Tx, fineId: string) {
    const r = (await tx.query('select lib.staff_receipt($1) as x', [fineId])).rows[0].x;
    if (!r) throw notFound('Receipt');
    return r;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  /** Runs a circulation step, turning the database's not-found and invalid-input errors into problems. */
  private run<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.mine(access, what, fn);
  }

  private mine<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') {
          const first = msg.split(' ')[0];
          const names: Record<string, string> = { enrolment: 'Enrolment', copy: 'Copy', loan: 'Loan', title: 'Title', reservation: 'Reservation', fine: 'Fine', receipt: 'Receipt' };
          throw notFound(names[first] ?? what);
        }
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
