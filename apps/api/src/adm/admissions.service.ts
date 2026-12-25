import { Inject, Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { decryptField, encryptField, newToken, sha256 } from '../auth/crypto';
import { Mailer } from '../auth/mailer';
import { targetOf } from '../acad/acad.service';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { aadhaarHash, maskAadhaar } from '../stu/identity';
import { StudentsService } from '../stu/students.service';
import {
  ADMISSION_RULES_TEMPLATE, type AdmissionRules, admissionRulesV1, checkInputs, eligibility, meritOrder, meritScore,
} from './rules';
import type * as S from './admissions.schemas';

export const CYCLES: TableDef = {
  table: 'adm.cycles',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id', batchId: 'batch_id',
    code: 'code', name: 'name', opensOn: 'opens_on', closesOn: 'closes_on', acceptsPublic: 'accepts_public',
    noticeVersion: 'notice_version', rules: 'rules', status: 'status',
    feeHeadId: 'fee_head_id', admissionFee: 'admission_fee', feeDueDays: 'fee_due_days',
  },
  jsonFields: ['rules'],
  numberFields: ['admissionFee'],
};
/** Never selects the Aadhaar ciphertext, its hash or the tracking-token hash. */
export const APPLICATIONS: TableDef = {
  table: 'adm.applications',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', cycleId: 'cycle_id', applicationNo: 'application_no', source: 'source',
    firstName: 'first_name', middleName: 'middle_name', lastName: 'last_name', dateOfBirth: 'date_of_birth', gender: 'gender',
    categoryId: 'category_id', email: 'email', mobile: 'mobile', aadhaarLast4: 'aadhaar_last4', inputs: 'inputs',
    consentGivenBy: 'consent_given_by', consentGuardianName: 'consent_guardian_name', consentNoticeVersion: 'consent_notice_version',
    status: 'status', statusNote: 'status_note', meritScore: 'merit_score::float8', meritRank: 'merit_rank',
    allottedPool: 'allotted_pool', allottedCategoryId: 'allotted_category_id', studentId: 'student_id', enrolmentId: 'enrolment_id',
  },
  jsonFields: ['inputs'],
};
const APPLICATIONS_W: TableDef = {
  ...APPLICATIONS,
  fields: { ...APPLICATIONS.fields, meritScore: 'merit_score', aadhaarEnc: 'aadhaar_enc', aadhaarHash: 'aadhaar_hash' },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };

const LIVE = ['eligible', 'waitlisted', 'offered', 'accepted', 'enrolled'];
const HOLDING_SEAT = ['offered', 'accepted', 'enrolled'];
const masked = <T extends Row>(a: T) => ({ ...a, aadhaarMasked: maskAadhaar(a.aadhaarLast4 as string | null) });

@Injectable()
export class AdmissionsService {
  constructor(
    private readonly db: DbService,
    private readonly students: StudentsService,
    private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ cycles

  template() {
    return ADMISSION_RULES_TEMPLATE;
  }

  listCycles(access: AccessContext, q: { institutionId?: string; programmeVersionId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `programme_version_id = ${p}`, q.programmeVersionId);
      f.add((p) => `status = ${p}::adm.cycle_status`, q.status);
      return listRows<Row>(tx, CYCLES, f, q);
    });
  }

  getCycle(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const cycle = await getRow<Row>(tx, CYCLES, id, 'Admission cycle');
      access.assert('adm.cycle.view', await this.target(tx, cycle.programmeVersionId as string));
      const seats = (
        await tx.query(
          `select s.id, s.version, s.category_id as "categoryId", s.seats, rc.code as "categoryCode", rc.name as "categoryName",
                  (select count(*)::int from adm.applications a
                    where a.cycle_id = s.cycle_id and a.status in ('offered','accepted','enrolled')
                      and ((s.category_id is null and a.allotted_pool = 'open')
                        or (a.allotted_pool = 'reserved' and a.allotted_category_id = s.category_id))) as "taken"
             from adm.cycle_seats s left join stu.reservation_categories rc on rc.id = s.category_id
            where s.cycle_id = $1 order by s.category_id nulls first, rc.code`,
          [id],
        )
      ).rows;
      const counts = Object.fromEntries(
        (await tx.query(`select status, count(*)::int as n from adm.applications where cycle_id = $1 group by status`, [id])).rows.map(
          (r) => [r.status, r.n],
        ),
      );
      const pv = (
        await tx.query(
          `select p.code || ' ' || v.version_label as label from acad.programme_versions v join acad.programmes p on p.id = v.programme_id where v.id = $1`,
          [cycle.programmeVersionId],
        )
      ).rows[0];
      return { ...cycle, programmeLabel: pv?.label ?? null, seats, counts };
    });
  }

  createCycle(access: AccessContext, input: S.CycleCreate) {
    const rules = checkRules(input.rules);
    return this.db.tx(access, async (tx) => {
      const t = await this.target(tx, input.programmeVersionId);
      access.assert('adm.cycle.manage', t);
      return insertRow<Row>(tx, CYCLES, { ...input, rules, groupId: t.groupId, institutionId: t.institutionId }, access.user.id);
    });
  }

  updateCycle(access: AccessContext, id: string, version: number, input: S.CycleUpdate, reason?: string) {
    const rules = input.rules === undefined ? undefined : checkRules(input.rules);
    return this.db.tx(
      access,
      async (tx) => {
        const cycle = await getRow<Row>(tx, CYCLES, id, 'Admission cycle');
        access.assert('adm.cycle.manage', await this.target(tx, cycle.programmeVersionId as string));
        const opens = input.opensOn ?? (cycle.opensOn as string);
        const closes = input.closesOn ?? (cycle.closesOn as string);
        if (closes < opens) throw unprocessable('Invalid dates', [{ path: 'closesOn', message: 'must be on or after the opening date' }]);
        return updateRow<Row>(tx, CYCLES, id, version, { ...input, rules }, 'Admission cycle');
      },
      { reason },
    );
  }

  setCycleStatus(access: AccessContext, id: string, version: number, status: 'open' | 'closed', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const cycle = await getRow<Row>(tx, CYCLES, id, 'Admission cycle');
        access.assert('adm.cycle.manage', await this.target(tx, cycle.programmeVersionId as string));
        if (status === 'open') {
          const { rows } = await tx.query('select coalesce(sum(seats), 0)::int as n from adm.cycle_seats where cycle_id = $1', [id]);
          if (rows[0].n === 0) throw conflict('Set the seat matrix before opening the cycle');
        }
        return updateRow<Row>(tx, CYCLES, id, version, { status }, 'Admission cycle');
      },
      { reason },
    );
  }

  /** Replaces the seat matrix: one row per pool, categoryId null for the open pool. */
  replaceSeats(access: AccessContext, id: string, seats: { categoryId: string | null; seats: number }[]) {
    return this.db.tx(access, async (tx) => {
      const cycle = await getRow<Row>(tx, CYCLES, id, 'Admission cycle');
      access.assert('adm.cycle.manage', await this.target(tx, cycle.programmeVersionId as string));
      for (const s of seats) await this.checkCategory(tx, cycle.groupId as string, s.categoryId, 'seats');
      const taken = (
        await tx.query(
          `select allotted_pool as pool, allotted_category_id as "categoryId", count(*)::int as n from adm.applications
            where cycle_id = $1 and status in ('offered','accepted','enrolled') group by 1, 2`,
          [id],
        )
      ).rows;
      for (const t of taken) {
        const key = t.pool === 'open' ? null : t.categoryId;
        const n = seats.find((s) => s.categoryId === key)?.seats ?? 0;
        if (n < t.n) throw conflict(`${t.n} seats in that pool are already offered or filled; the pool cannot go below that`);
      }
      await tx.query('delete from adm.cycle_seats where cycle_id = $1', [id]);
      for (const s of seats) {
        await tx.query(
          `insert into adm.cycle_seats (group_id, institution_id, cycle_id, category_id, seats, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $6)`,
          [cycle.groupId, cycle.institutionId, id, s.categoryId, s.seats, access.user.id],
        );
      }
    });
  }

  // ------------------------------------------------------------ applications

  listApplications(access: AccessContext, q: { cycleId?: string; status?: string; q?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `cycle_id = ${p}`, q.cycleId);
      f.add((p) => `status = ${p}::adm.application_status`, q.status);
      f.add(
        (p) => `((first_name || ' ' || coalesce(last_name, '')) ilike '%' || ${p}::text || '%' or application_no ilike ${p}::text || '%')`,
        q.q,
      );
      const page = await listRows<Row>(tx, APPLICATIONS, f, q);
      // Only institutions where the caller may view applications (RLS already limits to visible ones).
      const visible = [];
      for (const a of page.data) {
        if (access.has('adm.application.view', { groupId: a.groupId as string, institutionId: a.institutionId as string })) visible.push(masked(a));
      }
      return { ...page, data: visible };
    });
  }

  getApplication(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const a = await getRow<Row>(tx, APPLICATIONS, id, 'Application');
      const cycle = await getRow<Row>(tx, CYCLES, a.cycleId as string, 'Admission cycle');
      access.assert('adm.application.view', await this.target(tx, cycle.programmeVersionId as string));
      const history = (
        await tx.query(
          `select h.from_status as "fromStatus", h.to_status as "toStatus", h.reason, h.changed_at as "changedAt", u.display_name as "changedBy"
             from adm.application_history h left join iam.users u on u.id = h.changed_by
            where h.application_id = $1 order by h.changed_at, h.id`,
          [id],
        )
      ).rows;
      return { ...masked(a), cycle: { id: cycle.id, code: cycle.code, name: cycle.name, status: cycle.status, rules: cycle.rules, batchId: cycle.batchId, programmeVersionId: cycle.programmeVersionId }, history };
    });
  }

  createApplication(access: AccessContext, input: S.ApplicationCreate) {
    return this.db.tx(access, async (tx) => {
      const cycle = await getRow<Row>(tx, CYCLES, input.cycleId, 'Admission cycle');
      access.assert('adm.application.manage', await this.target(tx, cycle.programmeVersionId as string));
      const values = await this.applicantValues(tx, cycle, input);
      const applicationNo = (await tx.query('select stu.next_number($1, $2, $3) as n', [cycle.groupId, cycle.institutionId, 'application'])).rows[0].n;
      const row = await insertRow<Row>(
        tx,
        APPLICATIONS_W,
        {
          ...values, cycleId: cycle.id, groupId: cycle.groupId, institutionId: cycle.institutionId, applicationNo, source: 'office',
          consentNoticeVersion: cycle.noticeVersion,
        },
        access.user.id,
      );
      return masked(await getRow<Row>(tx, APPLICATIONS, row.id, 'Application'));
    });
  }

  updateApplication(access: AccessContext, id: string, version: number, input: S.ApplicationUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const a = await getRow<Row>(tx, APPLICATIONS, id, 'Application');
        const cycle = await getRow<Row>(tx, CYCLES, a.cycleId as string, 'Admission cycle');
        access.assert('adm.application.manage', await this.target(tx, cycle.programmeVersionId as string));
        if (input.inputs) {
          const errors = checkInputs(cycle.rules as AdmissionRules, input.inputs);
          if (errors.length) throw unprocessable('Some scores are invalid', errors);
        }
        if (input.categoryId !== undefined) await this.checkCategory(tx, cycle.groupId as string, input.categoryId);
        await updateRow(tx, APPLICATIONS_W, id, version, input, 'Application');
        return masked(await getRow<Row>(tx, APPLICATIONS, id, 'Application'));
      },
      { reason },
    );
  }

  /**
   * verify: the office checked the marks; eligibility is then evaluated straight away.
   * reject / withdraw / decline need a reason. accept records that the applicant took the offer.
   */
  act(access: AccessContext, id: string, version: number, action: 'verify' | 'reject' | 'withdraw' | 'accept' | 'decline', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const a = await getRow<Row>(tx, APPLICATIONS, id, 'Application');
        const cycle = await getRow<Row>(tx, CYCLES, a.cycleId as string, 'Admission cycle');
        access.assert('adm.application.manage', await this.target(tx, cycle.programmeVersionId as string));
        const next = { verify: 'verified', reject: 'rejected', withdraw: 'withdrawn', accept: 'accepted', decline: 'declined' }[action];
        let row = await updateRow<Row>(tx, APPLICATIONS_W, id, version, { status: next, statusNote: null }, 'Application');
        if (action === 'verify') {
          const rules = cycle.rules as AdmissionRules;
          const code = a.categoryId
            ? ((await tx.query('select code from stu.reservation_categories where id = $1', [a.categoryId])).rows[0]?.code as string)
            : null;
          const reasons = eligibility(
            rules,
            { inputs: a.inputs as Record<string, number>, categoryCode: code, dateOfBirth: a.dateOfBirth as string },
            cycle.opensOn as string,
          );
          await tx.query("select set_config('app.reason', '', true)");
          row = await updateRow<Row>(
            tx,
            APPLICATIONS_W,
            id,
            row.version,
            reasons.length ? { status: 'ineligible', statusNote: reasons.join('; ') } : { status: 'eligible', statusNote: 'Meets the eligibility rules' },
            'Application',
          );
        }
        return masked(await getRow<Row>(tx, APPLICATIONS, row.id, 'Application'));
      },
      { reason },
    );
  }

  /** Scores and ranks every live applicant of a closed cycle by the cycle's merit rule. */
  meritList(access: AccessContext, cycleId: string) {
    return this.db.tx(access, async (tx) => {
      const cycle = await getRow<Row>(tx, CYCLES, cycleId, 'Admission cycle', true);
      access.assert('adm.merit.run', await this.target(tx, cycle.programmeVersionId as string));
      if (cycle.status !== 'closed') throw conflict('Close the cycle to applications before generating the merit list');
      const rules = cycle.rules as AdmissionRules;
      const { rows } = await tx.query(
        `select id, application_no as "applicationNo", date_of_birth as "dateOfBirth", inputs from adm.applications
          where cycle_id = $1 and status = any ($2::adm.application_status[])`,
        [cycleId, LIVE],
      );
      const ranked = rows
        .map((r) => ({ ...r, score: meritScore(rules, r.inputs) }))
        .sort(meritOrder(rules));
      for (const [i, r] of ranked.entries()) {
        await tx.query('update adm.applications set merit_score = $2, merit_rank = $3 where id = $1', [r.id, r.score, i + 1]);
      }
      return { ranked: ranked.length };
    });
  }

  /**
   * Allots seats in merit order (ADM-03): each applicant takes an open seat while any remain,
   * otherwise a seat reserved for their category; anyone left is waitlisted. Re-running after
   * declines or withdrawals offers the freed seats to the waitlist.
   */
  allot(access: AccessContext, cycleId: string) {
    return this.db.tx(access, async (tx) => {
      const cycle = await getRow<Row>(tx, CYCLES, cycleId, 'Admission cycle', true);
      access.assert('adm.merit.run', await this.target(tx, cycle.programmeVersionId as string));
      if (cycle.status !== 'closed') throw conflict('Close the cycle to applications before allotting seats');
      const pending = (
        await tx.query(
          `select id, version, category_id as "categoryId", status, merit_rank as "rank" from adm.applications
            where cycle_id = $1 and status in ('eligible', 'waitlisted') order by merit_rank nulls first`,
          [cycleId],
        )
      ).rows;
      if (pending.some((p) => p.rank === null)) throw conflict('Generate the merit list first; some eligible applicants have no rank');
      const free = new Map<string, number>();
      for (const s of (await tx.query('select category_id, seats from adm.cycle_seats where cycle_id = $1', [cycleId])).rows) {
        free.set(s.category_id ?? 'open', s.seats);
      }
      for (const t of (
        await tx.query(
          `select allotted_pool, allotted_category_id, count(*)::int as n from adm.applications
            where cycle_id = $1 and status = any ($2::adm.application_status[]) group by 1, 2`,
          [cycleId, HOLDING_SEAT],
        )
      ).rows) {
        const key = t.allotted_pool === 'open' ? 'open' : t.allotted_category_id;
        free.set(key, (free.get(key) ?? 0) - t.n);
      }
      const categoryCode = new Map(
        (await tx.query('select id, code from stu.reservation_categories where group_id = $1', [cycle.groupId])).rows.map((r) => [r.id, r.code]),
      );
      let offered = 0;
      let waitlisted = 0;
      for (const p of pending) {
        let change: Record<string, unknown> | null = null;
        if ((free.get('open') ?? 0) > 0) {
          free.set('open', free.get('open')! - 1);
          change = { status: 'offered', allottedPool: 'open', allottedCategoryId: null, statusNote: `Open seat, merit rank ${p.rank}` };
        } else if (p.categoryId && (free.get(p.categoryId) ?? 0) > 0) {
          free.set(p.categoryId, free.get(p.categoryId)! - 1);
          change = {
            status: 'offered', allottedPool: 'reserved', allottedCategoryId: p.categoryId,
            statusNote: `Seat reserved for ${categoryCode.get(p.categoryId)}, merit rank ${p.rank}`,
          };
        } else if (p.status === 'eligible') {
          change = { status: 'waitlisted', statusNote: `No seat left at merit rank ${p.rank}` };
        }
        if (!change) continue;
        await updateRow(tx, APPLICATIONS_W, p.id, p.version, change, 'Application');
        if (change.status === 'offered') offered++;
        else waitlisted++;
      }
      return { offered, waitlisted };
    });
  }

  /** Turns an accepted application into a student record (or links the existing one) and an enrolment. */
  enrol(access: AccessContext, id: string, version: number, input: S.ApplicationEnrol) {
    return this.db.tx(access, async (tx) => {
      const a = await getRow<Row>(tx, APPLICATIONS, id, 'Application', true);
      const cycle = await getRow<Row>(tx, CYCLES, a.cycleId as string, 'Admission cycle');
      access.assert('adm.application.enrol', await this.target(tx, cycle.programmeVersionId as string));
      if (a.version !== version) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      if (a.status !== 'accepted') throw conflict('Only an accepted application can be enrolled');
      const batchId = input.batchId ?? (cycle.batchId as string | null);
      if (!batchId) throw unprocessable('Choose a batch', [{ path: 'batchId', message: 'this cycle has no default batch' }]);

      const enc = (await tx.query('select aadhaar_enc from adm.applications where id = $1', [id])).rows[0].aadhaar_enc as string | null;
      const aadhaar = enc ? decryptField(enc, this.config.FIELD_ENCRYPTION_KEY) : undefined;
      let studentId: string | null = null;
      if (aadhaar) {
        const found = await tx.query('select id from stu.find_by_identity($1, $2)', [cycle.groupId, aadhaarHash(aadhaar, this.config.FIELD_ENCRYPTION_KEY)]);
        studentId = found.rows[0]?.id ?? null;
      }
      const consent = {
        purpose: 'admission_and_academic_records',
        noticeVersion: a.consentNoticeVersion as string,
        givenBy: a.consentGivenBy as 'self' | 'guardian',
        ...(a.consentGuardianName ? { guardianName: a.consentGuardianName as string } : {}),
      };
      const linked = !!studentId;
      if (!studentId) {
        const s = await this.students.createStudentIn(tx, access, {
          institutionId: cycle.institutionId as string,
          firstName: a.firstName as string,
          middleName: a.middleName as string | null,
          lastName: a.lastName as string | null,
          dateOfBirth: a.dateOfBirth as string,
          gender: a.gender as 'female',
          categoryId: a.categoryId as string | null,
          email: a.email as string | null,
          mobile: a.mobile as string | null,
          aadhaar,
          consent,
        });
        studentId = s.id;
      }
      const e = await this.students.createEnrolmentIn(tx, access, {
        studentId,
        programmeVersionId: cycle.programmeVersionId as string,
        batchId,
        divisionId: input.divisionId ?? null,
        admittedOn: input.admittedOn,
        prn: input.prn ?? null,
        categoryId: a.categoryId as string | null,
        ...(linked && aadhaar ? { aadhaar } : {}),
      });
      if (linked) {
        // The person's record came from elsewhere in the group: record this admission's consent on it too.
        await tx.query(
          `insert into stu.consents (group_id, student_id, purpose, notice_version, given_by, guardian_name, created_by, updated_by)
           select $1, $2, $3, $4, $5::stu.consent_giver, $6, $7, $7
            where not exists (select 1 from stu.consents where student_id = $2 and purpose = $3 and withdrawn_at is null)`,
          [cycle.groupId, studentId, consent.purpose, consent.noticeVersion, consent.givenBy, consent.guardianName ?? null, access.user.id],
        );
      }
      await updateRow(tx, APPLICATIONS_W, id, a.version as number, { status: 'enrolled', studentId, enrolmentId: e.id, statusNote: `Enrolment ${e.enrolmentNo}` }, 'Application');
      return { ...masked(await getRow<Row>(tx, APPLICATIONS, id, 'Application')), enrolmentNo: e.enrolmentNo, linkedExistingStudent: linked };
    });
  }

  // ------------------------------------------------------------ public form (ADM-04)

  async publicCycles() {
    const { rows } = await this.db.authTx((tx) => tx.query('select * from adm.public_cycles()'));
    return {
      data: rows.map((r) => ({
        id: r.id, code: r.code, name: r.name, institutionName: r.institution_name, programme: r.programme,
        opensOn: r.opens_on, closesOn: r.closes_on, noticeVersion: r.notice_version,
        inputs: (r.rules as AdmissionRules).inputs, categories: r.categories,
        documents: ((r.rules as AdmissionRules).documents ?? []).map((d) => ({ code: d.code, label: d.label, required: d.required ?? true, categories: d.categories ?? [] })),
      })),
    };
  }

  async submitPublic(cycleId: string, input: S.PublicApplication, meta: { requestId?: string; ip?: string | null }) {
    const cycle = (await this.publicCycles()).data.find((c) => c.id === cycleId);
    if (!cycle) throw notFound('Admission cycle');
    const errors = checkInputs({ inputs: cycle.inputs } as AdmissionRules, input.inputs);
    if (errors.length) throw unprocessable('Some scores are invalid', errors);
    const token = newToken();
    const key = this.config.FIELD_ENCRYPTION_KEY;
    const payload = {
      first_name: input.firstName, middle_name: input.middleName ?? null, last_name: input.lastName ?? null,
      date_of_birth: input.dateOfBirth, gender: input.gender, category_id: input.categoryId ?? null,
      email: input.email ?? null, mobile: input.mobile ?? null, inputs: input.inputs,
      consent_given_by: input.consentGivenBy, consent_guardian_name: input.consentGuardianName ?? null,
      tracking_token_hash: sha256(token),
      ...(input.aadhaar
        ? { aadhaar_enc: encryptField(input.aadhaar, key), aadhaar_hash: aadhaarHash(input.aadhaar, key), aadhaar_last4: input.aadhaar.slice(-4) }
        : {}),
    };
    const { rows } = await this.db.authTx(
      (tx) => tx.query('select id, application_no from adm.submit_public_application($1, $2)', [cycleId, JSON.stringify(payload)]),
      undefined,
      meta,
    );
    const applicationNo = rows[0].application_no as string;
    if (input.email) await this.mailer.send({ to: input.email, template: 'application_received', data: { applicationNo, token } });
    return { applicationNo, trackingToken: token };
  }

  async publicStatus(no: string, token: string) {
    const { rows } = await this.db.authTx((tx) => tx.query('select * from adm.public_status($1, $2)', [no, sha256(token)]));
    if (!rows[0]) throw notFound('Application');
    const r = rows[0];
    return { applicationNo: r.application_no, cycle: r.cycle, institutionName: r.institution_name, status: r.status, meritRank: r.merit_rank, updatedAt: r.updated_at };
  }

  // ------------------------------------------------------------ helpers

  private async target(tx: Tx, programmeVersionId: string): Promise<Target> {
    const { rows } = await tx.query(
      `select v.group_id as "groupId", v.institution_id as "institutionId", p.department_id as "departmentId"
         from acad.programme_versions v join acad.programmes p on p.id = v.programme_id where v.id = $1`,
      [programmeVersionId],
    );
    if (!rows[0]) throw notFound('Programme version');
    return targetOf(rows[0]);
  }

  private async checkCategory(tx: Tx, groupId: string, categoryId: string | null | undefined, path = 'categoryId') {
    if (!categoryId) return;
    const { rows } = await tx.query('select status from stu.reservation_categories where id = $1 and group_id = $2', [categoryId, groupId]);
    if (!rows[0] || rows[0].status !== 'active') throw unprocessable('Unknown category', [{ path, message: 'not an active category of this group' }]);
  }

  /** Validated applicant fields, with the Aadhaar number encrypted. */
  private async applicantValues(tx: Tx, cycle: Row, input: S.ApplicationCreate) {
    const errors = checkInputs(cycle.rules as AdmissionRules, input.inputs);
    if (errors.length) throw unprocessable('Some scores are invalid', errors);
    await this.checkCategory(tx, cycle.groupId as string, input.categoryId);
    const { aadhaar, cycleId: _, ...rest } = input;
    const key = this.config.FIELD_ENCRYPTION_KEY;
    return {
      ...rest,
      consentGuardianName: input.consentGuardianName ?? null,
      ...(aadhaar ? { aadhaarEnc: encryptField(aadhaar, key), aadhaarHash: aadhaarHash(aadhaar, key), aadhaarLast4: aadhaar.slice(-4) } : {}),
    };
  }
}

function checkRules(input: unknown): AdmissionRules {
  const r = admissionRulesV1.safeParse(input);
  if (!r.success) {
    throw new Problem(
      422,
      'validation',
      'Validation failed',
      'The admission rules are invalid',
      r.error.issues.map((i) => ({ path: ['rules', ...i.path].join('.'), message: i.message })),
    );
  }
  return r.data;
}

