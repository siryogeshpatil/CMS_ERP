import { Inject, Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { decryptField, encryptField } from '../auth/crypto';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { filter, getRow, insertRow, listRows, selectList, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { toPage } from '../common/pagination';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { targetOf, writable } from '../acad/acad.service';
import { aadhaarHash, maskAadhaar } from './identity';
import type * as S from './students.schemas';

export const BATCHES: TableDef = {
  table: 'acad.batches',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id', code: 'code',
    name: 'name', admissionYear: 'admission_year', status: 'status',
  },
};
export const DIVISIONS: TableDef = {
  table: 'acad.divisions',
  fields: { groupId: 'group_id', institutionId: 'institution_id', batchId: 'batch_id', code: 'code', capacity: 'capacity', status: 'status' },
};
export const CATEGORIES: TableDef = {
  table: 'stu.reservation_categories',
  fields: { groupId: 'group_id', code: 'code', name: 'name', status: 'status' },
};
/** Never selects the Aadhaar ciphertext or hash. */
export const STUDENTS: TableDef = {
  table: 'stu.students',
  fields: {
    groupId: 'group_id', originInstitutionId: 'origin_institution_id', studentNo: 'student_no', firstName: 'first_name',
    middleName: 'middle_name', lastName: 'last_name', dateOfBirth: 'date_of_birth', gender: 'gender', categoryId: 'category_id',
    email: 'email', mobile: 'mobile', aadhaarLast4: 'aadhaar_last4', abcId: 'abc_id', status: 'status',
  },
};
const STUDENTS_W: TableDef = {
  ...STUDENTS,
  fields: { ...STUDENTS.fields, aadhaarEnc: 'aadhaar_enc', aadhaarHash: 'aadhaar_hash' },
};
export const GUARDIANS: TableDef = {
  table: 'stu.guardians',
  fields: {
    groupId: 'group_id', studentId: 'student_id', relation: 'relation', name: 'name', mobile: 'mobile', email: 'email',
    occupation: 'occupation', isPrimary: 'is_primary',
  },
};
export const EDUCATION: TableDef = {
  table: 'stu.education_history',
  fields: {
    groupId: 'group_id', studentId: 'student_id', level: 'level', qualification: 'qualification',
    boardOrUniversity: 'board_or_university', institutionName: 'institution_name', yearOfPassing: 'year_of_passing',
    marksObtained: 'marks_obtained::float8', marksMax: 'marks_max::float8', grade: 'grade', percentage: 'percentage::float8',
  },
};
export const CONSENTS: TableDef = {
  table: 'stu.consents',
  fields: {
    groupId: 'group_id', studentId: 'student_id', purpose: 'purpose', noticeVersion: 'notice_version', givenBy: 'given_by',
    guardianName: 'guardian_name', givenAt: 'given_at', withdrawnAt: 'withdrawn_at',
  },
};
export const ENROLMENTS: TableDef = {
  table: 'stu.enrolments',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', studentId: 'student_id', programmeVersionId: 'programme_version_id',
    regulationVersionId: 'regulation_version_id', batchId: 'batch_id', divisionId: 'division_id', enrolmentNo: 'enrolment_no',
    prn: 'prn', admittedOn: 'admitted_on', currentPeriodSeq: 'current_period_seq', categoryId: 'category_id', status: 'status',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };

const withMask = <T extends Row>(s: T) => ({ ...s, aadhaarMasked: maskAadhaar(s.aadhaarLast4 as string | null) });

@Injectable()
export class StudentsService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ reservation categories (group master)

  listCategories(access: AccessContext, q: { groupId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, CATEGORIES, f, q);
    });
  }

  createCategory(access: AccessContext, input: S.CategoryCreate) {
    access.assert('stu.category.manage', { groupId: input.groupId });
    return this.db.tx(access, (tx) => insertRow<Row>(tx, CATEGORIES, input, access.user.id));
  }

  updateCategory(access: AccessContext, id: string, version: number, input: S.CategoryUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, CATEGORIES, id, 'Category');
        access.assert('stu.category.manage', { groupId: row.groupId as string });
        return updateRow<Row>(tx, CATEGORIES, id, version, input, 'Category');
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ batches and divisions

  listBatches(access: AccessContext, q: { institutionId?: string; programmeVersionId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `programme_version_id = ${p}`, q.programmeVersionId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, BATCHES, f, q);
    });
  }

  getBatch(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const batch = await getRow<Row>(tx, BATCHES, id, 'Batch');
      access.assert('acad.programme.view', await this.programmeTarget(tx, batch.programmeVersionId as string));
      const divisions = (
        await tx.query(
          `select ${selectList(DIVISIONS)},
                  (select count(*)::int from stu.enrolments e where e.division_id = d.id and e.status in ('admitted','active','detained')) as "enrolled"
             from acad.divisions d where batch_id = $1 order by code`,
          [id],
        )
      ).rows;
      const { rows } = await tx.query(
        `select count(*)::int as n from stu.enrolments where batch_id = $1 and status in ('admitted','active','detained')`,
        [id],
      );
      return { ...batch, divisions, enrolled: rows[0].n as number };
    });
  }

  createBatch(access: AccessContext, input: S.BatchCreate) {
    return this.db.tx(access, async (tx) => {
      const t = await this.programmeTarget(tx, input.programmeVersionId);
      access.assert('acad.batch.manage', t);
      return insertRow<Row>(tx, BATCHES, { ...input, groupId: t.groupId, institutionId: t.institutionId }, access.user.id);
    });
  }

  updateBatch(access: AccessContext, id: string, version: number, input: S.BatchUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const batch = await getRow<Row>(tx, BATCHES, id, 'Batch');
        access.assert('acad.batch.manage', await this.programmeTarget(tx, batch.programmeVersionId as string));
        return updateRow<Row>(tx, BATCHES, id, version, input, 'Batch');
      },
      { reason },
    );
  }

  createDivision(access: AccessContext, batchId: string, input: S.DivisionCreate) {
    return this.db.tx(access, async (tx) => {
      const batch = await getRow<Row>(tx, BATCHES, batchId, 'Batch');
      access.assert('acad.batch.manage', await this.programmeTarget(tx, batch.programmeVersionId as string));
      if (batch.status !== 'active') throw conflict('This batch is inactive');
      return insertRow<Row>(
        tx,
        DIVISIONS,
        { ...input, batchId, groupId: batch.groupId, institutionId: batch.institutionId },
        access.user.id,
      );
    });
  }

  updateDivision(access: AccessContext, id: string, version: number, input: S.DivisionUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const div = await getRow<Row>(tx, DIVISIONS, id, 'Division');
        const batch = await getRow<Row>(tx, BATCHES, div.batchId as string, 'Batch');
        access.assert('acad.batch.manage', await this.programmeTarget(tx, batch.programmeVersionId as string));
        if (input.capacity != null) {
          const { rows } = await tx.query(
            `select count(*)::int as n from stu.enrolments where division_id = $1 and status in ('admitted','active','detained')`,
            [id],
          );
          if (rows[0].n > input.capacity) throw conflict(`${rows[0].n} students are already in this division`);
        }
        return updateRow<Row>(tx, DIVISIONS, id, version, input, 'Division');
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ students

  /**
   * Students the caller may see with stu.student.view: those created by, or enrolled in, a unit
   * inside the caller's scope. Department-scoped users see students enrolled on their department's programmes.
   */
  listStudents(access: AccessContext, q: { q?: string; institutionId?: string; batchId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const scope = access.scopeOf('stu.student.view');
      const params: unknown[] = [];
      const where: string[] = [];
      if (!scope.all) {
        params.push(scope.groupIds, scope.institutionIds, scope.departmentIds);
        where.push(`(s.group_id = any ($1::uuid[]) or s.origin_institution_id = any ($2::uuid[]) or exists (
          select 1 from stu.enrolments e
            join acad.programme_versions v on v.id = e.programme_version_id
            join acad.programmes p on p.id = v.programme_id
           where e.student_id = s.id
             and (e.institution_id = any ($2::uuid[]) or p.department_id = any ($3::uuid[]))))`);
      }
      const add = (clause: (p: string) => string, v: unknown) => {
        if (v === undefined) return;
        params.push(v);
        where.push(clause(`$${params.length}`));
      };
      add(
        (p) => `((s.first_name || ' ' || coalesce(s.middle_name || ' ', '') || coalesce(s.last_name, '')) ilike '%' || ${p}::text || '%'
                 or s.student_no ilike ${p}::text || '%')`,
        q.q,
      );
      add(
        (p) => `(s.origin_institution_id = ${p} or exists (select 1 from stu.enrolments e where e.student_id = s.id and e.institution_id = ${p}))`,
        q.institutionId,
      );
      add((p) => `exists (select 1 from stu.enrolments e where e.student_id = s.id and e.batch_id = ${p})`, q.batchId);
      add((p) => `s.status = ${p}::org.record_status`, q.status);
      add((p) => `s.id > ${p}::uuid`, q.cursor);
      params.push(q.limit + 1);
      const { rows } = await tx.query(
        `select ${selectList(STUDENTS).replace(/(^|, )(\w)/g, '$1s.$2')},
                (select string_agg(e.enrolment_no, ', ' order by e.admitted_on) from stu.enrolments e
                  where e.student_id = s.id and e.status in ('admitted','active','detained')) as "enrolmentNos"
           from stu.students s
          ${where.length ? `where ${where.map((w) => `(${w})`).join(' and ')}` : ''}
          order by s.id limit $${params.length}`,
        params,
      );
      return toPage((rows as Row[]).map(withMask), q.limit);
    });
  }

  getStudent(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const student = await getRow<Row>(tx, STUDENTS, id, 'Student');
      await this.assertStudent(tx, access, 'stu.student.view', student);
      const q = async (def: TableDef, order: string) =>
        (await tx.query(`select ${selectList(def)} from ${def.table} where student_id = $1 order by ${order}`, [id])).rows;
      const enrolments = (
        await tx.query(
          `select ${selectList(ENROLMENTS).replace(/(^|, )(\w)/g, '$1e.$2')},
                  i.name as "institutionName", p.code as "programmeCode", p.name as "programmeName",
                  v.version_label as "versionLabel", b.code as "batchCode", d.code as "divisionCode",
                  r.version_no as "regulationVersionNo", rg.name as "regulationName"
             from stu.enrolments e
             join org.institutions i on i.id = e.institution_id
             join acad.programme_versions v on v.id = e.programme_version_id
             join acad.programmes p on p.id = v.programme_id
             join acad.batches b on b.id = e.batch_id
             left join acad.divisions d on d.id = e.division_id
             join acad.regulation_versions r on r.id = e.regulation_version_id
             join acad.regulations rg on rg.id = r.regulation_id
            where e.student_id = $1 order by e.admitted_on, e.id`,
          [id],
        )
      ).rows;
      const history = (
        await tx.query(
          `select h.enrolment_id as "enrolmentId", h.from_status as "fromStatus", h.to_status as "toStatus", h.reason,
                  h.changed_at as "changedAt", u.display_name as "changedBy"
             from stu.enrolment_status_history h left join iam.users u on u.id = h.changed_by
            where h.enrolment_id = any ($1::uuid[]) order by h.changed_at`,
          [enrolments.map((e) => e.id)],
        )
      ).rows;
      return {
        ...withMask(student),
        guardians: await q(GUARDIANS, 'is_primary desc, created_at'),
        education: await q(EDUCATION, 'year_of_passing'),
        consents: await q(CONSENTS, 'given_at'),
        enrolments: enrolments.map((e) => ({ ...e, history: history.filter((h) => h.enrolmentId === e.id) })),
      };
    });
  }

  createStudent(access: AccessContext, input: S.StudentCreate) {
    return this.db.tx(access, (tx) => this.createStudentIn(tx, access, input));
  }

  /** Creates a student and their first consent inside the caller's transaction (also used by admissions). */
  async createStudentIn(tx: Tx, access: AccessContext, input: S.StudentCreate) {
    {
      const inst = await tx.query('select group_id, status from org.institutions where id = $1', [input.institutionId]);
      if (!inst.rows[0]) throw notFound('Institution');
      const groupId = inst.rows[0].group_id as string;
      access.assert('stu.student.manage', { groupId, institutionId: input.institutionId });
      if (inst.rows[0].status !== 'active') throw conflict('This institution is inactive');
      await this.checkCategory(tx, groupId, input.categoryId);
      const { consent, aadhaar, institutionId, ...personal } = input;
      const identity = aadhaar ? await this.identity(tx, groupId, aadhaar) : {};
      const studentNo = (await tx.query('select stu.next_number($1, null, $2) as n', [groupId, 'student'])).rows[0].n;
      const student = await insertRow<Row>(
        tx,
        writable(STUDENTS_W),
        { ...personal, ...identity, groupId, originInstitutionId: institutionId, studentNo },
        access.user.id,
      );
      await insertRow(tx, CONSENTS, { ...consent, groupId, studentId: student.id }, access.user.id);
      return withMask(await getRow<Row>(tx, STUDENTS, student.id, 'Student'));
    }
  }

  updateStudent(access: AccessContext, id: string, version: number, input: S.StudentUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const student = await getRow<Row>(tx, STUDENTS, id, 'Student');
        await this.assertStudent(tx, access, 'stu.student.manage', student);
        await this.checkCategory(tx, student.groupId as string, input.categoryId);
        const { aadhaar, ...rest } = input;
        const identity = aadhaar ? await this.identity(tx, student.groupId as string, aadhaar, id) : {};
        await updateRow<Row>(tx, STUDENTS_W, id, version, { ...rest, ...identity }, 'Student');
        return withMask(await getRow<Row>(tx, STUDENTS, id, 'Student'));
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ guardians, education, consent

  addChild(access: AccessContext, studentId: string, kind: 'guardian' | 'education' | 'consent', input: Record<string, unknown>) {
    const def = kind === 'guardian' ? GUARDIANS : kind === 'education' ? EDUCATION : CONSENTS;
    return this.db.tx(access, async (tx) => {
      const student = await getRow<Row>(tx, STUDENTS, studentId, 'Student');
      await this.assertStudent(tx, access, 'stu.student.manage', student);
      if (kind === 'guardian' && input.isPrimary) {
        await tx.query('update stu.guardians set is_primary = false where student_id = $1 and is_primary', [studentId]);
      }
      const row = await insertRow<Row>(tx, writable(def), { ...input, groupId: student.groupId, studentId }, access.user.id);
      return getRow<Row>(tx, def, row.id, 'Record');
    });
  }

  updateChild(access: AccessContext, kind: 'guardian' | 'education', id: string, version: number, input: Record<string, unknown>, reason?: string) {
    const def = kind === 'guardian' ? GUARDIANS : EDUCATION;
    const what = kind === 'guardian' ? 'Guardian' : 'Education record';
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, def, id, what);
        const student = await getRow<Row>(tx, STUDENTS, row.studentId as string, 'Student');
        await this.assertStudent(tx, access, 'stu.student.manage', student);
        if (kind === 'guardian' && input.isPrimary) {
          await tx.query('update stu.guardians set is_primary = false where student_id = $1 and is_primary and id <> $2', [student.id, id]);
        }
        await updateRow(tx, writable(def), id, version, input, what);
        return getRow<Row>(tx, def, id, what);
      },
      { reason },
    );
  }

  deleteChild(access: AccessContext, kind: 'guardian' | 'education', id: string, version: number, reason?: string) {
    const def = kind === 'guardian' ? GUARDIANS : EDUCATION;
    const what = kind === 'guardian' ? 'Guardian' : 'Education record';
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, def, id, what);
        const student = await getRow<Row>(tx, STUDENTS, row.studentId as string, 'Student');
        await this.assertStudent(tx, access, 'stu.student.manage', student);
        const { rowCount } = await tx.query(`delete from ${def.table} where id = $1 and version = $2`, [id, version]);
        if (!rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      },
      { reason },
    );
  }

  withdrawConsent(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, CONSENTS, id, 'Consent');
        const student = await getRow<Row>(tx, STUDENTS, row.studentId as string, 'Student');
        await this.assertStudent(tx, access, 'stu.student.manage', student);
        const { rows } = await tx.query(
          `update stu.consents set withdrawn_at = now() where id = $1 and version = $2 returning id`,
          [id, version],
        );
        if (!rows[0]) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
        return getRow<Row>(tx, CONSENTS, id, 'Consent');
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ enrolments

  listEnrolments(
    access: AccessContext,
    q: { studentId?: string; institutionId?: string; batchId?: string; divisionId?: string; status?: string } & ListQuery,
  ) {
    return this.db.tx(access, async (tx) => {
      const scope = access.scopeOf('stu.student.view');
      const f = filter();
      if (!scope.all) {
        f.params.push(scope.groupIds, scope.institutionIds, scope.departmentIds);
        f.where.push(`(group_id = any ($1::uuid[]) or institution_id = any ($2::uuid[]) or exists (
          select 1 from acad.programme_versions v join acad.programmes p on p.id = v.programme_id
           where v.id = programme_version_id and p.department_id = any ($3::uuid[])))`);
      }
      f.add((p) => `student_id = ${p}`, q.studentId);
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `batch_id = ${p}`, q.batchId);
      f.add((p) => `division_id = ${p}`, q.divisionId);
      f.add((p) => `status = ${p}::stu.enrolment_status`, q.status);
      return listRows<Row>(tx, ENROLMENTS, f, q);
    });
  }

  createEnrolment(access: AccessContext, input: S.EnrolmentCreate) {
    return this.db.tx(access, (tx) => this.createEnrolmentIn(tx, access, input));
  }

  /** Enrols inside the caller's transaction (also used by admissions). */
  async createEnrolmentIn(tx: Tx, access: AccessContext, input: S.EnrolmentCreate) {
    {
      const t = await this.programmeTarget(tx, input.programmeVersionId);
      access.assert('stu.enrolment.manage', t);
      const student = await this.studentForEnrolment(tx, t.groupId as string, input.studentId, input.aadhaar);
      const batch = await getRow<Row>(tx, BATCHES, input.batchId, 'Batch');
      if (batch.programmeVersionId !== input.programmeVersionId) {
        throw unprocessable('The batch belongs to another programme version', [{ path: 'batchId', message: 'not a batch of this programme version' }]);
      }
      if (batch.status !== 'active') throw conflict('This batch is inactive');
      if (input.divisionId) {
        const div = await getRow<Row>(tx, DIVISIONS, input.divisionId, 'Division');
        if (div.batchId !== batch.id) throw unprocessable('The division belongs to another batch', [{ path: 'divisionId', message: 'not a division of this batch' }]);
        if (div.status !== 'active') throw conflict('This division is inactive');
      }
      const categoryId = input.categoryId !== undefined ? input.categoryId : (student.category_id as string | null);
      await this.checkCategory(tx, t.groupId as string, categoryId);
      const enrolmentNo =
        input.enrolmentNo ?? (await tx.query('select stu.next_number($1, $2, $3) as n', [t.groupId, t.institutionId, 'enrolment'])).rows[0].n;
      const { aadhaar: _, ...rest } = input;
      return insertRow<Row>(
        tx,
        ENROLMENTS,
        // regulationVersionId is filled in by the database from the programme version (PRG-05).
        { ...rest, categoryId, enrolmentNo, studentId: student.id, groupId: t.groupId, institutionId: t.institutionId, regulationVersionId: null },
        access.user.id,
      );
    }
  }

  updateEnrolment(access: AccessContext, id: string, version: number, input: S.EnrolmentUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const e = await getRow<Row>(tx, ENROLMENTS, id, 'Enrolment');
        access.assert('stu.enrolment.manage', await this.programmeTarget(tx, e.programmeVersionId as string));
        if (input.divisionId) {
          const div = await getRow<Row>(tx, DIVISIONS, input.divisionId, 'Division');
          if (div.batchId !== e.batchId) throw unprocessable('The division belongs to another batch', [{ path: 'divisionId', message: 'not a division of this batch' }]);
        }
        return updateRow<Row>(tx, ENROLMENTS, id, version, input, 'Enrolment');
      },
      { reason },
    );
  }

  changeStatus(access: AccessContext, id: string, version: number, status: string, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const e = await getRow<Row>(tx, ENROLMENTS, id, 'Enrolment');
        access.assert('stu.enrolment.status', await this.programmeTarget(tx, e.programmeVersionId as string));
        return updateRow<Row>(tx, ENROLMENTS, id, version, { status }, 'Enrolment');
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ helpers

  /** Group, institution and department of a programme version, for scope checks. */
  // ------------------------------------------------------------ Excel import (ST-v1)

  /** What a students import into one batch can refer to; throws unless the user may create students and enrol them there. */
  async importContext(tx: Tx, access: AccessContext, batchId: string) {
    const batch = await getRow<Row>(tx, BATCHES, batchId, 'Batch');
    const t = await this.programmeTarget(tx, batch.programmeVersionId as string);
    access.assert('stu.student.manage', { groupId: t.groupId, institutionId: t.institutionId });
    access.assert('stu.enrolment.manage', t);
    if (batch.status !== 'active') throw conflict('This batch is inactive');
    const { rows: pv } = await tx.query(
      `select p.code || ' ' || v.version_label as label from acad.programme_versions v join acad.programmes p on p.id = v.programme_id where v.id = $1`,
      [batch.programmeVersionId],
    );
    const divisions = (await tx.query(`select id, code from acad.divisions where batch_id = $1 and status = 'active' order by code`, [batchId])).rows as {
      id: string;
      code: string;
    }[];
    const categories = (
      await tx.query(`select id, code, name from stu.reservation_categories where group_id = $1 and status = 'active' order by code`, [t.groupId])
    ).rows as { id: string; code: string; name: string }[];
    const today = (await tx.query('select app.today($1)::text as d', [t.institutionId])).rows[0].d as string;
    return { batch, target: t, programme: pv[0]?.label as string, divisions, categories, today };
  }

  /** The student number of a record in the group with this Aadhaar number, if there is one. */
  async aadhaarTaken(tx: Tx, groupId: string, aadhaar: string): Promise<string | null> {
    const { rows } = await tx.query('select student_no from stu.find_by_identity($1, $2)', [groupId, aadhaarHash(aadhaar, this.config.FIELD_ENCRYPTION_KEY)]);
    return (rows[0]?.student_no as string) ?? null;
  }

  /** Keeps an Aadhaar number encrypted while a checked import waits to be confirmed. */
  sealAadhaar(aadhaar: string) {
    return encryptField(aadhaar, this.config.FIELD_ENCRYPTION_KEY);
  }

  /** Creates each student with consent, guardian and previous education, and enrols them in the batch, all in one transaction. */
  importStudents(access: AccessContext, batchId: string, rows: S.ImportedStudent[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, batchId);
      const ids: string[] = [];
      for (const r of rows) {
        const { aadhaarSealed, ...student } = r.student;
        const aadhaar = aadhaarSealed ? decryptField(aadhaarSealed, this.config.FIELD_ENCRYPTION_KEY) : undefined;
        const created = await this.createStudentIn(tx, access, { ...student, aadhaar, institutionId: ctx.target.institutionId as string });
        const base = { groupId: ctx.target.groupId, studentId: created.id };
        if (r.guardian) await insertRow(tx, writable(GUARDIANS), { ...r.guardian, ...base, isPrimary: true }, access.user.id);
        if (r.education) await insertRow(tx, writable(EDUCATION), { ...r.education, ...base }, access.user.id);
        await this.createEnrolmentIn(tx, access, { ...r.enrolment, studentId: created.id, programmeVersionId: ctx.batch.programmeVersionId as string, batchId });
        ids.push(created.id);
      }
      await after(tx, ids);
      return ids;
    });
  }

  private async programmeTarget(tx: Tx, programmeVersionId: string): Promise<Target> {
    const { rows } = await tx.query(
      `select v.group_id as "groupId", v.institution_id as "institutionId", p.department_id as "departmentId"
         from acad.programme_versions v join acad.programmes p on p.id = v.programme_id where v.id = $1`,
      [programmeVersionId],
    );
    if (!rows[0]) throw notFound('Programme version');
    return targetOf(rows[0]);
  }

  /** A student is in scope through the institution that created the record or any visible enrolment. */
  private async assertStudent(tx: Tx, access: AccessContext, permission: string, student: Row) {
    const { rows } = await tx.query(
      `select e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId"
         from stu.enrolments e
         join acad.programme_versions v on v.id = e.programme_version_id
         join acad.programmes p on p.id = v.programme_id
        where e.student_id = $1`,
      [student.id],
    );
    const targets: Target[] = [{ groupId: student.groupId as string, institutionId: student.originInstitutionId as string }, ...rows];
    const t = targets.find((x) => access.has(permission, x)) ?? targets[0];
    access.assert(permission, t);
  }

  private async checkCategory(tx: Tx, groupId: string, categoryId: string | null | undefined) {
    if (!categoryId) return;
    const { rows } = await tx.query('select status from stu.reservation_categories where id = $1 and group_id = $2', [categoryId, groupId]);
    if (!rows[0]) throw unprocessable('Unknown category', [{ path: 'categoryId', message: 'not a category of this group' }]);
    if (rows[0].status !== 'active') throw unprocessable('Inactive category', [{ path: 'categoryId', message: 'this category is inactive' }]);
  }

  /** Encrypts the Aadhaar number and refuses a second record for the same person in the group. */
  /** Public so admissions can link an existing person. */
  async identity(tx: Tx, groupId: string, aadhaar: string, selfId?: string) {
    const hash = aadhaarHash(aadhaar, this.config.FIELD_ENCRYPTION_KEY);
    const { rows } = await tx.query('select id, student_no from stu.find_by_identity($1, $2)', [groupId, hash]);
    if (rows[0] && rows[0].id !== selfId) {
      throw new Problem(
        409,
        'student-exists',
        'This person already has a student record',
        `Student ${rows[0].student_no} in your group has this Aadhaar number. Enrol that record instead of creating a new one.`,
        undefined,
        { existingStudentId: rows[0].id, studentNo: rows[0].student_no },
      );
    }
    return { aadhaarEnc: encryptField(aadhaar, this.config.FIELD_ENCRYPTION_KEY), aadhaarHash: hash, aadhaarLast4: aadhaar.slice(-4) };
  }

  /**
   * The student to enrol. A record created by another institution of the group is not visible
   * yet; it can be enrolled only by presenting the person's Aadhaar number.
   */
  private async studentForEnrolment(tx: Tx, groupId: string, studentId: string, aadhaar?: string) {
    const visible = await tx.query('select id, group_id, category_id, status from stu.students where id = $1', [studentId]);
    if (visible.rows[0]) {
      if (visible.rows[0].group_id !== groupId) throw notFound('Student');
      if (visible.rows[0].status !== 'active') throw conflict('This student record is inactive');
      return visible.rows[0] as Record<string, unknown>;
    }
    if (!aadhaar) throw notFound('Student');
    const { rows } = await tx.query('select id from stu.find_by_identity($1, $2)', [groupId, aadhaarHash(aadhaar, this.config.FIELD_ENCRYPTION_KEY)]);
    if (rows[0]?.id !== studentId) throw notFound('Student');
    return { id: studentId, category_id: null } as Record<string, unknown>;
  }
}
