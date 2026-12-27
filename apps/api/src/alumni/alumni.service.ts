import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { hashPassword, newToken, sha256 } from '../auth/crypto';
import { AccountMail } from '../ntf/account-mail.service';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';
import { targetOf } from '../acad/acad.service';
import { StudentsService } from '../stu/students.service';
import { type ReceiptData, receiptPdf } from './receipt-pdf';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

const opt = (min: number, max: number) => z.string().trim().min(min).max(max).nullable();
const rupees = z
  .number()
  .positive()
  .max(1_000_000_000)
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals');
const year = z.number().int().min(1950).max(2200);
const occupation = z.enum(['employed', 'self_employed', 'higher_studies', 'preparing', 'not_working', 'other']);
const https = z.url({ protocol: /^https$/ }).max(500);

/** Profile fields an alumni import may set; null leaves a field as it is. */
export interface ImportedProfile {
  email: string | null;
  mobile: string | null;
  city: string | null;
  country: string | null;
  occupation: z.infer<typeof occupation> | null;
  organisation: string | null;
  designation: string | null;
  linkedinUrl: string | null;
}
/** One graduate from an alumni file: an enrolment to convert, an alumni record to update, or a graduate to create. */
export interface ImportedAlumnus {
  mode: 'convert' | 'update' | 'create';
  enrolmentId: string | null;
  enrolmentNo: string;
  graduationYear: number;
  profile: ImportedProfile;
  person: {
    firstName: string; middleName: string | null; lastName: string | null; dateOfBirth: string;
    gender: 'female' | 'male' | 'transgender' | 'undisclosed'; admittedOn: string; noticeVersion: string;
  } | null;
}

// ------------------------------------------------------------ input schemas

export const alumniQuery = z.object({
  institutionId: uuid.optional(),
  graduationYear: z.coerce.number().int().min(1950).max(2200).optional(),
  occupation: occupation.optional(),
  q: z.string().trim().max(100).optional(),
});
export const candidatesQuery = z.object({ institutionId: uuid, batchId: uuid.optional() });
export const convertPost = z.strictObject({ enrolmentIds: z.array(uuid).min(1).max(1000), graduationYear: year });

const profileShape = {
  email: z.email().max(200).nullable(),
  mobile: z.string().trim().regex(/^\+?[0-9]{10,15}$/, 'a mobile number of 10 to 15 digits').nullable(),
  city: opt(2, 100),
  country: opt(2, 100),
  occupation: occupation.nullable(),
  organisation: opt(2, 200),
  designation: opt(2, 200),
  linkedinUrl: https.nullable(),
  achievements: z.string().trim().max(2000).nullable(),
};
/** Staff may correct a record and take a consent away on request, but never give one. */
export const alumniUpdate = z.strictObject({
  graduationYear: year.optional(),
  ...(Object.fromEntries(Object.entries(profileShape).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof typeof profileShape]: z.ZodOptional<(typeof profileShape)[K]>;
  }),
  contactConsent: z.literal(false).optional(),
  directoryConsent: z.literal(false).optional(),
});
/** The alumnus's own update: the whole profile and both consents. */
export const myProfilePut = z.strictObject({ ...profileShape, contactConsent: z.boolean(), directoryConsent: z.boolean() });
export const reasonPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });

const iso = z.iso.datetime({ offset: true });
const eventShape = {
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(5000),
  kind: z.enum(['reunion', 'talk', 'networking', 'mentoring', 'fundraiser', 'other']),
  startsAt: iso,
  endsAt: iso,
  venue: opt(2, 300),
  onlineUrl: https.nullable(),
  capacity: z.number().int().min(1).max(100_000).nullable(),
  maxGuests: z.number().int().min(0).max(10),
  registerUntil: iso,
  yearFrom: year.nullable(),
  yearTo: year.nullable(),
  /** An event for one chapter is open only to its members. */
  chapterId: uuid.nullable(),
};
export const eventFields = z.strictObject({
  institutionId: uuid,
  ...eventShape,
  description: eventShape.description.default(''),
  venue: eventShape.venue.default(null),
  onlineUrl: eventShape.onlineUrl.default(null),
  capacity: eventShape.capacity.default(null),
  maxGuests: eventShape.maxGuests.default(0),
  yearFrom: eventShape.yearFrom.default(null),
  yearTo: eventShape.yearTo.default(null),
  chapterId: eventShape.chapterId.default(null),
});
export const eventUpdate = z.strictObject(Object.fromEntries(Object.entries(eventShape).map(([k, v]) => [k, v.optional()])) as {
  [K in keyof typeof eventShape]: z.ZodOptional<(typeof eventShape)[K]>;
});
export const eventQuery = z.object({ institutionId: uuid.optional(), status: z.enum(['draft', 'published', 'cancelled', 'completed']).optional() });
export const chapterFields = z.strictObject({
  institutionId: uuid,
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(100),
  description: z.string().trim().max(2000).default(''),
});
export const chapterUpdate = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  city: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(2000).optional(),
  active: z.boolean().optional(),
});
const optText = (min: number, max: number) => z.string().trim().min(min).max(max).nullable().default(null);
export const receiptSettingsPut = z
  .strictObject({
    institutionId: uuid,
    legalName: optText(2, 200),
    address: optText(5, 500),
    pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'a PAN such as AAATR1234C').nullable().default(null),
    registrationNo: optText(5, 100),
    registrationFrom: z.iso.date().nullable().default(null),
    registrationUntil: z.iso.date().nullable().default(null),
    signatory: z.string().trim().min(2).max(120).default('Authorised signatory'),
    note: z.string().trim().max(1000).default(''),
  })
  .refine((v) => !v.registrationFrom || !v.registrationUntil || v.registrationUntil >= v.registrationFrom, {
    path: ['registrationUntil'],
    message: 'must be on or after the start',
  })
  .refine((v) => v.registrationNo || (!v.registrationFrom && !v.registrationUntil), { path: ['registrationNo'], message: 'give the registration number for its dates' });
export const offerPut = z.strictObject({
  areas: z.string().trim().min(2).max(300),
  about: z.string().trim().max(1000).default(''),
  capacity: z.number().int().min(1).max(20),
  active: z.boolean().default(true),
});
export const answerPost = z.strictObject({ accept: z.boolean(), reply: z.string().trim().max(1000).default('') });
export const askPost = z.strictObject({ offerId: uuid, note: z.string().trim().min(10).max(1000), consent: z.literal(true) });
export const attendancePut = z.strictObject({ alumniIds: z.array(uuid).max(10_000) });

const contributionShape = {
  kind: z.enum(['monetary', 'in_kind', 'service']),
  purpose: z.string().trim().min(2).max(200),
  amount: rupees.nullable(),
  description: z.string().trim().min(1).max(2000).nullable(),
};
const received = z.strictObject({
  receivedOn: z.iso.date(),
  paymentMode: opt(2, 40).default(null),
  paymentRef: opt(2, 100).default(null),
});
export const contributionFields = z.strictObject({
  alumniId: uuid,
  ...contributionShape,
  amount: contributionShape.amount.default(null),
  description: contributionShape.description.default(null),
  received: received.optional(),
});
export const contributionUpdate = z.strictObject(Object.fromEntries(Object.entries(contributionShape).map(([k, v]) => [k, v.optional()])) as {
  [K in keyof typeof contributionShape]: z.ZodOptional<(typeof contributionShape)[K]>;
});
export const receivePost = received;
export const contributionQuery = z.object({
  institutionId: uuid.optional(),
  alumniId: uuid.optional(),
  status: z.enum(['pledged', 'received', 'cancelled']).optional(),
});
export const myPledgePost = z.strictObject({ ...contributionShape, amount: contributionShape.amount.default(null), description: contributionShape.description.default(null) });
export const registerPost = z.strictObject({ guests: z.number().int().min(0).max(10).default(0) });
export const reportQuery = z.object({ institutionId: uuid });

// ------------------------------------------------------------ queries

type Row = Record<string, unknown>;
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });
const VIEW = ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'];

const ALUMNI = `
  select a.id, a.version, a.group_id as "groupId", a.institution_id as "institutionId", a.enrolment_id as "enrolmentId", a.student_id as "studentId",
         e.enrolment_no as "enrolmentNo", st.student_no as "studentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name,
         pr.code || ' ' || v.version_label as "programmeLabel", pr.name as "programmeName", b.code as "batchCode", a.graduation_year as "graduationYear",
         a.email, a.mobile, a.city, a.country, a.occupation, a.organisation, a.designation, a.linkedin_url as "linkedinUrl", a.achievements,
         a.contact_consent as "contactConsent", a.directory_consent as "directoryConsent", a.consent_updated_at as "consentUpdatedAt",
         a.self_updated_at as "selfUpdatedAt", a.created_at as "convertedAt",
         exists (select 1 from iam.user_role_assignments x join iam.roles r on r.id = x.role_id
                  where x.user_id = st.user_id and r.code = 'alumni' and x.scope_type = 'self' and x.group_id = a.group_id and x.revoked_at is null) as "portalAccess"
    from alu.alumni a
    join stu.enrolments e on e.id = a.enrolment_id
    join stu.students st on st.id = a.student_id
    join acad.batches b on b.id = e.batch_id
    join acad.programme_versions v on v.id = e.programme_version_id
    join acad.programmes pr on pr.id = v.programme_id`;

const EVENT = `
  select ev.id, ev.version, ev.group_id as "groupId", ev.institution_id as "institutionId", ev.title, ev.description, ev.kind, ev.starts_at as "startsAt",
         ev.ends_at as "endsAt", ev.venue, ev.online_url as "onlineUrl", ev.capacity, ev.max_guests as "maxGuests", ev.register_until as "registerUntil",
         ev.year_from as "yearFrom", ev.year_to as "yearTo", ev.chapter_id as "chapterId",
         (select c.name from alu.chapters c where c.id = ev.chapter_id) as "chapterName", ev.status, ev.published_at as "publishedAt", ev.cancel_reason as "cancelReason",
         (select count(*)::int from alu.registrations r where r.event_id = ev.id and r.status <> 'cancelled') as registered,
         alu.headcount(ev.id) as headcount,
         (select count(*)::int from alu.registrations r where r.event_id = ev.id and r.status = 'attended') as attended
    from alu.events ev`;

const CHAPTER = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.name, c.city, c.description, c.active,
         (select count(*)::int from alu.chapter_members m where m.chapter_id = c.id) as members
    from alu.chapters c`;

const CONTRIBUTION = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.alumni_id as "alumniId",
         concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "alumniName", a.graduation_year as "graduationYear", c.kind, c.purpose,
         c.amount::float8 as amount, c.description, c.status, c.pledged_by_self as "pledgedBySelf", c.started_online as "startedOnline", c.received_on::text as "receivedOn",
         c.payment_mode as "paymentMode", c.payment_ref as "paymentRef", c.receipt_no as "receiptNo", c.cancel_reason as "cancelReason",
         c.created_at as "createdAt",
         (select jsonb_build_object('status', o.status, 'note', o.note, 'paidAt', o.paid_at, 'gatewayPaymentId', o.gateway_payment_id)
            from fin.online_payments o where o.contribution_id = c.id order by o.created_at desc limit 1) as online
    from alu.contributions c join alu.alumni a on a.id = c.alumni_id join stu.students st on st.id = a.student_id`;

/** ALU-01: alumni conversion on completion, alumni records, events and contributions, and the alumni portal. */
@Injectable()
export class AlumniService {
  constructor(
    private readonly db: DbService,
    private readonly mail: AccountMail,
    private readonly students: StudentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ alumni records

  list(access: AccessContext, q: z.infer<typeof alumniQuery>) {
    return this.db.tx(access, async (tx) => {
      const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const { rows } = await tx.query(
        `${ALUMNI}
          where ($1::uuid is null or a.institution_id = $1) and ($2::int is null or a.graduation_year = $2)
            and ($3::alu.occupation is null or a.occupation = $3)
            and ($4::text is null or concat_ws(' ', st.first_name, st.middle_name, st.last_name, e.enrolment_no, a.organisation, a.city) ilike $4)
          order by a.graduation_year desc, name limit 2000`,
        [q.institutionId ?? null, q.graduationYear ?? null, q.occupation ?? null, like],
      );
      return { data: rows.filter((r) => this.canView(access, r)).map((r) => this.redact(access, r)) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof alumniUpdate>) {
    return this.db.tx(access, async (tx) => {
      const a = await this.alumnus(tx, access, id);
      access.assert('alu.alumni.manage', target(a));
      const v = { ...a, ...input };
      const r = await tx.query(
        `update alu.alumni set graduation_year = $3, email = $4, mobile = $5, city = $6, country = $7, occupation = $8, organisation = $9, designation = $10,
                linkedin_url = $11, achievements = $12, contact_consent = $13, directory_consent = $14, updated_by = $15
          where id = $1 and version = $2`,
        [id, version, v.graduationYear, v.email, v.mobile, v.city, v.country, v.occupation, v.organisation, v.designation, v.linkedinUrl, v.achievements,
          v.contactConsent, v.directoryConsent, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, id);
    });
  }

  /** Completed enrolments of an institution that are not alumni yet. */
  candidates(access: AccessContext, q: z.infer<typeof candidatesQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      access.assert('alu.alumni.manage', { groupId, institutionId: q.institutionId });
      const { rows } = await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name,
                pr.code || ' ' || v.version_label as "programmeLabel", b.id as "batchId", b.code as "batchCode", b.admission_year as "admissionYear",
                st.email, st.user_id is not null as "hasAccount",
                (select h.changed_at from stu.enrolment_status_history h where h.enrolment_id = e.id and h.to_status = 'completed' order by h.changed_at desc limit 1)
                  as "completedAt"
           from stu.enrolments e join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
           join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes pr on pr.id = v.programme_id
          where e.institution_id = $1 and e.status = 'completed' and ($2::uuid is null or e.batch_id = $2)
          order by b.code, e.enrolment_no`,
        [q.institutionId, q.batchId ?? null],
      );
      return { data: rows };
    });
  }

  /**
   * Converts completed enrolments into alumni records. A graduate who already has an account gets
   * the alumni role (own record only) at the same time.
   */
  convert(access: AccessContext, input: z.infer<typeof convertPost>) {
    return this.db.tx(access, async (tx) => {
      const ids = [...new Set(input.enrolmentIds)];
      const { rows } = await tx.query(
        `select e.id, e.group_id as "groupId", e.institution_id as "institutionId", e.status, e.enrolment_no as "enrolmentNo", st.email, st.mobile,
                st.user_id as "userId"
           from stu.enrolments e join stu.students st on st.id = e.student_id where e.id = any ($1::uuid[]) for update of e`,
        [ids],
      );
      if (rows.length !== ids.length) throw notFound('Enrolment');
      for (const e of rows) access.assert('alu.alumni.manage', target(e));
      const notDone = rows.filter((e) => e.status !== 'completed');
      if (notDone.length) {
        throw conflict(`Only completed enrolments can become alumni: ${notDone.map((e) => `${e.enrolmentNo} is ${e.status}`).join(', ')}`);
      }
      const year = new Date().getFullYear();
      if (input.graduationYear > year) throw invalid('The graduation year cannot be in the future');
      await tx.query(`update stu.enrolments set status = 'alumni', updated_by = $2 where id = any ($1::uuid[])`, [ids, access.user.id]);
      let access_ = 0;
      for (const e of rows) {
        await tx.query(
          `insert into alu.alumni (group_id, institution_id, enrolment_id, student_id, graduation_year, email, mobile, created_by, updated_by)
           select group_id, institution_id, id, student_id, $2, $3, $4, $5, $5 from stu.enrolments where id = $1`,
          [e.id, input.graduationYear, e.email, e.mobile, access.user.id],
        );
        if (e.userId && (await this.giveRole(tx, access, e.userId, e.groupId, e.institutionId))) access_++;
      }
      return { converted: rows.length, portalAccess: access_ };
    });
  }

  // ------------------------------------------------------------ alumni from Excel (AL-v1)

  /** What an alumni import for a batch needs: its enrolments, and whether new graduates can be created in it. */
  async importContext(tx: Tx, access: AccessContext, batchId: string) {
    const { rows: b } = await tx.query(
      `select b.id, b.code::text as code, b.name, b.status::text as status, b.admission_year as "admissionYear", b.programme_version_id as "programmeVersionId",
              b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId", v.status::text as "versionStatus"
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
        where b.id = $1`,
      [batchId],
    );
    if (!b[0]) throw notFound('Batch');
    const batch = b[0];
    const inst = { groupId: batch.groupId as string, institutionId: batch.institutionId as string };
    access.assert('alu.alumni.manage', inst);
    const enrolments = (
      await tx.query(
        `select e.id, e.enrolment_no::text as "enrolmentNo", e.status::text as status, st.first_name as "firstName", st.last_name as "lastName",
                to_char(st.date_of_birth, 'YYYY-MM-DD') as "dateOfBirth", a.id as "alumniId"
           from stu.enrolments e join stu.students st on st.id = e.student_id left join alu.alumni a on a.enrolment_id = e.id
          where e.batch_id = $1 order by e.enrolment_no`,
        [batchId],
      )
    ).rows as { id: string; enrolmentNo: string; status: string; firstName: string; lastName: string | null; dateOfBirth: string; alumniId: string | null }[];
    const why =
      batch.status !== 'active'
        ? `the batch ${batch.code} is inactive`
        : batch.versionStatus !== 'published'
          ? 'its programme version is not published'
          : !access.has('stu.student.manage', inst) || !access.has('stu.enrolment.manage', targetOf(batch))
            ? 'you cannot create student records and enrolments here'
            : null;
    return {
      target: inst,
      /** The institution's date today. */
      today: (await tx.query('select app.today($1)::text as d', [inst.institutionId])).rows[0].d as string,
      batch: { id: batchId, code: batch.code as string, name: batch.name as string, admissionYear: batch.admissionYear as number, programmeVersionId: batch.programmeVersionId as string },
      enrolments,
      /** Why graduates without a record cannot be created here, or null when they can. */
      cannotCreate: why,
    };
  }

  /** Enrolment numbers already used in the institution outside this batch. */
  async enrolmentNosElsewhere(tx: Tx, institutionId: string, batchId: string, nos: string[]) {
    const { rows } = await tx.query('select enrolment_no::text as no from stu.enrolments where institution_id = $1 and batch_id <> $2 and enrolment_no = any ($3::citext[])', [
      institutionId, batchId, nos,
    ]);
    return new Set(rows.map((r) => (r.no as string).toUpperCase()));
  }

  /**
   * Writes an AL-v1 file in one transaction: completed enrolments become alumni (with the portal
   * role for those with an account), alumni records get the file's details, and graduates with no
   * record get a student record with the consent notice, an enrolment taken through to completion,
   * and an alumni record. Consent to be contacted is never given here; only the alumnus can.
   */
  importAlumni(access: AccessContext, batchId: string, rows: ImportedAlumnus[], note: string, after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(
      access,
      async (tx) => {
        const ctx = await this.importContext(tx, access, batchId);
        const byId = new Map(ctx.enrolments.map((e) => [e.id, e]));
        const ids: string[] = [];
        const changed = (no: string) => conflict(`${no} changed after the file was checked; upload the file again`);
        for (const r of rows) {
          const p = r.profile;
          if (r.mode === 'update') {
            const e = byId.get(r.enrolmentId!);
            if (!e?.alumniId) throw changed(r.enrolmentNo);
            await tx.query(
              `update alu.alumni set graduation_year = $2, email = coalesce($3, email), mobile = coalesce($4, mobile), city = coalesce($5, city),
                      country = coalesce($6, country), occupation = coalesce($7::alu.occupation, occupation), organisation = coalesce($8, organisation),
                      designation = coalesce($9, designation), linkedin_url = coalesce($10, linkedin_url), updated_by = $11
                where id = $1`,
              [e.alumniId, r.graduationYear, p.email, p.mobile, p.city, p.country, p.occupation, p.organisation, p.designation, p.linkedinUrl, access.user.id],
            );
            ids.push(e.alumniId);
            continue;
          }
          let enrolmentId: string;
          if (r.mode === 'convert') {
            const e = byId.get(r.enrolmentId!);
            if (e?.status !== 'completed') throw changed(r.enrolmentNo);
            enrolmentId = e.id;
          } else {
            if (ctx.cannotCreate) throw conflict(`Graduates without a record cannot be created: ${ctx.cannotCreate}`);
            if (ctx.enrolments.some((e) => e.enrolmentNo.toUpperCase() === r.enrolmentNo.toUpperCase())) throw changed(r.enrolmentNo);
            const x = r.person!;
            const student = await this.students.createStudentIn(tx, access, {
              institutionId: ctx.target.institutionId, firstName: x.firstName, middleName: x.middleName, lastName: x.lastName, dateOfBirth: x.dateOfBirth,
              gender: x.gender, email: p.email, mobile: p.mobile,
              consent: { purpose: 'admission_and_academic_records', noticeVersion: x.noticeVersion, givenBy: 'self' },
            });
            const enrolment = await this.students.createEnrolmentIn(tx, access, {
              studentId: student.id as string, programmeVersionId: ctx.batch.programmeVersionId, batchId, admittedOn: x.admittedOn, enrolmentNo: r.enrolmentNo,
            });
            enrolmentId = enrolment.id;
            // An enrolment starts as admitted; walk it through the allowed steps, each kept in the status history.
            for (const to of ['active', 'completed']) {
              await tx.query(`update stu.enrolments set status = $2::stu.enrolment_status, updated_by = $3 where id = $1`, [enrolmentId, to, access.user.id]);
            }
          }
          const { rows: who } = await tx.query(
            `select e.group_id as "groupId", e.institution_id as "institutionId", st.email, st.mobile, st.user_id as "userId"
               from stu.enrolments e join stu.students st on st.id = e.student_id where e.id = $1`,
            [enrolmentId],
          );
          await tx.query(`update stu.enrolments set status = 'alumni', updated_by = $2 where id = $1`, [enrolmentId, access.user.id]);
          const { rows: made } = await tx.query(
            `insert into alu.alumni (group_id, institution_id, enrolment_id, student_id, graduation_year, email, mobile, city, country, occupation,
                                     organisation, designation, linkedin_url, created_by, updated_by)
             select group_id, institution_id, id, student_id, $2, $3, $4, $5, $6, $7::alu.occupation, $8, $9, $10, $11, $11 from stu.enrolments where id = $1
             returning id`,
            [enrolmentId, r.graduationYear, p.email ?? who[0].email, p.mobile ?? who[0].mobile, p.city, p.country, p.occupation, p.organisation, p.designation,
              p.linkedinUrl, access.user.id],
          );
          if (who[0].userId) await this.giveRole(tx, access, who[0].userId, who[0].groupId, who[0].institutionId);
          ids.push(made[0].id as string);
        }
        await after(tx, ids);
        return ids;
      },
      { reason: note },
    );
  }

  /** Gives an alumnus the alumni portal: links (or creates) their account and grants the alumni role. */
  async grantAccess(access: AccessContext, id: string) {
    const token = newToken();
    const out = await this.db.tx(access, async (tx) => {
      const a = await this.alumnus(tx, access, id);
      access.assert('alu.alumni.manage', target(a));
      const st = (await tx.query('select user_id, email from stu.students where id = $1', [a.studentId])).rows[0];
      let userId = st.user_id as string | null;
      let created = false;
      const email = ((a.email as string | null) ?? (st.email as string | null))?.toLowerCase() ?? null;
      if (!userId) {
        if (!email) throw unprocessable('No email address', [{ path: 'email', message: "add the alumnus's email address first; the sign-in link is sent there" }]);
        const found = (await tx.query('select id from iam.users where email = $1', [email])).rows[0];
        if (found) {
          const other = (await tx.query('select 1 from stu.students where user_id = $1 and id <> $2', [found.id, a.studentId])).rows[0];
          if (other) throw conflict("This email address already belongs to another student's account");
          userId = found.id as string;
        } else {
          userId = (
            await tx.query(
              `insert into iam.users (email, display_name, password_hash, person_type, person_id, created_by, updated_by)
               values ($1, $2, $3, 'student', $4, $5, $5) returning id`,
              [email, a.name, await hashPassword(newToken()), a.studentId, access.user.id],
            )
          ).rows[0].id as string;
          created = true;
        }
        await tx.query('update stu.students set user_id = $1 where id = $2', [userId, a.studentId]);
      }
      if (!(await this.giveRole(tx, access, userId, a.groupId as string, a.institutionId as string))) throw conflict('This alumnus already has alumni portal access');
      const seen = (await tx.query('select email, last_login_at from iam.users where id = $1', [userId])).rows[0];
      const invite = created || !seen.last_login_at;
      if (invite) {
        await tx.query(
          `insert into iam.one_time_tokens (user_id, purpose, token_hash, expires_at) values ($1, 'password_reset', $2, now() + interval '72 hours')`,
          [userId, sha256(token)],
        );
      }
      return { userId, to: seen.email as string, invite, alumnus: await this.detail(tx, access, id) };
    });
    if (out.invite) await this.mail.send(out.userId, out.to, 'account_invite', token);
    return out.alumnus;
  }

  revokeAccess(access: AccessContext, id: string, reason: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const a = await this.alumnus(tx, access, id);
        access.assert('alu.alumni.manage', target(a));
        const userId = (await tx.query('select user_id from stu.students where id = $1', [a.studentId])).rows[0].user_id as string | null;
        const r = userId
          ? await tx.query(
              `update iam.user_role_assignments x set revoked_at = now(), updated_by = $3 from iam.roles r
                where r.id = x.role_id and r.code = 'alumni' and x.scope_type = 'self' and x.user_id = $1 and x.group_id = $2 and x.revoked_at is null`,
              [userId, a.groupId, access.user.id],
            )
          : { rowCount: 0 };
        if (!r.rowCount) throw conflict('This alumnus has no alumni portal access');
        const other = await tx.query('select 1 from iam.user_role_assignments where user_id = $1 and revoked_at is null limit 1', [userId]);
        if (!other.rows[0]) await tx.query('update iam.sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [userId]);
        return this.detail(tx, access, id);
      },
      { reason },
    );
  }

  report(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('alu.alumni.view', { groupId, institutionId });
      const one = async (sql: string) => (await tx.query(sql, [institutionId])).rows;
      const [totals] = await one(
        `select count(*)::int as alumni, count(*) filter (where contact_consent)::int as "contactConsent",
                count(*) filter (where directory_consent)::int as "directoryConsent", count(*) filter (where self_updated_at is not null)::int as "selfUpdated",
                count(*) filter (where occupation is not null)::int as "outcomeKnown"
           from alu.alumni where institution_id = $1`,
      );
      const byYear = await one(
        `select graduation_year as "graduationYear", count(*)::int as alumni,
                count(*) filter (where occupation in ('employed', 'self_employed'))::int as working,
                count(*) filter (where occupation = 'higher_studies')::int as "higherStudies",
                count(*) filter (where occupation is null)::int as unknown
           from alu.alumni where institution_id = $1 group by graduation_year order by graduation_year desc`,
      );
      const byOccupation = await one(
        `select coalesce(occupation::text, 'unknown') as occupation, count(*)::int as alumni from alu.alumni where institution_id = $1
          group by 1 order by 2 desc`,
      );
      const [events] = await one(
        `select count(*) filter (where status in ('published', 'completed'))::int as held, count(*) filter (where status = 'completed')::int as completed,
                (select count(*)::int from alu.registrations r where r.institution_id = $1 and r.status <> 'cancelled') as registrations,
                (select count(*)::int from alu.registrations r where r.institution_id = $1 and r.status = 'attended') as attended
           from alu.events where institution_id = $1`,
      );
      const contributions = await one(
        `select extract(year from received_on)::int as year, count(*)::int as received,
                coalesce(sum(amount), 0)::float8 as amount, count(*) filter (where kind <> 'monetary')::int as "nonMonetary",
                count(distinct alumni_id)::int as contributors
           from alu.contributions where institution_id = $1 and status = 'received' group by 1 order by 1 desc`,
      );
      const [pledged] = await one(
        `select count(*)::int as pledges, coalesce(sum(amount), 0)::float8 as amount from alu.contributions where institution_id = $1 and status = 'pledged'`,
      );
      return { institutionId, totals, byYear, byOccupation, events, contributions, pledged };
    });
  }

  // ------------------------------------------------------------ events

  listEvents(access: AccessContext, q: z.infer<typeof eventQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${EVENT} where ($1::uuid is null or ev.institution_id = $1) and ($2::alu.event_status is null or ev.status = $2)
          order by case ev.status when 'published' then 0 when 'draft' then 1 else 2 end, ev.starts_at desc`,
        [q.institutionId ?? null, q.status ?? null],
      );
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  getEvent(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.eventDetail(tx, access, id));
  }

  createEvent(access: AccessContext, input: z.infer<typeof eventFields>) {
    this.checkEvent(input);
    return this.run(access, 'Event', async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('alu.event.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into alu.events (group_id, institution_id, title, description, kind, starts_at, ends_at, venue, online_url, capacity, max_guests, register_until,
                                 year_from, year_to, created_by, updated_by, chapter_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15, $16) returning id`,
        [groupId, input.institutionId, input.title, input.description, input.kind, input.startsAt, input.endsAt, input.venue, input.onlineUrl, input.capacity,
          input.maxGuests, input.registerUntil, input.yearFrom, input.yearTo, access.user.id, input.chapterId],
      );
      return this.eventDetail(tx, access, rows[0].id);
    });
  }

  updateEvent(access: AccessContext, id: string, version: number, input: z.infer<typeof eventUpdate>) {
    return this.run(access, 'Event', async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      const v = { ...ev, ...input } as unknown as z.infer<typeof eventFields>;
      this.checkEvent(v);
      if (ev.status === 'published' && v.capacity !== null && v.capacity < (ev.headcount as number)) {
        throw conflict(`${ev.headcount as number} people are already registered; the capacity cannot go below that`);
      }
      const r = await tx.query(
        `update alu.events set title = $3, description = $4, kind = $5, starts_at = $6, ends_at = $7, venue = $8, online_url = $9, capacity = $10,
                max_guests = $11, register_until = $12, year_from = $13, year_to = $14, updated_by = $15, chapter_id = $16
          where id = $1 and version = $2`,
        [id, version, v.title, v.description, v.kind, v.startsAt, v.endsAt, v.venue, v.onlineUrl, v.capacity, v.maxGuests, v.registerUntil, v.yearFrom,
          v.yearTo, access.user.id, v.chapterId],
      );
      if (!r.rowCount) throw precondition();
      return this.eventDetail(tx, access, id);
    });
  }

  removeEvent(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      const r = await tx.query('delete from alu.events where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  publishEvent(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Event', async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      const n = (await tx.query('select alu.publish_event($1, $2) as n', [id, version])).rows[0].n;
      if (n === null) throw precondition();
      return { notified: n, event: await this.eventDetail(tx, access, id) };
    });
  }

  cancelEvent(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, 'Event', async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      const ok = (await tx.query('select alu.cancel_event($1, $2, $3) as ok', [id, version, reason])).rows[0].ok;
      if (!ok) throw precondition();
      return this.eventDetail(tx, access, id);
    });
  }

  completeEvent(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Event', async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      const r = await tx.query(`update alu.events set status = 'completed', updated_by = $3 where id = $1 and version = $2`, [id, version, access.user.id]);
      if (!r.rowCount) throw precondition();
      return this.eventDetail(tx, access, id);
    });
  }

  markAttendance(access: AccessContext, id: string, alumniIds: string[]) {
    return this.run(access, 'Event', async (tx) => {
      const ev = await this.event(tx, access, id);
      access.assert('alu.event.manage', target(ev));
      await tx.query('select alu.mark_attendance($1, $2::uuid[])', [id, [...new Set(alumniIds)]]);
      return this.eventDetail(tx, access, id);
    });
  }

  // ------------------------------------------------------------ contributions

  listContributions(access: AccessContext, q: z.infer<typeof contributionQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${CONTRIBUTION} where ($1::uuid is null or c.institution_id = $1) and ($2::uuid is null or c.alumni_id = $2)
            and ($3::alu.contribution_status is null or c.status = $3)
          order by case c.status when 'pledged' then 0 else 1 end, coalesce(c.received_on, c.created_at::date) desc, c.created_at desc limit 2000`,
        [q.institutionId ?? null, q.alumniId ?? null, q.status ?? null],
      );
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  createContribution(access: AccessContext, input: z.infer<typeof contributionFields>) {
    this.checkContribution(input);
    return this.run(access, 'Contribution', async (tx) => {
      const a = await this.alumnus(tx, access, input.alumniId);
      access.assert('alu.contribution.manage', target(a));
      const { rows } = await tx.query(
        `insert into alu.contributions (group_id, institution_id, alumni_id, kind, purpose, amount, description, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id, version`,
        [a.groupId, a.institutionId, a.id, input.kind, input.purpose, input.amount?.toFixed(2) ?? null, input.description, access.user.id],
      );
      if (input.received) await this.receiveIn(tx, rows[0].id, rows[0].version, input.received);
      return this.contribution(tx, access, rows[0].id);
    });
  }

  updateContribution(access: AccessContext, id: string, version: number, input: z.infer<typeof contributionUpdate>) {
    return this.run(access, 'Contribution', async (tx) => {
      const c = await this.contribution(tx, access, id);
      access.assert('alu.contribution.manage', target(c));
      const v = { ...c, ...input } as unknown as z.infer<typeof contributionFields>;
      this.checkContribution(v);
      const r = await tx.query(
        'update alu.contributions set kind = $3, purpose = $4, amount = $5, description = $6, updated_by = $7 where id = $1 and version = $2',
        [id, version, v.kind, v.purpose, v.amount?.toFixed(2) ?? null, v.description, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.contribution(tx, access, id);
    });
  }

  receiveContribution(access: AccessContext, id: string, version: number, input: z.infer<typeof receivePost>) {
    return this.run(access, 'Contribution', async (tx) => {
      const c = await this.contribution(tx, access, id);
      access.assert('alu.contribution.manage', target(c));
      await this.receiveIn(tx, id, version, input);
      return this.contribution(tx, access, id);
    });
  }

  cancelContribution(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, 'Contribution', async (tx) => {
      const c = await this.contribution(tx, access, id);
      access.assert('alu.contribution.manage', target(c));
      const r = await tx.query(
        `update alu.contributions set status = 'cancelled', cancel_reason = $3, updated_by = $4 where id = $1 and version = $2`,
        [id, version, reason, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.contribution(tx, access, id);
    });
  }

  // ------------------------------------------------------------ mentoring

  /** Who is mentoring whom, for those who see alumni records; never the notes or replies. */
  listMentorships(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = { groupId: await this.groupOf(tx, institutionId), institutionId };
      if (!VIEW.some((p) => access.has(p, t))) throw notFound('Institution');
      const { rows } = await tx.query(
        `select m.id, m.status, m.requested_at as "requestedAt", m.decided_at as "decidedAt", m.ended_at as "endedAt", m.ended_by as "endedBy",
                concat_ws(' ', ast.first_name, ast.middle_name, ast.last_name) as mentor, a.graduation_year as "graduationYear",
                concat_ws(' ', st.first_name, st.middle_name, st.last_name) as student, e.enrolment_no as "enrolmentNo", b.code as "batchCode"
           from alu.mentorships m join alu.alumni a on a.id = m.alumni_id join stu.students ast on ast.id = a.student_id
           join stu.enrolments e on e.id = m.enrolment_id join stu.students st on st.id = e.student_id join acad.batches b on b.id = e.batch_id
          where m.institution_id = $1 order by m.requested_at desc limit 1000`,
        [institutionId],
      );
      const offers = (await tx.query('select count(*) filter (where active)::int as active from alu.mentor_offers where institution_id = $1', [institutionId])).rows[0];
      return { activeOffers: offers.active, data: rows };
    });
  }

  myMentoring(access: AccessContext, alumniId: string) {
    return this.run(access, 'Alumni record', async (tx) => (await tx.query('select portal.alumni_mentoring($1) as x', [alumniId])).rows[0].x);
  }

  setOffer(access: AccessContext, alumniId: string, input: z.infer<typeof offerPut>) {
    return this.mentoringCall(access, alumniId, 'select portal.alumni_set_offer($1, $2, $3, $4, $5)', [alumniId, input.areas, input.about, input.capacity, input.active]);
  }

  answerMentoring(access: AccessContext, alumniId: string, mentorshipId: string, input: z.infer<typeof answerPost>) {
    return this.mentoringCall(access, alumniId, 'select portal.alumni_answer_mentoring($1, $2, $3, $4)', [alumniId, mentorshipId, input.accept, input.reply]);
  }

  endMentoring(access: AccessContext, alumniId: string, mentorshipId: string) {
    return this.mentoringCall(access, alumniId, 'select portal.alumni_end_mentoring($1, $2)', [alumniId, mentorshipId]);
  }

  studentMentoring(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => (await tx.query('select portal.my_mentoring($1) as x', [enrolmentId])).rows[0].x);
  }

  askMentor(access: AccessContext, enrolmentId: string, input: z.infer<typeof askPost>) {
    return this.studentCall(access, enrolmentId, 'select portal.ask_mentor($1, $2, $3)', [enrolmentId, input.offerId, input.note]);
  }

  leaveMentoring(access: AccessContext, enrolmentId: string, mentorshipId: string) {
    return this.studentCall(access, enrolmentId, 'select portal.leave_mentoring($1, $2)', [enrolmentId, mentorshipId]);
  }

  private mentoringCall(access: AccessContext, alumniId: string, sql: string, params: unknown[]) {
    return this.run(access, 'Request', async (tx) => {
      await tx.query(sql, params);
      return (await tx.query('select portal.alumni_mentoring($1) as x', [alumniId])).rows[0].x;
    });
  }

  private studentCall(access: AccessContext, enrolmentId: string, sql: string, params: unknown[]) {
    return this.run(access, 'Request', async (tx) => {
      await tx.query(sql, params);
      return (await tx.query('select portal.my_mentoring($1) as x', [enrolmentId])).rows[0].x;
    });
  }

  // ------------------------------------------------------------ donation receipts

  getReceiptSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = { groupId: await this.groupOf(tx, institutionId), institutionId };
      if (!VIEW.some((p) => access.has(p, t))) throw notFound('Institution');
      const s = (
        await tx.query(
          `select version, legal_name as "legalName", address, pan, registration_no as "registrationNo", registration_from::text as "registrationFrom",
                  registration_until::text as "registrationUntil", signatory, note
             from alu.receipt_settings where institution_id = $1`,
          [institutionId],
        )
      ).rows[0];
      return s
        ? { institutionId, ...s }
        : { institutionId, version: null, legalName: null, address: null, pan: null, registrationNo: null, registrationFrom: null, registrationUntil: null, signatory: 'Authorised signatory', note: '' };
    });
  }

  putReceiptSettings(access: AccessContext, version: number | null, input: z.infer<typeof receiptSettingsPut>) {
    return this.db
      .tx(access, async (tx) => {
        const groupId = await this.groupOf(tx, input.institutionId);
        access.assert('alu.contribution.manage', { groupId, institutionId: input.institutionId });
        const cur = (await tx.query('select version from alu.receipt_settings where institution_id = $1', [input.institutionId])).rows[0];
        const v = [input.legalName, input.address, input.pan, input.registrationNo, input.registrationFrom, input.registrationUntil, input.signatory, input.note];
        if (!cur) {
          await tx.query(
            `insert into alu.receipt_settings (institution_id, group_id, legal_name, address, pan, registration_no, registration_from, registration_until, signatory, note,
                                               created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
            [input.institutionId, groupId, ...v, access.user.id],
          );
        } else {
          if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
          const r = await tx.query(
            `update alu.receipt_settings set legal_name = $3, address = $4, pan = $5, registration_no = $6, registration_from = $7, registration_until = $8,
                    signatory = $9, note = $10, updated_by = $11
              where institution_id = $1 and version = $2`,
            [input.institutionId, version, ...v, access.user.id],
          );
          if (!r.rowCount) throw precondition();
        }
      })
      .then(() => this.getReceiptSettings(access, input.institutionId));
  }

  /** The receipt of a received contribution, for those who can see contributions. */
  receipt(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const c = await this.contribution(tx, access, id);
      if (c.status !== 'received') throw notFound('Receipt');
      return this.receiptFile((await tx.query('select alu.receipt_data($1) as x', [id])).rows[0].x);
    });
  }

  /** The alumnus's own receipt. */
  myReceipt(access: AccessContext, alumniId: string, contributionId: string) {
    return this.run(access, 'Receipt', async (tx) =>
      this.receiptFile((await tx.query('select portal.alumni_receipt($1, $2) as x', [alumniId, contributionId])).rows[0].x),
    );
  }

  private receiptFile(d: ReceiptData) {
    return { filename: `${d.receiptNo.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`, content: receiptPdf(d, this.config.WEB_BASE_URL) };
  }

  // ------------------------------------------------------------ chapters

  listChapters(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${CHAPTER} where c.institution_id = $1 order by c.active desc, c.city, c.name`, [institutionId]);
      return { data: rows.filter((r) => this.canView(access, r)) };
    });
  }

  getChapter(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.chapterDetail(tx, access, id));
  }

  createChapter(access: AccessContext, input: z.infer<typeof chapterFields>) {
    return this.run(access, 'Chapter', async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('alu.alumni.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into alu.chapters (group_id, institution_id, name, city, description, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
        [groupId, input.institutionId, input.name, input.city, input.description, access.user.id],
      );
      return this.chapterDetail(tx, access, rows[0].id);
    });
  }

  updateChapter(access: AccessContext, id: string, version: number, input: z.infer<typeof chapterUpdate>) {
    return this.run(access, 'Chapter', async (tx) => {
      const c = await this.chapter(tx, access, id);
      access.assert('alu.alumni.manage', target(c));
      const v = { ...c, ...input } as Row;
      const r = await tx.query(
        'update alu.chapters set name = $3, city = $4, description = $5, active = $6, updated_by = $7 where id = $1 and version = $2',
        [id, version, v.name, v.city, v.description, v.active, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.chapterDetail(tx, access, id);
    });
  }

  private async chapter(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${CHAPTER} where c.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Chapter');
    return rows[0] as Row & { version: number };
  }

  /** Those who can see alumni records see every member of a chapter. */
  private async chapterDetail(tx: Tx, access: AccessContext, id: string) {
    const c = await this.chapter(tx, access, id);
    c.memberList = (
      await tx.query(
        `select a.id as "alumniId", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name, a.graduation_year as "graduationYear", a.city,
                a.organisation, m.joined_at as "joinedAt"
           from alu.chapter_members m join alu.alumni a on a.id = m.alumni_id join stu.students st on st.id = a.student_id
          where m.chapter_id = $1 order by name`,
        [id],
      )
    ).rows;
    return c;
  }

  // ------------------------------------------------------------ the alumnus's own record

  joinChapter(access: AccessContext, id: string, chapterId: string) {
    return this.myCall(access, 'Chapter', 'select portal.alumni_join_chapter($1, $2)', [id, chapterId]);
  }

  leaveChapter(access: AccessContext, id: string, chapterId: string) {
    return this.myCall(access, 'Chapter', 'select portal.alumni_leave_chapter($1, $2)', [id, chapterId]);
  }

  mine(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({ data: (await tx.query('select portal.my_alumni() as x')).rows[0].x }));
  }

  updateMine(access: AccessContext, id: string, version: number, input: z.infer<typeof myProfilePut>) {
    return this.run(access, 'Alumni record', async (tx) => {
      const ok = (await tx.query('select portal.alumni_update($1, $2, $3) as ok', [id, version, JSON.stringify(input)])).rows[0].ok;
      if (!ok) throw precondition();
      return { data: (await tx.query('select portal.my_alumni() as x')).rows[0].x };
    });
  }

  register(access: AccessContext, id: string, eventId: string, guests: number) {
    return this.myCall(access, 'Event', 'select portal.alumni_register($1, $2, $3)', [id, eventId, guests]);
  }

  unregister(access: AccessContext, id: string, eventId: string) {
    return this.myCall(access, 'Event', 'select portal.alumni_unregister($1, $2)', [id, eventId]);
  }

  pledge(access: AccessContext, id: string, input: z.infer<typeof myPledgePost>) {
    this.checkContribution(input);
    return this.myCall(access, 'Alumni record', 'select portal.alumni_pledge($1, $2, $3, $4, $5)', [
      id, input.kind, input.purpose, input.amount?.toFixed(2) ?? null, input.description,
    ]);
  }

  withdrawPledge(access: AccessContext, id: string, contributionId: string) {
    return this.myCall(access, 'Contribution', 'select portal.alumni_withdraw_pledge($1, $2)', [id, contributionId]);
  }

  directory(access: AccessContext, id: string, q: string | undefined) {
    return this.run(access, 'Alumni record', async (tx) => ({
      data: (await tx.query('select portal.alumni_directory($1, $2) as x', [id, q ?? null])).rows[0].x,
    }));
  }

  // ------------------------------------------------------------ helpers

  private myCall(access: AccessContext, what: string, sql: string, params: unknown[]) {
    return this.run(access, what, async (tx) => {
      await tx.query(sql, params);
      return { data: (await tx.query('select portal.my_alumni() as x')).rows[0].x };
    });
  }

  /** Grants the alumni role ('self' scope) unless the user already holds it in the group. */
  private async giveRole(tx: Tx, access: AccessContext, userId: string, groupId: string, institutionId: string) {
    const active = await tx.query(
      `select 1 from iam.user_role_assignments x join iam.roles r on r.id = x.role_id
        where x.user_id = $1 and r.code = 'alumni' and x.scope_type = 'self' and x.group_id = $2 and x.revoked_at is null`,
      [userId, groupId],
    );
    if (active.rows[0]) return false;
    await tx.query(
      `insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id, created_by, updated_by)
       select $1, r.id, 'self', $2, $3, $4, $4 from iam.roles r where r.code = 'alumni' and r.group_id is null`,
      [userId, groupId, institutionId, access.user.id],
    );
    return true;
  }

  private async receiveIn(tx: Tx, id: string, version: number, input: z.infer<typeof receivePost>) {
    const no = (await tx.query('select alu.receive_contribution($1, $2, $3, $4, $5) as no', [id, version, input.receivedOn, input.paymentMode, input.paymentRef]))
      .rows[0].no;
    if (no === null) throw precondition();
    return no as string;
  }

  private checkEvent(e: { startsAt: string; endsAt: string; registerUntil: string; venue: string | null; onlineUrl: string | null; yearFrom: number | null; yearTo: number | null }) {
    if (new Date(e.endsAt) <= new Date(e.startsAt)) throw invalid('The event must end after it starts');
    if (new Date(e.registerUntil) > new Date(e.endsAt)) throw invalid('Registration must close before the event ends');
    if (!e.venue && !e.onlineUrl) throw invalid('Give a venue, an online link, or both');
    if (e.yearFrom !== null && e.yearTo !== null && e.yearTo < e.yearFrom) throw invalid('The last graduation year is before the first');
  }

  private checkContribution(c: { kind: string; amount: number | null; description: string | null }) {
    if (c.kind === 'monetary' && c.amount === null) throw invalid('Give the amount of a monetary contribution');
    if (c.kind !== 'monetary' && c.amount !== null) throw invalid('Only a monetary contribution has an amount; describe the rest');
    if (c.kind !== 'monetary' && !c.description) throw invalid('Describe what is being contributed');
  }

  private canView(access: AccessContext, r: Row) {
    const t = target(r);
    return VIEW.some((p) => access.has(p, t));
  }

  /** Contact details are shown only to those who manage alumni records. */
  private redact(access: AccessContext, r: Row) {
    return access.has('alu.alumni.manage', target(r)) ? r : { ...r, email: null, mobile: null };
  }

  private async alumnus(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${ALUMNI} where a.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Alumni record');
    return rows[0] as Row & { version: number };
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const a = this.redact(access, await this.alumnus(tx, access, id)) as Row & { version: number };
    a.events = (
      await tx.query(
        `select ev.id, ev.title, ev.starts_at as "startsAt", ev.status as "eventStatus", r.status, r.guests
           from alu.registrations r join alu.events ev on ev.id = r.event_id where r.alumni_id = $1 order by ev.starts_at desc`,
        [id],
      )
    ).rows;
    a.contributions = (await tx.query(`${CONTRIBUTION} where c.alumni_id = $1 order by c.created_at desc`, [id])).rows;
    return a;
  }

  private async event(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${EVENT} where ev.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Event');
    return rows[0] as Row & { version: number };
  }

  private async eventDetail(tx: Tx, access: AccessContext, id: string) {
    const ev = await this.event(tx, access, id);
    const manage = access.has('alu.alumni.manage', target(ev)) || access.has('alu.event.manage', target(ev));
    ev.registrations = (
      await tx.query(
        `select r.alumni_id as "alumniId", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name, a.graduation_year as "graduationYear",
                pr.code as "programmeCode", r.status, r.guests, r.registered_at as "registeredAt", case when $2 then a.email end as email,
                case when $2 then a.mobile end as mobile
           from alu.registrations r join alu.alumni a on a.id = r.alumni_id join stu.students st on st.id = a.student_id
           join stu.enrolments e on e.id = a.enrolment_id join acad.programme_versions v on v.id = e.programme_version_id
           join acad.programmes pr on pr.id = v.programme_id
          where r.event_id = $1 order by r.status = 'cancelled', name`,
        [id, manage],
      )
    ).rows;
    return ev;
  }

  private async contribution(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${CONTRIBUTION} where c.id = $1`, [id]);
    if (!rows[0] || !this.canView(access, rows[0])) throw notFound('Contribution');
    return rows[0] as Row & { version: number };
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
          const names: Record<string, string> = { alumni: 'Alumni record', event: 'Event', contribution: 'Contribution', chapter: 'Chapter', enrolment: 'Enrolment', mentor: 'Mentor', request: 'Request' };
          throw notFound(names[msg.split(' ')[0]] ?? what);
        }
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
