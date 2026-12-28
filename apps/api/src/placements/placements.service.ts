import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import { notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
const conflict = (detail: string) => new Problem(409, 'conflict', 'Conflict', detail);

const rupees = z
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals');
const toDb = (v: number | null | undefined) => (v === null || v === undefined ? null : v.toFixed(2));
const opt = (max: number) => z.string().trim().min(1).max(max).nullable();

export const settingsPut = z.strictObject({ institutionId: uuid, maxAcceptedOffers: z.number().int().min(1).max(10).nullable() });

export const employerFields = z.strictObject({
  institutionId: uuid,
  name: z.string().trim().min(2).max(200),
  sector: opt(100).default(null),
  website: z.url({ protocol: /^https?$/ }).max(500).nullable().default(null),
  contactName: opt(120).default(null),
  contactEmail: z.email().max(200).nullable().default(null),
  contactPhone: z.string().trim().regex(/^\+?[0-9 -]{8,20}$/, 'a phone number').nullable().default(null),
  notes: z.string().trim().max(2000).default(''),
});
export const employerUpdate = z.strictObject({
  name: z.string().trim().min(2).max(200).optional(),
  sector: opt(100).optional(),
  website: z.url({ protocol: /^https?$/ }).max(500).nullable().optional(),
  contactName: opt(120).optional(),
  contactEmail: z.email().max(200).nullable().optional(),
  contactPhone: z.string().trim().regex(/^\+?[0-9 -]{8,20}$/, 'a phone number').nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
  active: z.boolean().optional(),
});

const driveShape = {
  employerId: uuid,
  kind: z.enum(['placement', 'internship']),
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(5000),
  location: opt(200),
  payMin: rupees.nullable(),
  payMax: rupees.nullable(),
  applyFrom: z.iso.datetime({ offset: true }),
  applyUntil: z.iso.datetime({ offset: true }),
  rounds: z.array(z.string().trim().min(2).max(80)).min(1).max(10),
  batchIds: z.array(uuid).min(1).max(50),
  minCgpa: z.number().min(0).max(10).nullable(),
  maxBacklogs: z.number().int().min(0).max(50).nullable(),
  minSecondaryPct: z.number().min(0).max(100).nullable(),
  minHigherSecondaryPct: z.number().min(0).max(100).nullable(),
  /** Talks and training the student must have attended. */
  minSessionsAttended: z.number().int().min(1).max(50).nullable(),
  /** Which kinds of session count towards it; null for every kind. */
  sessionKinds: z
    .array(z.enum(['talk', 'training']))
    .min(1)
    .max(2)
    .refine((v) => new Set(v).size === v.length, 'each kind once')
    .nullable(),
  openToPlaced: z.boolean(),
};
export const driveFields = z.strictObject({
  institutionId: uuid,
  ...driveShape,
  description: driveShape.description.default(''),
  location: driveShape.location.default(null),
  payMin: driveShape.payMin.default(null),
  payMax: driveShape.payMax.default(null),
  minCgpa: driveShape.minCgpa.default(null),
  maxBacklogs: driveShape.maxBacklogs.default(null),
  minSecondaryPct: driveShape.minSecondaryPct.default(null),
  minHigherSecondaryPct: driveShape.minHigherSecondaryPct.default(null),
  minSessionsAttended: driveShape.minSessionsAttended.default(null),
  sessionKinds: driveShape.sessionKinds.default(null),
  openToPlaced: driveShape.openToPlaced.default(false),
});
export const driveUpdate = z.strictObject(Object.fromEntries(Object.entries(driveShape).map(([k, v]) => [k, v.optional()])) as {
  [K in keyof typeof driveShape]: z.ZodOptional<(typeof driveShape)[K]>;
});
export const driveQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['draft', 'open', 'closed', 'completed', 'cancelled']).optional(),
  kind: z.enum(['placement', 'internship']).optional(),
});
export const roundPost = z.strictObject({
  results: z
    .array(z.strictObject({ applicationId: uuid, outcome: z.enum(['cleared', 'not_cleared', 'absent']), note: z.string().trim().max(500).optional() }))
    .min(1)
    .max(1000),
});
export const offerPost = z.strictObject({
  role: z.string().trim().min(2).max(200),
  pay: rupees,
  location: opt(200).default(null),
  joiningDate: z.iso.date().nullable().default(null),
  endDate: z.iso.date().nullable().default(null),
  offerRef: opt(100).default(null),
  respondBy: z.iso.date().nullable().default(null),
});
export const offerDecision = z.strictObject({ status: z.enum(['accepted', 'declined', 'revoked']), note: z.string().trim().min(5).max(500) });
export const slotFields = z.strictObject({
  roundNo: z.number().int().min(1).max(10),
  startsAt: z.iso.datetime({ offset: true }),
  minutes: z.number().int().min(5).max(480),
  venue: z.string().trim().min(2).max(200),
  capacity: z.number().int().min(1).max(500),
  note: z.string().trim().min(1).max(500).nullable().default(null),
});
export const bookingPost = z.strictObject({ applicationIds: z.array(uuid).min(1).max(500) });
export const reasonPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });

export const internshipFields = z.strictObject({
  institutionId: uuid,
  enrolmentNo: z.string().trim().min(2).max(40),
  employerId: uuid.nullable().default(null),
  organisation: z.string().trim().min(2).max(200),
  role: z.string().trim().min(2).max(200),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  stipend: rupees.default(0),
  mentorName: opt(120).default(null),
});
export const internshipUpdate = z.strictObject({
  organisation: z.string().trim().min(2).max(200).optional(),
  role: z.string().trim().min(2).max(200).optional(),
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  stipend: rupees.optional(),
  mentorName: opt(120).optional(),
  status: z.enum(['ongoing', 'completed', 'dropped']).optional(),
  outcomeNote: opt(1000).optional(),
});
export const internshipQuery = z.object({ institutionId: uuid.optional(), status: z.enum(['ongoing', 'completed', 'dropped']).optional() });
export const reportQuery = z.object({ institutionId: uuid, batchId: uuid.optional() });

type Row = Record<string, unknown>;
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });

const EMPLOYER = `
  select m.id, m.version, m.group_id as "groupId", m.institution_id as "institutionId", m.name, m.sector, m.website, m.contact_name as "contactName",
         m.contact_email as "contactEmail", m.contact_phone as "contactPhone", m.notes, m.active,
         (select count(*)::int from plc.drives d where d.employer_id = m.id and d.status <> 'draft') as drives
    from plc.employers m`;
const DRIVE = `
  select d.id, d.version, d.group_id as "groupId", d.institution_id as "institutionId", d.employer_id as "employerId", m.name as employer, d.kind,
         d.title, d.description, d.location, d.pay_min::float8 as "payMin", d.pay_max::float8 as "payMax", d.apply_from as "applyFrom",
         d.apply_until as "applyUntil", d.rounds, d.batch_ids as "batchIds",
         (select coalesce(array_agg(b.code::text order by b.code), '{}') from acad.batches b where b.id = any (d.batch_ids)) as "batchCodes",
         d.min_cgpa::float8 as "minCgpa", d.max_backlogs as "maxBacklogs", d.min_secondary_pct::float8 as "minSecondaryPct",
         d.min_higher_secondary_pct::float8 as "minHigherSecondaryPct", d.open_to_placed as "openToPlaced", d.min_sessions_attended as "minSessionsAttended", d.session_kinds::text[] as "sessionKinds", d.status, d.opened_at as "openedAt",
         d.cancel_reason as "cancelReason",
         (select count(*)::int from plc.applications a where a.drive_id = d.id and a.status <> 'withdrawn') as applicants,
         (select count(*)::int from plc.applications a where a.drive_id = d.id and a.status = 'selected') as selected,
         (select count(*)::int from plc.offers o join plc.applications a on a.id = o.application_id where a.drive_id = d.id and o.status = 'accepted') as accepted
    from plc.drives d join plc.employers m on m.id = d.employer_id`;
const INTERNSHIP = `
  select i.id, i.version, i.group_id as "groupId", i.institution_id as "institutionId", i.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo",
         concat_ws(' ', s.first_name, s.middle_name, s.last_name) as "studentName", b.code as "batchCode", i.offer_id as "offerId",
         i.employer_id as "employerId", i.organisation, i.role, i.start_date as "startDate", i.end_date as "endDate", i.stipend::float8 as stipend,
         i.mentor_name as "mentorName", i.status, i.outcome_note as "outcomeNote"
    from plc.internships i join stu.enrolments e on e.id = i.enrolment_id join stu.students s on s.id = e.student_id join acad.batches b on b.id = e.batch_id`;

/** PLC-01: employers, drives with eligibility rules, applications, selection rounds, offers, internships and statistics. */
@Injectable()
export class PlacementsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ settings and employers

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = { groupId: await this.groupOf(tx, institutionId), institutionId };
      if (!access.has('plc.drive.view', t) && !access.has('plc.drive.manage', t)) throw notFound('Institution');
      const s = (await tx.query('select version, max_accepted_offers as "maxAcceptedOffers" from plc.settings where institution_id = $1', [institutionId])).rows[0];
      return { institutionId, version: s?.version ?? null, maxAcceptedOffers: s?.maxAcceptedOffers ?? null };
    });
  }

  putSettings(access: AccessContext, version: number | null, input: z.infer<typeof settingsPut>) {
    return this.db
      .tx(access, async (tx) => {
        const groupId = await this.groupOf(tx, input.institutionId);
        access.assert('plc.drive.manage', { groupId, institutionId: input.institutionId });
        const s = (await tx.query('select version from plc.settings where institution_id = $1', [input.institutionId])).rows[0];
        if (!s) {
          await tx.query('insert into plc.settings (institution_id, group_id, max_accepted_offers, created_by, updated_by) values ($1, $2, $3, $4, $4)', [
            input.institutionId, groupId, input.maxAcceptedOffers, access.user.id,
          ]);
        } else {
          if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
          const r = await tx.query('update plc.settings set max_accepted_offers = $2, updated_by = $3 where institution_id = $1 and version = $4', [
            input.institutionId, input.maxAcceptedOffers, access.user.id, version,
          ]);
          if (!r.rowCount) throw precondition();
        }
      })
      .then(() => this.getSettings(access, input.institutionId));
  }

  listEmployers(access: AccessContext, institutionId?: string) {
    return this.list(access, `${EMPLOYER} where ($1::uuid is null or m.institution_id = $1) order by m.active desc, m.name`, [institutionId ?? null]);
  }

  createEmployer(access: AccessContext, input: z.infer<typeof employerFields>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('plc.drive.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into plc.employers (group_id, institution_id, name, sector, website, contact_name, contact_email, contact_phone, notes, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
        [groupId, input.institutionId, input.name, input.sector, input.website, input.contactName, input.contactEmail, input.contactPhone, input.notes, access.user.id],
      );
      return this.one(tx, access, `${EMPLOYER} where m.id = $1`, rows[0].id, 'Employer');
    });
  }

  updateEmployer(access: AccessContext, id: string, version: number, input: z.infer<typeof employerUpdate>) {
    return this.db.tx(access, async (tx) => {
      const m = await this.one(tx, access, `${EMPLOYER} where m.id = $1`, id, 'Employer');
      access.assert('plc.drive.manage', target(m));
      const v = { ...m, ...input };
      const r = await tx.query(
        `update plc.employers set name = $3, sector = $4, website = $5, contact_name = $6, contact_email = $7, contact_phone = $8, notes = $9, active = $10, updated_by = $11
          where id = $1 and version = $2`,
        [id, version, v.name, v.sector, v.website, v.contactName, v.contactEmail, v.contactPhone, v.notes, v.active, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${EMPLOYER} where m.id = $1`, id, 'Employer');
    });
  }

  // ------------------------------------------------------------ drives

  listDrives(access: AccessContext, q: z.infer<typeof driveQuery>) {
    return this.list(
      access,
      `${DRIVE} where ($1::uuid is null or d.institution_id = $1) and ($2::plc.drive_status is null or d.status = $2) and ($3::plc.drive_kind is null or d.kind = $3)
        order by case d.status when 'open' then 0 when 'closed' then 1 when 'draft' then 2 else 3 end, d.apply_until desc`,
      [q.institutionId ?? null, q.status ?? null, q.kind ?? null],
    );
  }

  getDrive(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.driveDetail(tx, access, id));
  }

  createDrive(access: AccessContext, input: z.infer<typeof driveFields>) {
    this.checkDrive(input);
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('plc.drive.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into plc.drives (group_id, institution_id, employer_id, kind, title, description, location, pay_min, pay_max, apply_from, apply_until, rounds,
                                 batch_ids, min_cgpa, max_backlogs, min_secondary_pct, min_higher_secondary_pct, open_to_placed, created_by, updated_by,
                                 min_sessions_attended, session_kinds)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $19, $20, $21::plc.session_kind[]) returning id`,
        [groupId, input.institutionId, input.employerId, input.kind, input.title, input.description, input.location, toDb(input.payMin), toDb(input.payMax),
          input.applyFrom, input.applyUntil, input.rounds, input.batchIds, input.minCgpa, input.maxBacklogs, input.minSecondaryPct, input.minHigherSecondaryPct,
          input.openToPlaced, access.user.id, input.minSessionsAttended, input.sessionKinds],
      );
      return this.driveDetail(tx, access, rows[0].id);
    });
  }

  updateDrive(access: AccessContext, id: string, version: number, input: z.infer<typeof driveUpdate>) {
    return this.db.tx(access, async (tx) => {
      const d = await this.drive(tx, access, id);
      access.assert('plc.drive.manage', target(d));
      const v = { ...d, ...input } as unknown as z.infer<typeof driveFields>;
      this.checkDrive(v);
      const r = await tx.query(
        `update plc.drives set employer_id = $3, kind = $4, title = $5, description = $6, location = $7, pay_min = $8, pay_max = $9, apply_from = $10,
                apply_until = $11, rounds = $12, batch_ids = $13, min_cgpa = $14, max_backlogs = $15, min_secondary_pct = $16, min_higher_secondary_pct = $17,
                open_to_placed = $18, updated_by = $19, min_sessions_attended = $20, session_kinds = $21::plc.session_kind[]
          where id = $1 and version = $2`,
        [id, version, v.employerId, v.kind, v.title, v.description, v.location, toDb(v.payMin), toDb(v.payMax), v.applyFrom, v.applyUntil, v.rounds, v.batchIds,
          v.minCgpa, v.maxBacklogs, v.minSecondaryPct, v.minHigherSecondaryPct, v.openToPlaced, access.user.id, v.minSessionsAttended, v.sessionKinds],
      );
      if (!r.rowCount) throw precondition();
      return this.driveDetail(tx, access, id);
    });
  }

  removeDrive(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const d = await this.drive(tx, access, id);
      access.assert('plc.drive.manage', target(d));
      const r = await tx.query('delete from plc.drives where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  publishDrive(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Drive', async (tx) => {
      const d = await this.drive(tx, access, id);
      access.assert('plc.drive.manage', target(d));
      const n = (await tx.query('select plc.open_drive($1, $2) as n', [id, version])).rows[0].n;
      if (n === null) throw precondition();
      return { notified: n, drive: await this.driveDetail(tx, access, id) };
    });
  }

  setDriveStatus(access: AccessContext, id: string, version: number, to: 'open' | 'closed' | 'completed' | 'cancelled', reason?: string) {
    return this.run(access, 'Drive', async (tx) => {
      const d = await this.drive(tx, access, id);
      access.assert('plc.drive.manage', target(d));
      if (to === 'open' && d.status !== 'closed') throw conflict('Only a closed drive can be reopened; publish a draft instead');
      if (to === 'open' && new Date(d.applyUntil as string) <= new Date()) throw conflict('Move the closing time later before reopening');
      if (to === 'completed') {
        const waiting = (await tx.query(`select count(*)::int as n from plc.applications where drive_id = $1 and status in ('applied', 'in_process')`, [id])).rows[0].n;
        if (waiting) throw conflict(`${waiting} applicants are still waiting for a round result`);
      }
      if (to === 'cancelled') {
        const ok = (await tx.query('select plc.cancel_drive($1, $2, $3) as ok', [id, version, reason])).rows[0].ok;
        if (!ok) throw precondition();
      } else {
        const r = await tx.query('update plc.drives set status = $3::plc.drive_status, updated_by = $4 where id = $1 and version = $2', [id, version, to, access.user.id]);
        if (!r.rowCount) throw precondition();
      }
      return this.driveDetail(tx, access, id);
    });
  }

  eligible(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.drive(tx, access, id);
      const { rows } = await tx.query(
        `select s.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
                b.code as "batchCode", s.eligible, s.reasons
           from plc.eligible_students($1) s join stu.enrolments e on e.id = s.enrolment_id join stu.students st on st.id = e.student_id
           join acad.batches b on b.id = e.batch_id order by s.eligible desc, e.enrolment_no`,
        [id],
      );
      return { eligible: rows.filter((r) => r.eligible).length, total: rows.length, data: rows };
    });
  }

  applicants(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.drive(tx, access, id);
      return { data: await this.applicantRows(tx, id) };
    });
  }

  /** The applicant list to send to the employer: only the fields the students agreed to share. */
  applicantsCsv(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const d = await this.drive(tx, access, id);
      const rows = (await this.applicantRows(tx, id)).filter((r) => r.status !== 'withdrawn');
      const head = ['Enrolment no.', 'Name', 'Email', 'Mobile', 'Programme', 'Batch', 'CGPA', 'Backlogs', 'Class 10 %', 'Class 12 %', 'Status', 'Rounds cleared'];
      const cell = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        // Quote every cell, and defuse spreadsheet formulas.
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return `"${safe.replaceAll('"', '""')}"`;
      };
      const lines = [head, ...rows.map((r) => [r.enrolmentNo, r.studentName, r.email, r.mobile, r.programme, r.batchCode, r.cgpa, r.backlogs, r.secondaryPct, r.higherSecondaryPct, r.status, r.clearedRounds])];
      return { filename: `${String(d.title).replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60)}-applicants.csv`, body: lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n' };
    });
  }

  recordRound(access: AccessContext, id: string, round: number, results: z.infer<typeof roundPost>['results']) {
    return this.run(access, 'Drive', async (tx) => {
      const d = await this.drive(tx, access, id);
      access.assert('plc.selection.manage', target(d));
      if (new Set(results.map((r) => r.applicationId)).size !== results.length) throw invalid('Each applicant may appear once');
      const n = (await tx.query('select plc.record_round($1, $2, $3) as n', [id, round, JSON.stringify(results)])).rows[0].n;
      return { recorded: n, applicants: await this.applicantRows(tx, id), drive: await this.driveDetail(tx, access, id) };
    });
  }

  // ------------------------------------------------------------ interview slots

  /** A drive's interview slots, each with who is booked into it. */
  slots(access: AccessContext, driveId: string) {
    return this.db.tx(access, async (tx) => {
      await this.drive(tx, access, driveId);
      return { data: await this.slotRows(tx, driveId) };
    });
  }

  createSlot(access: AccessContext, driveId: string, input: z.infer<typeof slotFields>) {
    return this.run(access, 'Drive', async (tx) => {
      const d = await this.drive(tx, access, driveId);
      access.assert('plc.selection.manage', target(d));
      if (input.roundNo > (d.rounds as string[]).length) throw invalid(`This drive has ${(d.rounds as string[]).length} rounds`);
      if (new Date(input.startsAt) <= new Date()) throw invalid('A slot must start in the future');
      await tx.query(
        `insert into plc.interview_slots (group_id, institution_id, drive_id, round_no, starts_at, minutes, venue, capacity, note, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [d.groupId, d.institutionId, driveId, input.roundNo, input.startsAt, input.minutes, input.venue, input.capacity, input.note, access.user.id],
      );
      return { data: await this.slotRows(tx, driveId) };
    });
  }

  removeSlot(access: AccessContext, slotId: string) {
    return this.run(access, 'Slot', async (tx) => {
      const slot = await this.slot(tx, access, slotId);
      await tx.query('delete from plc.interview_slots where id = $1', [slotId]);
      return { data: await this.slotRows(tx, slot.driveId as string) };
    });
  }

  book(access: AccessContext, slotId: string, applicationIds: string[]) {
    return this.run(access, 'Slot', async (tx) => {
      const slot = await this.slot(tx, access, slotId);
      const n = (await tx.query('select plc.book_interviews($1, $2) as n', [slotId, applicationIds])).rows[0].n;
      return { booked: n, data: await this.slotRows(tx, slot.driveId as string) };
    });
  }

  cancelInterview(access: AccessContext, applicationId: string, round: number) {
    return this.run(access, 'Application', async (tx) => {
      const { rows } = await tx.query('select a.drive_id as "driveId", a.group_id as "groupId", a.institution_id as "institutionId" from plc.applications a where a.id = $1', [
        applicationId,
      ]);
      if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Application');
      access.assert('plc.selection.manage', target(rows[0]));
      if (!(await tx.query('select plc.cancel_interview($1, $2) as ok', [applicationId, round])).rows[0].ok) throw notFound('Interview');
      return { data: await this.slotRows(tx, rows[0].driveId) };
    });
  }

  private async slot(tx: Tx, access: AccessContext, slotId: string) {
    const { rows } = await tx.query('select id, drive_id as "driveId", group_id as "groupId", institution_id as "institutionId" from plc.interview_slots where id = $1', [slotId]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Slot');
    access.assert('plc.selection.manage', target(rows[0]));
    return rows[0] as Row;
  }

  private async slotRows(tx: Tx, driveId: string) {
    return (
      await tx.query(
        `select s.id, s.round_no as "roundNo", d.rounds[s.round_no] as round, s.starts_at as "startsAt", s.minutes, s.venue, s.capacity, s.note,
                coalesce((select jsonb_agg(jsonb_build_object('applicationId', a.id, 'enrolmentNo', e.enrolment_no,
                                                              'studentName', concat_ws(' ', st.first_name, st.middle_name, st.last_name),
                                                              'status', a.status, 'clearedRounds', a.cleared_rounds) order by e.enrolment_no)
                            from plc.interview_bookings b join plc.applications a on a.id = b.application_id join stu.enrolments e on e.id = a.enrolment_id
                            join stu.students st on st.id = e.student_id
                           where b.slot_id = s.id), '[]') as booked
           from plc.interview_slots s join plc.drives d on d.id = s.drive_id
          where s.drive_id = $1 order by s.starts_at, s.venue`,
        [driveId],
      )
    ).rows;
  }

  makeOffer(access: AccessContext, applicationId: string, input: z.infer<typeof offerPost>) {
    if (input.joiningDate && input.endDate && input.endDate <= input.joiningDate) throw invalid('The end date must be after the joining date');
    return this.run(access, 'Application', async (tx) => {
      const a = (await tx.query('select a.drive_id as "driveId", a.group_id as "groupId", a.institution_id as "institutionId" from plc.applications a where a.id = $1', [applicationId])).rows[0];
      if (!a || !this.canView(access, a)) throw notFound('Application');
      access.assert('plc.selection.manage', target(a));
      const oid = (
        await tx.query('select plc.make_offer($1, $2, $3, $4, $5, $6, $7, $8) as id', [
          applicationId, input.role, toDb(input.pay), input.location, input.joiningDate, input.endDate, input.offerRef, input.respondBy,
        ])
      ).rows[0].id;
      return { offerId: oid, applicants: await this.applicantRows(tx, a.driveId) };
    });
  }

  decideOffer(access: AccessContext, offerId: string, version: number, input: z.infer<typeof offerDecision>) {
    return this.run(access, 'Offer', async (tx) => {
      const o = (
        await tx.query(
          'select o.group_id as "groupId", o.institution_id as "institutionId", a.drive_id as "driveId" from plc.offers o join plc.applications a on a.id = o.application_id where o.id = $1',
          [offerId],
        )
      ).rows[0];
      if (!o || !this.canView(access, o)) throw notFound('Offer');
      access.assert('plc.selection.manage', target(o));
      const ok = (await tx.query('select plc.staff_decide_offer($1, $2, $3, $4) as ok', [offerId, version, input.status, input.note])).rows[0].ok;
      if (!ok) throw precondition();
      return { applicants: await this.applicantRows(tx, o.driveId) };
    });
  }

  // ------------------------------------------------------------ internships

  listInternships(access: AccessContext, q: z.infer<typeof internshipQuery>) {
    return this.list(
      access,
      `${INTERNSHIP} where ($1::uuid is null or i.institution_id = $1) and ($2::plc.internship_status is null or i.status = $2) order by i.start_date desc limit 1000`,
      [q.institutionId ?? null, q.status ?? null],
    );
  }

  createInternship(access: AccessContext, input: z.infer<typeof internshipFields>) {
    if (input.endDate < input.startDate) throw invalid('The end date is before the start date');
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('plc.selection.manage', { groupId, institutionId: input.institutionId });
      const e = (await tx.query('select id from stu.enrolments where institution_id = $1 and enrolment_no = $2', [input.institutionId, input.enrolmentNo])).rows[0];
      if (!e) throw invalid(`No student with enrolment number ${input.enrolmentNo} at this institution`);
      const { rows } = await tx.query(
        `insert into plc.internships (group_id, institution_id, enrolment_id, employer_id, organisation, role, start_date, end_date, stipend, mentor_name, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning id`,
        [groupId, input.institutionId, e.id, input.employerId, input.organisation, input.role, input.startDate, input.endDate, toDb(input.stipend), input.mentorName, access.user.id],
      );
      return this.one(tx, access, `${INTERNSHIP} where i.id = $1`, rows[0].id, 'Internship');
    });
  }

  updateInternship(access: AccessContext, id: string, version: number, input: z.infer<typeof internshipUpdate>) {
    return this.db.tx(access, async (tx) => {
      const i = await this.one(tx, access, `${INTERNSHIP} where i.id = $1`, id, 'Internship');
      access.assert('plc.selection.manage', target(i));
      const v = { ...i, ...input } as Row;
      if ((v.endDate as string) < (v.startDate as string)) throw invalid('The end date is before the start date');
      const r = await tx.query(
        `update plc.internships set organisation = $3, role = $4, start_date = $5, end_date = $6, stipend = $7, mentor_name = $8, status = $9, outcome_note = $10, updated_by = $11
          where id = $1 and version = $2`,
        [id, version, v.organisation, v.role, v.startDate, v.endDate, toDb(v.stipend as number), v.mentorName, v.status, v.outcomeNote, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.one(tx, access, `${INTERNSHIP} where i.id = $1`, id, 'Internship');
    });
  }

  // ------------------------------------------------------------ statistics

  report(access: AccessContext, q: z.infer<typeof reportQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      if (!access.hasInInstitution('plc.report.view', groupId, q.institutionId)) throw new Problem(403, 'forbidden', 'Forbidden', 'Missing permission plc.report.view');
      const p = [q.institutionId, q.batchId ?? null];
      // Placement offers per batch: the batch is the student's, so a batch filter narrows every figure.
      const byBatch = (
        await tx.query(
          `with st as (
             select e.id, e.batch_id from stu.enrolments e where e.institution_id = $1 and e.status in ('admitted', 'active', 'completed', 'alumni')
                and ($2::uuid is null or e.batch_id = $2)),
           acc as (
             select a.enrolment_id, o.pay from plc.offers o join plc.applications a on a.id = o.application_id join plc.drives d on d.id = a.drive_id
              where d.institution_id = $1 and d.kind = 'placement' and o.status = 'accepted')
           select b.id, b.code, count(distinct st.id)::int as students,
                  count(distinct st.id) filter (where exists (select 1 from plc.applications a join plc.drives d on d.id = a.drive_id
                                                               where a.enrolment_id = st.id and d.kind = 'placement' and a.status <> 'withdrawn'))::int as applied,
                  count(distinct acc.enrolment_id)::int as placed,
                  max(acc.pay)::float8 as highest, avg(acc.pay)::float8 as average,
                  (percentile_cont(0.5) within group (order by acc.pay))::float8 as median
             from st join acad.batches b on b.id = st.batch_id left join acc on acc.enrolment_id = st.id
            group by b.id, b.code order by b.code`,
          p,
        )
      ).rows.map((r) => ({ ...r, placedPct: r.students ? Math.round((r.placed * 1000) / r.students) / 10 : 0 }));
      const byEmployer = (
        await tx.query(
          `select m.id, m.name, count(distinct d.id)::int as drives,
                  count(o.id)::int as offers, count(o.id) filter (where o.status = 'accepted')::int as accepted, max(o.pay) filter (where d.kind = 'placement')::float8 as "highestCtc"
             from plc.employers m join plc.drives d on d.employer_id = m.id and d.status <> 'draft'
             left join plc.applications a on a.drive_id = d.id
                  and ($2::uuid is null or exists (select 1 from stu.enrolments e where e.id = a.enrolment_id and e.batch_id = $2))
             left join plc.offers o on o.application_id = a.id
            where m.institution_id = $1 group by m.id, m.name order by 5 desc, 2`,
          p,
        )
      ).rows;
      const [internships] = (
        await tx.query(
          `select count(*)::int as total, count(*) filter (where i.status = 'ongoing')::int as ongoing, count(*) filter (where i.status = 'completed')::int as completed,
                  count(*) filter (where i.status = 'dropped')::int as dropped, coalesce(avg(i.stipend) filter (where i.stipend > 0), 0)::float8 as "averageStipend"
             from plc.internships i join stu.enrolments e on e.id = i.enrolment_id where i.institution_id = $1 and ($2::uuid is null or e.batch_id = $2)`,
          p,
        )
      ).rows;
      const totals = byBatch.reduce(
        (t, b) => ({ students: t.students + b.students, applied: t.applied + b.applied, placed: t.placed + b.placed }),
        { students: 0, applied: 0, placed: 0 },
      );
      const [ctc] = (
        await tx.query(
          `select max(o.pay)::float8 as highest, avg(o.pay)::float8 as average, (percentile_cont(0.5) within group (order by o.pay))::float8 as median, count(*)::int as offers
             from plc.offers o join plc.applications a on a.id = o.application_id join plc.drives d on d.id = a.drive_id join stu.enrolments e on e.id = a.enrolment_id
            where d.institution_id = $1 and d.kind = 'placement' and o.status = 'accepted' and ($2::uuid is null or e.batch_id = $2)`,
          p,
        )
      ).rows;
      return {
        ...q,
        summary: { ...totals, placedPct: totals.students ? Math.round((totals.placed * 1000) / totals.students) / 10 : 0, acceptedOffers: ctc.offers, highest: ctc.highest, average: ctc.average, median: ctc.median },
        byBatch,
        byEmployer,
        internships,
      };
    });
  }

  // ------------------------------------------------------------ student portal

  mine(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => (await tx.query('select portal.my_placements($1) as x', [enrolmentId])).rows[0].x);
  }

  // ------------------------------------------------------------ resumes

  myResumes(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => (await tx.query('select portal.my_resumes($1) as x', [enrolmentId])).rows[0].x);
  }

  /** The body is the file itself; X-File-Name and X-Resume-Label carry its URL-encoded name and label. */
  async addResume(access: AccessContext, enrolmentId: string, content: unknown, rawName: string | undefined, rawLabel: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    let label = '';
    try {
      label = decodeURIComponent(rawLabel ?? '').trim();
    } catch {
      label = '';
    }
    if (label.length < 2 || label.length > 80) throw unprocessable('Name the resume', [{ path: 'label', message: 'give the resume a name of 2 to 80 characters' }]);
    const found = detect(content);
    if (!found || !['pdf', 'docx'].includes(found.kind)) throw unprocessable('Unknown file type', [{ path: 'file', message: 'a resume must be a PDF or a Word (.docx) file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    try {
      return await this.run(access, 'Enrolment', async (tx) => {
        await tx.query('select portal.add_resume($1, $2, $3, $4, $5, $6, $7, $8)', [enrolmentId, label, name, found.kind, found.mediaType, content.length, sha, key]);
        return (await tx.query('select portal.my_resumes($1) as x', [enrolmentId])).rows[0].x;
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  removeResume(access: AccessContext, enrolmentId: string, resumeId: string) {
    return this.run(access, 'Resume', async (tx) => {
      await tx.query('select portal.remove_resume($1, $2)', [enrolmentId, resumeId]);
      return (await tx.query('select portal.my_resumes($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  myResumeFile(access: AccessContext, enrolmentId: string, resumeId: string) {
    return this.run(access, 'Resume', async (tx) => {
      const r = (await tx.query('select * from portal.my_resume_file($1, $2)', [enrolmentId, resumeId])).rows[0];
      if (!r) throw notFound('Resume');
      return { mediaType: r.media_type as string, name: r.original_name as string, content: await this.store.read(r.storage_key) };
    });
  }

  setResume(access: AccessContext, enrolmentId: string, applicationId: string, resumeId: string | null, consent: boolean) {
    return this.run(access, 'Application', async (tx) => {
      await tx.query('select portal.placement_set_resume($1, $2, $3, $4)', [enrolmentId, applicationId, resumeId, consent]);
      return (await tx.query('select portal.my_resumes($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  // ------------------------------------------------------------ offer letters

  async attachLetter(access: AccessContext, offerId: string, content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found || !['pdf', 'docx'].includes(found.kind)) throw unprocessable('Unknown file type', [{ path: 'file', message: 'an offer letter must be a PDF or a Word (.docx) file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    try {
      return await this.run(access, 'Offer', async (tx) => {
        const o = (
          await tx.query(
            'select o.group_id as "groupId", o.institution_id as "institutionId", a.drive_id as "driveId" from plc.offers o join plc.applications a on a.id = o.application_id where o.id = $1',
            [offerId],
          )
        ).rows[0];
        if (!o || !this.canView(access, o)) throw notFound('Offer');
        access.assert('plc.selection.manage', target(o));
        await tx.query('select plc.attach_offer_letter($1, $2, $3, $4, $5, $6, $7)', [offerId, name, found.kind, found.mediaType, content.length, sha, key]);
        return { applicants: await this.applicantRows(tx, o.driveId) };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  offerLetter(access: AccessContext, offerId: string) {
    return this.db.tx(access, async (tx) => {
      const l = (
        await tx.query(
          `select l.storage_key, l.media_type, l.original_name, l.group_id as "groupId", l.institution_id as "institutionId"
             from plc.offer_letters l where l.offer_id = $1 and l.replaced_at is null`,
          [offerId],
        )
      ).rows[0];
      if (!l || !this.canView(access, l)) throw notFound('Offer letter');
      return { mediaType: l.media_type as string, name: l.original_name as string, content: await this.store.read(l.storage_key) };
    });
  }

  myOfferLetters(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => ({ data: (await tx.query('select portal.my_offer_letters($1) as x', [enrolmentId])).rows[0].x }));
  }

  myOfferLetter(access: AccessContext, enrolmentId: string, offerId: string) {
    return this.run(access, 'Offer', async (tx) => {
      const r = (await tx.query('select * from portal.my_offer_letter_file($1, $2)', [enrolmentId, offerId])).rows[0];
      if (!r) throw notFound('Offer letter');
      return { mediaType: r.media_type as string, name: r.original_name as string, content: await this.store.read(r.storage_key) };
    });
  }

  /** The resume on an application, for those who see the drive. */
  applicationResume(access: AccessContext, applicationId: string) {
    return this.db.tx(access, async (tx) => {
      const a = (await tx.query('select drive_id, resume_id from plc.applications where id = $1', [applicationId])).rows[0];
      if (!a) throw notFound('Application');
      await this.drive(tx, access, a.drive_id);
      const r = a.resume_id
        ? (await tx.query('select storage_key, media_type, original_name from plc.resumes where id = $1', [a.resume_id])).rows[0]
        : null;
      if (!r) throw notFound('Resume');
      return { mediaType: r.media_type as string, name: r.original_name as string, content: await this.store.read(r.storage_key) };
    });
  }

  apply(access: AccessContext, enrolmentId: string, driveId: string, consent: boolean, resumeId: string | null = null) {
    return this.run(access, 'Drive', async (tx) => {
      await tx.query('select portal.placement_apply($1, $2, $3, $4)', [enrolmentId, driveId, consent, resumeId]);
      return (await tx.query('select portal.my_placements($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  withdraw(access: AccessContext, enrolmentId: string, applicationId: string) {
    return this.run(access, 'Application', async (tx) => {
      await tx.query('select portal.placement_withdraw($1, $2)', [enrolmentId, applicationId]);
      return (await tx.query('select portal.my_placements($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  respond(access: AccessContext, enrolmentId: string, offerId: string, accept: boolean) {
    return this.run(access, 'Offer', async (tx) => {
      await tx.query('select portal.placement_offer_respond($1, $2, $3)', [enrolmentId, offerId, accept]);
      return (await tx.query('select portal.my_placements($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  // ------------------------------------------------------------ helpers

  private checkDrive(d: {
    payMin: number | null;
    payMax: number | null;
    applyFrom: string;
    applyUntil: string;
    rounds: string[];
    minSessionsAttended?: number | null;
    sessionKinds?: string[] | null;
  }) {
    if (d.sessionKinds && !d.minSessionsAttended) throw invalid('Choose how many sessions must be attended before choosing their kinds');
    if (d.payMin !== null && d.payMax !== null && d.payMax < d.payMin) throw invalid('The highest pay is below the lowest');
    if (new Date(d.applyUntil) <= new Date(d.applyFrom)) throw invalid('Applications must close after they open');
    if (new Set(d.rounds.map((r) => r.toLowerCase())).size !== d.rounds.length) throw invalid('Each round needs its own name');
  }

  private canView(access: AccessContext, r: Row) {
    const t = target(r);
    return access.has('plc.drive.view', t) || access.has('plc.drive.manage', t) || access.has('plc.selection.manage', t);
  }

  private async list(access: AccessContext, sql: string, params: unknown[]) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(sql, params);
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  private async one(tx: Tx, access: AccessContext, sql: string, id: string, what: string) {
    const { rows } = await tx.query(sql, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound(what);
    return rows[0] as Row & { version: number };
  }

  private drive(tx: Tx, access: AccessContext, id: string) {
    return this.one(tx, access, `${DRIVE} where d.id = $1`, id, 'Drive');
  }

  private async driveDetail(tx: Tx, access: AccessContext, id: string) {
    const d = await this.drive(tx, access, id);
    const rounds = d.rounds as string[];
    d.funnel = (
      await tx.query(
        `select n as round, (select count(*)::int from plc.round_results r join plc.applications a on a.id = r.application_id
                               where a.drive_id = $1 and r.round_no = n) as taken,
                (select count(*)::int from plc.round_results r join plc.applications a on a.id = r.application_id
                  where a.drive_id = $1 and r.round_no = n and r.outcome = 'cleared') as cleared,
                (select count(*)::int from plc.applications a where a.drive_id = $1 and a.status in ('applied', 'in_process') and a.cleared_rounds = n - 1) as waiting
           from generate_series(1, $2::int) n order by n`,
        [id, rounds.length],
      )
    ).rows.map((r) => ({ ...r, name: rounds[r.round - 1] }));
    return d;
  }

  private async applicantRows(tx: Tx, driveId: string) {
    const resumes = new Map(
      (
        await tx.query(
          `select a.id, r.label, r.original_name as name, r.kind from plc.applications a join plc.resumes r on r.id = a.resume_id where a.drive_id = $1`,
          [driveId],
        )
      ).rows.map((r) => [r.id as string, { label: r.label, name: r.name, kind: r.kind }]),
    );
    const letters = new Map(
      (
        await tx.query(
          `select o.id, l.original_name as name, l.created_at as "uploadedAt"
             from plc.offers o join plc.applications a on a.id = o.application_id join plc.offer_letters l on l.offer_id = o.id and l.replaced_at is null
            where a.drive_id = $1`,
          [driveId],
        )
      ).rows.map((r) => [r.id as string, { name: r.name, uploadedAt: r.uploadedAt }]),
    );
    return (await this.applicantBase(tx, driveId)).map((r) => ({ ...r, resume: resumes.get(r.id) ?? null, offerLetter: (r.offerId && letters.get(r.offerId)) || null }));
  }

  private async applicantBase(tx: Tx, driveId: string) {
    return (
      await tx.query(
        `select application_id as id, version, enrolment_id as "enrolmentId", enrolment_no as "enrolmentNo", student_name as "studentName", email, mobile, programme,
                batch_code as "batchCode", status, cleared_rounds as "clearedRounds", cgpa::float8 as cgpa, backlogs, secondary_pct::float8 as "secondaryPct",
                higher_secondary_pct::float8 as "higherSecondaryPct", applied_at as "appliedAt", offer_id as "offerId", offer_status as "offerStatus",
                offer_pay::float8 as "offerPay", offer_version as "offerVersion"
           from plc.applicants($1)`,
        [driveId],
      )
    ).rows;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private run<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') {
          const names: Record<string, string> = { enrolment: 'Enrolment', drive: 'Drive', application: 'Application', offer: 'Offer', slot: 'Slot', resume: 'Resume' };
          throw notFound(names[msg.split(' ')[0]] ?? what);
        }
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
