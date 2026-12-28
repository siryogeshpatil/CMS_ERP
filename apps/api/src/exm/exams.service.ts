import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { Mailer } from '../auth/mailer';
import { targetOf } from '../acad/acad.service';
import { rulesV1, type RulesV1 } from '../acad/rules';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/problem';
import { type ComponentScore, periodOutcome, periodSubjects, type SchemeHeads, schemeProblems, type SubjectInput, type SubjectResult } from './compute';
import type * as S from './exams.schemas';

const EXAM_TYPES: TableDef = {
  table: 'exm.exam_types',
  fields: { groupId: 'group_id', code: 'code', name: 'name', head: 'head', mode: 'mode', status: 'status', revaluable: 'revaluable', reattemptable: 'reattemptable' },
};
const SCHEMES: TableDef = {
  table: 'exm.schemes',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id', subjectId: 'subject_id',
    academicYearId: 'academic_year_id', heads: 'heads', status: 'status', approvedBy: 'approved_by', approvedAt: 'approved_at',
  },
  jsonFields: ['heads'],
};
const COMPONENTS: TableDef = {
  table: 'exm.scheme_components',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', schemeId: 'scheme_id', examTypeId: 'exam_type_id', seq: 'seq', name: 'name',
    maxMarks: 'max_marks::float8', weight: 'weight::float8', scheduledOn: 'scheduled_on', evaluatorUserId: 'evaluator_user_id',
  },
};
const COMPONENTS_W: TableDef = { ...COMPONENTS, fields: { ...COMPONENTS.fields, maxMarks: 'max_marks', weight: 'weight' } };
const SHEETS: TableDef = {
  table: 'exm.mark_sheets',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', componentId: 'component_id', batchId: 'batch_id', status: 'status',
    submittedBy: 'submitted_by', submittedAt: 'submitted_at', reviewedBy: 'reviewed_by', reviewedAt: 'reviewed_at',
    approvedBy: 'approved_by', approvedAt: 'approved_at',
  },
};
const RUNS: TableDef = {
  table: 'exm.result_runs',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', batchId: 'batch_id', periodSeq: 'period_seq', academicYearId: 'academic_year_id',
    revision: 'revision', status: 'status', computedAt: 'computed_at', publishedBy: 'published_by', publishedAt: 'published_at', note: 'note',
    source: 'source',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };
/** Detained students are barred from the period's exams, as they are from the class list. */
const ON_ROLL = ['admitted', 'active'];

/** One subject of one student's period, as declared by an earlier system (AR-v1). */
export interface ImportedSubject {
  subjectId: string | null;
  code: string;
  name: string;
  credits: number;
  obtained: number | null;
  max: number | null;
  grade: string;
  points: number;
  passed: boolean;
}
/** One row of a historical results file: a subject, with the period result it belongs to. */
export interface ImportedResult {
  periodSeq: number;
  academicYearId: string;
  enrolmentId: string;
  status: 'pass' | 'atkt' | 'fail' | 'withheld';
  sgpa: number | null;
  cgpa: number | null;
  subject: ImportedSubject;
}
/** What an import may do to a period's results. */
export type ImportAction =
  | { kind: 'new'; revision: number }
  | { kind: 'replace'; runId: string; academicYearId: string; enrolmentIds: string[] }
  | { kind: 'revise'; revision: number; enrolmentIds: string[] }
  | { kind: 'blocked'; message: string };

@Injectable()
export class ExamsService {
  constructor(
    private readonly db: DbService,
    private readonly mailer: Mailer,
  ) {}

  // ------------------------------------------------------------ exam types (EXM-01)

  listExamTypes(access: AccessContext, q: { groupId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, EXAM_TYPES, f, q);
    });
  }

  createExamType(access: AccessContext, input: S.ExamTypeCreate) {
    access.assert('exm.config.manage', { groupId: input.groupId });
    return this.db.tx(access, (tx) => insertRow<Row>(tx, EXAM_TYPES, input, access.user.id));
  }

  updateExamType(access: AccessContext, id: string, version: number, input: { name?: string; status?: string; revaluable?: boolean; reattemptable?: boolean }) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, EXAM_TYPES, id, 'Exam type');
      access.assert('exm.config.manage', { groupId: row.groupId as string });
      return updateRow<Row>(tx, EXAM_TYPES, id, version, input, 'Exam type');
    });
  }

  // ------------------------------------------------------------ approval chain (EVL-02)

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!access.hasInInstitution('exm.config.manage', groupId, institutionId) && !access.hasInInstitution('exm.scheme.view', groupId, institutionId)) {
        throw forbidden('Missing permission exm.scheme.view for this scope');
      }
      const { rows } = await tx.query(
        'select review_required as "reviewRequired", question_approval_required as "questionApprovalRequired" from exm.settings where institution_id = $1',
        [institutionId],
      );
      return { institutionId, reviewRequired: rows[0]?.reviewRequired ?? true, questionApprovalRequired: rows[0]?.questionApprovalRequired ?? true };
    });
  }

  putSettings(access: AccessContext, institutionId: string, input: { reviewRequired: boolean; questionApprovalRequired?: boolean }) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('exm.config.manage', { groupId, institutionId });
      const { rows } = await tx.query(
        `insert into exm.settings (group_id, institution_id, review_required, question_approval_required, created_by, updated_by)
         values ($1, $2, $3, coalesce($5, true), $4, $4)
         on conflict (institution_id) do update set review_required = excluded.review_required,
           question_approval_required = coalesce($5, exm.settings.question_approval_required)
         returning review_required as "reviewRequired", question_approval_required as "questionApprovalRequired"`,
        [groupId, institutionId, input.reviewRequired, access.user.id, input.questionApprovalRequired ?? null],
      );
      return { institutionId, ...rows[0] };
    });
  }

  // ------------------------------------------------------------ fees for revaluation and re-exams

  getFees(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!access.hasInInstitution('exm.config.manage', groupId, institutionId) && !access.hasInInstitution('exm.scheme.view', groupId, institutionId)) {
        throw forbidden('Missing permission exm.scheme.view for this scope');
      }
      return this.fees(tx, institutionId);
    });
  }

  putFees(access: AccessContext, institutionId: string, input: S.FeesPut) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('exm.config.manage', { groupId, institutionId });
      try {
        await tx.query(
          `insert into exm.settings (group_id, institution_id, review_required, fee_head_id, revaluation_fee, reexam_fee, improvement_fee, fee_due_days, created_by, updated_by)
           values ($1, $2, true, $3, $4, $5, $6, $7, $8, $8)
           on conflict (institution_id) do update set fee_head_id = excluded.fee_head_id, revaluation_fee = excluded.revaluation_fee,
             reexam_fee = excluded.reexam_fee, improvement_fee = excluded.improvement_fee, fee_due_days = excluded.fee_due_days, updated_by = excluded.updated_by`,
          [groupId, institutionId, input.feeHeadId, input.revaluationFee.toFixed(2), input.reexamFee.toFixed(2), input.improvementFee.toFixed(2), input.dueDays, access.user.id],
        );
      } catch (e) {
        if ((e as { code?: string }).code === '22023') {
          throw unprocessable('Validation failed', [{ path: 'feeHeadId', message: (e as Error).message }]);
        }
        throw e;
      }
      return this.fees(tx, institutionId);
    });
  }

  private async fees(tx: Tx, institutionId: string) {
    const r = (
      await tx.query(
        `select s.fee_head_id as "feeHeadId", h.name as "feeHeadName", s.revaluation_fee::float8 as "revaluationFee", s.reexam_fee::float8 as "reexamFee",
                s.improvement_fee::float8 as "improvementFee", s.fee_due_days as "dueDays"
           from exm.settings s left join fin.fee_heads h on h.id = s.fee_head_id where s.institution_id = $1`,
        [institutionId],
      )
    ).rows[0];
    return { institutionId, feeHeadId: null, feeHeadName: null, revaluationFee: 0, reexamFee: 0, improvementFee: 0, dueDays: 7, ...r };
  }

  // ------------------------------------------------------------ assessment schemes (IAS-01, IAS-02)

  /** A starting point: one head per passing head of the programme's regulation. */
  template(access: AccessContext, programmeVersionId: string) {
    return this.db.tx(access, async (tx) => {
      const { target, rules } = await this.programme(tx, programmeVersionId);
      access.assert('exm.scheme.manage', target);
      return Object.fromEntries(Object.keys(rules.passing.perHead).map((h) => [h, { formula: 'sum', outOf: 50 }]));
    });
  }

  listSchemes(access: AccessContext, q: { programmeVersionId?: string; subjectId?: string; academicYearId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `s.programme_version_id = ${p}`, q.programmeVersionId);
      f.add((p) => `s.subject_id = ${p}`, q.subjectId);
      f.add((p) => `s.academic_year_id = ${p}`, q.academicYearId);
      f.add((p) => `s.status = ${p}::exm.scheme_status`, q.status);
      if (q.cursor) f.add((p) => `s.id > ${p}`, q.cursor);
      f.params.push(q.limit + 1);
      const { rows } = await tx.query(
        `select s.id, s.version, s.status, s.heads, s.programme_version_id as "programmeVersionId", pr.code || ' ' || v.version_label as "programmeLabel",
                s.subject_id as "subjectId", sub.code as "subjectCode", sub.name as "subjectName", s.academic_year_id as "academicYearId",
                y.label as "yearLabel", (select count(*)::int from exm.scheme_components c where c.scheme_id = s.id) as components,
                s.group_id as "groupId", s.institution_id as "institutionId", pr.department_id as "departmentId"
           from exm.schemes s join acad.programme_versions v on v.id = s.programme_version_id join acad.programmes pr on pr.id = v.programme_id
           join acad.subjects sub on sub.id = s.subject_id join acad.academic_years y on y.id = s.academic_year_id
          ${f.where.length ? `where ${f.where.join(' and ')}` : ''} order by s.id limit $${f.params.length}`,
        f.params,
      );
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      return { data: page.filter((r) => access.has('exm.scheme.view', targetOf(r))), nextCursor: more ? page[page.length - 1].id : null };
    });
  }

  getScheme(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.schemeIn(tx, id);
      access.assert('exm.scheme.view', targetOf(s));
      return s;
    });
  }

  createScheme(access: AccessContext, input: S.SchemeCreate) {
    return this.db.tx(access, async (tx) => {
      const { target, rules } = await this.programme(tx, input.programmeVersionId);
      access.assert('exm.scheme.manage', target);
      this.checkHeads(rules, input.heads);
      const row = await insertRow<Row>(tx, SCHEMES, { ...input, groupId: target.groupId, institutionId: target.institutionId }, access.user.id);
      return this.schemeIn(tx, row.id);
    });
  }

  updateScheme(access: AccessContext, id: string, version: number, heads: SchemeHeads) {
    return this.db.tx(access, async (tx) => {
      const s = await this.schemeIn(tx, id);
      access.assert('exm.scheme.manage', targetOf(s));
      this.checkHeads((await this.programme(tx, s.programmeVersionId as string)).rules, heads);
      await updateRow(tx, SCHEMES, id, version, { heads }, 'Assessment scheme');
      return this.schemeIn(tx, id);
    });
  }

  setSchemeStatus(access: AccessContext, id: string, version: number, status: 'approved' | 'retired', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const s = await this.schemeIn(tx, id);
        access.assert('exm.scheme.approve', targetOf(s));
        if (status === 'approved' && (s.problems as string[]).length) {
          throw unprocessable('The scheme is not complete', (s.problems as string[]).map((message) => ({ path: 'components', message })));
        }
        await updateRow(tx, SCHEMES, id, version, { status }, 'Assessment scheme');
        return this.schemeIn(tx, id);
      },
      { reason },
    );
  }

  addComponent(access: AccessContext, schemeId: string, input: S.ComponentCreate) {
    return this.db.tx(access, async (tx) => {
      const s = await this.schemeIn(tx, schemeId);
      access.assert('exm.scheme.manage', targetOf(s));
      await insertRow(tx, COMPONENTS_W, { ...input, schemeId, groupId: s.groupId, institutionId: s.institutionId }, access.user.id);
      return this.schemeIn(tx, schemeId);
    });
  }

  updateComponent(access: AccessContext, id: string, version: number, input: S.ComponentUpdate) {
    return this.db.tx(access, async (tx) => {
      const c = await getRow<Row>(tx, COMPONENTS, id, 'Component');
      const s = await this.schemeIn(tx, c.schemeId as string);
      access.assert('exm.scheme.manage', targetOf(s));
      await updateRow(tx, COMPONENTS_W, id, version, input, 'Component');
      return this.schemeIn(tx, s.id);
    });
  }

  removeComponent(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const c = await getRow<Row>(tx, COMPONENTS, id, 'Component');
      const s = await this.schemeIn(tx, c.schemeId as string);
      access.assert('exm.scheme.manage', targetOf(s));
      await tx.query('delete from exm.scheme_components where id = $1', [id]);
    });
  }

  // ------------------------------------------------------------ marks (EXM-06, EVL-02, EVL-03)

  /** Every component of the approved schemes for a batch in a year, with its mark sheet if started. */
  classSheets(access: AccessContext, batchId: string, academicYearId: string) {
    return this.db.tx(access, async (tx) => {
      const b = await this.batch(tx, batchId);
      if (!access.has('exm.scheme.view', b.target)) access.assert('exm.scheme.view', b.target);
      const { rows } = await tx.query(
        `select c.id as "componentId", c.name, c.seq, c.max_marks::float8 as "maxMarks", c.scheduled_on as "scheduledOn",
                t.code as "examTypeCode", t.head, s.id as "schemeId", sub.id as "subjectId", sub.code as "subjectCode", sub.name as "subjectName",
                pp.seq_no as "periodSeq", ms.id as "sheetId", ms.status as "sheetStatus", ms.version as "sheetVersion",
                c.evaluator_user_id as "evaluatorUserId"
           from exm.schemes s
           join exm.scheme_components c on c.scheme_id = s.id
           join exm.exam_types t on t.id = c.exam_type_id
           join acad.subjects sub on sub.id = s.subject_id
           join acad.curriculum_subjects cs on cs.subject_id = s.subject_id
           join acad.programme_periods pp on pp.id = cs.programme_period_id and pp.programme_version_id = s.programme_version_id
           left join exm.mark_sheets ms on ms.component_id = c.id and ms.batch_id = $1
          where s.programme_version_id = $2 and s.academic_year_id = $3 and s.status = 'approved'
          order by pp.seq_no, sub.code, c.seq`,
        [batchId, b.programmeVersionId, academicYearId],
      );
      const data = [];
      for (const r of rows) data.push({ ...r, canEnter: await this.canEnter(tx, access, b.target, r, batchId) });
      return { data };
    });
  }

  /** Starts (or finds) the mark sheet for a component and batch. */
  openSheet(access: AccessContext, input: { componentId: string; batchId: string }) {
    return this.db.tx(access, async (tx) => {
      const b = await this.batch(tx, input.batchId);
      const c = await this.componentInfo(tx, input.componentId);
      if (c.programmeVersionId !== b.programmeVersionId) throw unprocessable('Wrong batch', [{ path: 'batchId', message: 'the batch is on another programme version' }]);
      if (!(await this.canEnter(tx, access, b.target, c, input.batchId))) throw forbidden('You do not teach or evaluate this subject for this batch');
      const existing = await tx.query('select id from exm.mark_sheets where component_id = $1 and batch_id = $2', [input.componentId, input.batchId]);
      const id =
        existing.rows[0]?.id ??
        (await insertRow<Row>(tx, SHEETS, { ...input, groupId: b.target.groupId, institutionId: b.target.institutionId }, access.user.id)).id;
      return this.sheetIn(tx, access, id);
    });
  }

  getSheet(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.sheetIn(tx, access, id));
  }

  /** Saves marks; `after` runs in the same transaction (an import records itself there). */
  putMarks(access: AccessContext, id: string, input: S.MarksPut, reason?: string, after?: (tx: Tx) => Promise<void>) {
    return this.db.tx(
      access,
      async (tx) => {
        const sheet = await this.sheetIn(tx, access, id);
        if (!sheet.canEnter) throw forbidden('You do not teach or evaluate this subject for this batch');
        if (sheet.status !== 'open') throw conflict(`The marks are ${sheet.status}; they must be sent back before they can change`);
        for (const m of input.marks) {
          await tx.query(
            `insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $7)
             on conflict (sheet_id, enrolment_id) do update set attendance = excluded.attendance, marks = excluded.marks
              where (exm.marks.attendance, exm.marks.marks) is distinct from (excluded.attendance, excluded.marks)`,
            [sheet.groupId, sheet.institutionId, id, m.enrolmentId, m.attendance, m.marks ?? null, access.user.id],
          );
          // Question-wise marks go with the total; a student no longer present has none.
          if (m.attendance !== 'present') {
            await tx.query('delete from obe.part_marks where sheet_id = $1 and enrolment_id = $2', [id, m.enrolmentId]);
          } else if (m.parts) {
            const parts = Object.entries(m.parts);
            const total = parts.reduce((t, [, x]) => t + (x ?? 0), 0);
            if (total > sheet.component.maxMarks) throw conflict(`The question-wise marks add up to ${total}, more than the ${sheet.component.maxMarks} the assessment is out of`);
            for (const [partId, x] of parts) {
              if (x === null) {
                await tx.query('delete from obe.part_marks where sheet_id = $1 and enrolment_id = $2 and part_id = $3', [id, m.enrolmentId, partId]);
              } else {
                await tx.query(
                  `insert into obe.part_marks (group_id, institution_id, sheet_id, enrolment_id, part_id, marks, created_by, updated_by)
                   values ($1, $2, $3, $4, $5, $6, $7, $7)
                   on conflict (sheet_id, enrolment_id, part_id) do update set marks = excluded.marks, updated_by = excluded.updated_by
                    where obe.part_marks.marks is distinct from excluded.marks`,
                  [sheet.groupId, sheet.institutionId, id, m.enrolmentId, partId, x, access.user.id],
                );
              }
            }
          }
        }
        if (after) await after(tx);
        return this.sheetIn(tx, access, id);
      },
      { reason },
    );
  }

  /** submitted (teacher), reviewed (HOD), approved (examination controller), or open to send back. */
  setSheetStatus(access: AccessContext, id: string, version: number, status: 'submitted' | 'reviewed' | 'approved' | 'open', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const sheet = await this.sheetIn(tx, access, id);
        const t = sheet.target as Target;
        if (status === 'submitted' && !sheet.canEnter) throw forbidden('You do not teach or evaluate this subject for this batch');
        if (status === 'reviewed') access.assert('exm.marks.review', t);
        if (status === 'approved') access.assert('exm.marks.approve', t);
        if (status === 'open') {
          // A reviewer may send back submitted marks; only an approver may reopen approved ones.
          if (sheet.status === 'approved') access.assert('exm.marks.approve', t);
          else if (!access.has('exm.marks.review', t)) access.assert('exm.marks.approve', t);
        }
        await updateRow(tx, SHEETS, id, version, { status }, 'Mark sheet');
        return this.sheetIn(tx, access, id);
      },
      { reason },
    );
  }

  sheetHistory(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const sheet = await this.sheetIn(tx, access, id);
      const { rows } = await tx.query(
        `select h.mark_id as "markId", m.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo",
                concat_ws(' ', st.first_name, st.middle_name, st.last_name) as name,
                h.old_marks::float8 as "oldMarks", h.new_marks::float8 as "newMarks", h.old_attendance as "oldAttendance",
                h.new_attendance as "newAttendance", h.reason, h.changed_at as "changedAt", u.display_name as "changedBy"
           from exm.mark_history h join exm.marks m on m.id = h.mark_id join stu.enrolments e on e.id = m.enrolment_id
           join stu.students st on st.id = e.student_id left join iam.users u on u.id = h.changed_by
          where m.sheet_id = $1 order by h.changed_at, h.id`,
        [sheet.id],
      );
      return { data: rows };
    });
  }

  // ------------------------------------------------------------ results (RES-01, RES-02)

  listRuns(access: AccessContext, q: { batchId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `batch_id = ${p}`, q.batchId);
      f.add((p) => `status = ${p}::exm.run_status`, q.status);
      const page = await listRows<Row>(tx, RUNS, f, q);
      const data = [];
      for (const r of page.data) if (access.has('exm.result.view', (await this.batch(tx, r.batchId as string)).target)) data.push(r);
      return { ...page, data };
    });
  }

  getRun(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const run = await getRow<Row>(tx, RUNS, id, 'Result');
      const b = await this.batch(tx, run.batchId as string);
      access.assert('exm.result.view', b.target);
      const { rows } = await tx.query(
        `select r.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", e.student_id as "studentId",
                concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name, r.status, r.sgpa::float8 as sgpa, r.cgpa::float8 as cgpa,
                r.credits_attempted::float8 as "creditsAttempted", r.credits_earned::float8 as "creditsEarned", r.backlogs, r.subjects
           from exm.results r join stu.enrolments e on e.id = r.enrolment_id join stu.students s on s.id = e.student_id
          where r.run_id = $1 order by e.enrolment_no`,
        [id],
      );
      return { ...run, batchCode: b.code, results: rows };
    });
  }

  /** Creates the draft result for a batch's period (or recomputes the existing draft). */
  createRun(access: AccessContext, input: S.RunCreate) {
    return this.db.tx(access, async (tx) => {
      const b = await this.batch(tx, input.batchId);
      access.assert('exm.result.compute', b.target);
      const draft = (await tx.query(`select id, source from exm.result_runs where batch_id = $1 and period_seq = $2 and status = 'draft'`, [input.batchId, input.periodSeq]))
        .rows[0];
      if (draft?.source === 'imported') throw conflict('This period has imported results in draft; they are not computed from marks');
      let id = draft?.id as string | undefined;
      if (!id) {
        const rev = (await tx.query('select coalesce(max(revision), 0) + 1 as n from exm.result_runs where batch_id = $1 and period_seq = $2', [input.batchId, input.periodSeq]))
          .rows[0].n;
        if (rev > 1) throw conflict('Results for this period are already published; use Revise to correct them');
        id = (await insertRow<Row>(tx, RUNS, { ...input, revision: rev, groupId: b.target.groupId, institutionId: b.target.institutionId }, access.user.id)).id;
      }
      await this.compute(tx, id);
      return { id };
    });
  }

  recompute(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const run = await getRow<Row>(tx, RUNS, id, 'Result');
      access.assert('exm.result.compute', (await this.batch(tx, run.batchId as string)).target);
      if (run.status !== 'draft') throw conflict('Only a draft result can be recomputed');
      if (run.source === 'imported') throw conflict('Imported results are not computed from marks; import a corrected file instead');
      await this.compute(tx, id);
      return { id };
    });
  }

  /** RES-02: a correction to published results is a new revision, computed from the current marks. */
  revise(access: AccessContext, id: string, note: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const run = await getRow<Row>(tx, RUNS, id, 'Result');
        const b = await this.batch(tx, run.batchId as string);
        access.assert('exm.result.compute', b.target);
        if (run.status !== 'published') throw conflict('Only the published result can be revised');
        if (run.source === 'imported') throw conflict('Imported results are not computed from marks; import a corrected file to revise them');
        const newer = await tx.query(`select 1 from exm.result_runs where batch_id = $1 and period_seq = $2 and status = 'draft'`, [run.batchId, run.periodSeq]);
        if (newer.rows[0]) throw conflict('A revision is already in draft');
        const created = await insertRow<Row>(
          tx,
          RUNS,
          {
            groupId: run.groupId, institutionId: run.institutionId, batchId: run.batchId, periodSeq: run.periodSeq,
            academicYearId: run.academicYearId, revision: (run.revision as number) + 1, note,
          },
          access.user.id,
        );
        await this.compute(tx, created.id);
        return { id: created.id };
      },
      { reason: note },
    );
  }

  publish(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const run = await getRow<Row>(tx, RUNS, id, 'Result');
        const b = await this.batch(tx, run.batchId as string);
        access.assert('exm.result.publish', b.target);
        if (run.status !== 'draft') throw conflict('Only a draft result can be published');
        await tx.query(`update exm.result_runs set status = 'superseded' where batch_id = $1 and period_seq = $2 and status = 'published'`, [
          run.batchId,
          run.periodSeq,
        ]);
        const published = await updateRow<Row>(tx, RUNS, id, version, { status: 'published' }, 'Result');
        // Tell each student whose record has an email address (a revision says so).
        const { rows } = await tx.query(
          `select s.email, concat_ws(' ', s.first_name, s.last_name) as name, r.status, r.sgpa::float8 as sgpa
             from exm.results r join stu.enrolments e on e.id = r.enrolment_id join stu.students s on s.id = e.student_id
            where r.run_id = $1 and s.email is not null`,
          [id],
        );
        for (const r of rows) {
          await this.mailer.send({
            to: r.email,
            template: 'result_published',
            data: {
              name: r.name, period: String(run.periodSeq), batch: b.code, revision: String(run.revision), status: r.status,
              sgpa: r.sgpa === null ? '—' : String(r.sgpa),
            },
          });
        }
        return published;
      },
      { reason },
    );
  }

  /** A student's published results, latest revision per period. */
  enrolmentResults(access: AccessContext, enrolmentId: string) {
    return this.db.tx(access, async (tx) => {
      const e = (await tx.query('select batch_id from stu.enrolments where id = $1', [enrolmentId])).rows[0];
      if (!e) throw notFound('Enrolment');
      const b = await this.batch(tx, e.batch_id);
      if (!access.has('exm.result.view', b.target) && !access.has('stu.student.view', b.target)) throw notFound('Enrolment');
      const { rows } = await tx.query(
        `select rr.period_seq as "periodSeq", rr.revision, rr.published_at as "publishedAt", r.status, r.sgpa::float8 as sgpa, r.cgpa::float8 as cgpa,
                r.credits_earned::float8 as "creditsEarned", r.backlogs, r.subjects
           from exm.results r join exm.result_runs rr on rr.id = r.run_id
          where r.enrolment_id = $1 and rr.status = 'published' order by rr.period_seq`,
        [enrolmentId],
      );
      return { data: rows };
    });
  }

  // ------------------------------------------------------------ historical results (AR-v1)

  /** What a historical results import for a batch needs: its students, periods, years, subjects and current results. */
  async importContext(tx: Tx, access: AccessContext, batchId: string) {
    const b = await this.batch(tx, batchId);
    access.assert('exm.result.compute', b.target);
    const name = (await tx.query('select name from acad.batches where id = $1', [batchId])).rows[0].name as string;
    const enrolments = (
      await tx.query(
        `select e.id, e.enrolment_no::text as "enrolmentNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name
           from stu.enrolments e join stu.students s on s.id = e.student_id where e.batch_id = $1 order by e.enrolment_no`,
        [batchId],
      )
    ).rows as { id: string; enrolmentNo: string; name: string }[];
    const periods = (await tx.query('select seq_no as "seqNo", label from acad.programme_periods where programme_version_id = $1 order by seq_no', [b.programmeVersionId]))
      .rows as { seqNo: number; label: string }[];
    const years = (await tx.query('select id, label from acad.academic_years where institution_id = $1 order by start_date', [b.target.institutionId])).rows as {
      id: string;
      label: string;
    }[];
    const curriculum = (
      await tx.query(
        `select pp.seq_no as "periodSeq", sub.id, sub.code::text as code, sub.name, coalesce(cs.credits_override, sub.credits)::float8 as credits
           from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
           join acad.subjects sub on sub.id = cs.subject_id
          where pp.programme_version_id = $1 order by pp.seq_no, sub.code`,
        [b.programmeVersionId],
      )
    ).rows as { periodSeq: number; id: string; code: string; name: string; credits: number }[];
    const subjects = (await tx.query('select id, code::text as code, name, credits::float8 as credits from acad.subjects where institution_id = $1', [b.target.institutionId]))
      .rows as { id: string; code: string; name: string; credits: number }[];
    const runs = (
      await tx.query(
        `select r.id, r.period_seq as "periodSeq", r.revision, r.status, r.source, r.academic_year_id as "academicYearId",
                coalesce((select array_agg(x.enrolment_id) from exm.results x where x.run_id = r.id), '{}') as "enrolmentIds"
           from exm.result_runs r where r.batch_id = $1 and r.status <> 'superseded'`,
        [batchId],
      )
    ).rows as { id: string; periodSeq: number; revision: number; status: string; source: string; academicYearId: string; enrolmentIds: string[] }[];
    const maxRev = new Map(
      (await tx.query('select period_seq as p, max(revision) as n from exm.result_runs where batch_id = $1 group by period_seq', [batchId])).rows.map((r) => [
        r.p as number,
        r.n as number,
      ]),
    );
    const action = (periodSeq: number): ImportAction => {
      const draft = runs.find((r) => r.periodSeq === periodSeq && r.status === 'draft');
      const published = runs.find((r) => r.periodSeq === periodSeq && r.status === 'published');
      if (draft?.source === 'computed') return { kind: 'blocked', message: `Period ${periodSeq} has results computed from marks in draft; publish them first` };
      if (draft) return { kind: 'replace', runId: draft.id, academicYearId: draft.academicYearId, enrolmentIds: draft.enrolmentIds };
      if (published?.source === 'computed') return { kind: 'blocked', message: `Period ${periodSeq} has results computed from marks; correct them with Revise` };
      if (published) return { kind: 'revise', revision: (maxRev.get(periodSeq) ?? 0) + 1, enrolmentIds: published.enrolmentIds };
      return { kind: 'new', revision: (maxRev.get(periodSeq) ?? 0) + 1 };
    };
    return { target: { ...b.target, groupId: b.target.groupId as string, institutionId: b.target.institutionId as string }, batch: { id: batchId, code: b.code, name }, enrolments, periods, years, curriculum, subjects, action };
  }

  /**
   * Loads historical results as draft runs marked imported, one per period: a new run, a replacement
   * of an imported draft's results, or a new revision of a published imported result. Publishing
   * stays a separate, permission-checked step.
   */
  importResults(access: AccessContext, batchId: string, rows: ImportedResult[], note: string, after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(
      access,
      async (tx) => {
        const ctx = await this.importContext(tx, access, batchId);
        const byPeriod = new Map<number, ImportedResult[]>();
        for (const r of rows) byPeriod.set(r.periodSeq, [...(byPeriod.get(r.periodSeq) ?? []), r]);
        const ids: string[] = [];
        for (const [periodSeq, list] of [...byPeriod].sort((a, b) => a[0] - b[0])) {
          const action = ctx.action(periodSeq);
          const academicYearId = list[0].academicYearId;
          let runId: string;
          if (action.kind === 'blocked') throw conflict(`${action.message}; upload the file again once that is settled`);
          if (action.kind === 'replace') {
            if (action.academicYearId !== academicYearId) throw conflict(`Period ${periodSeq} already has imported results in draft for another academic year`);
            runId = action.runId;
            await tx.query('delete from exm.results where run_id = $1', [runId]);
            await tx.query('update exm.result_runs set computed_at = now(), note = $2 where id = $1', [runId, note.slice(0, 500)]);
          } else {
            runId = (
              await insertRow<Row>(
                tx,
                RUNS,
                {
                  groupId: ctx.target.groupId, institutionId: ctx.target.institutionId, batchId, periodSeq, academicYearId,
                  revision: action.revision, note: note.slice(0, 500), source: 'imported',
                },
                access.user.id,
              )
            ).id;
            await tx.query('update exm.result_runs set computed_at = now() where id = $1', [runId]);
          }
          const byStudent = new Map<string, ImportedResult[]>();
          for (const r of list) byStudent.set(r.enrolmentId, [...(byStudent.get(r.enrolmentId) ?? []), r]);
          for (const [enrolmentId, subs] of byStudent) {
            const subjects = subs.map(({ subject: s }) => ({
              subjectId: s.subjectId, code: s.code, name: s.name, credits: s.credits, taken: true, withheld: subs[0].status === 'withheld',
              heads: {}, total: s.obtained ?? 0, max: s.max ?? 0, grace: 0,
              percent: s.obtained !== null && s.max ? Math.round((s.obtained / s.max) * 10000) / 100 : 0,
              passed: s.passed, grade: s.grade, points: s.points,
            }));
            const attempted = subs.reduce((n, r) => n + r.subject.credits, 0);
            const earned = subs.reduce((n, r) => n + (r.subject.passed ? r.subject.credits : 0), 0);
            const { rows: made } = await tx.query(
              `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, sgpa, cgpa, credits_attempted, credits_earned, backlogs, subjects, created_by)
               values ($1, $2, $3, $4, $5::exm.result_status, $6, $7, $8, $9, $10, $11::jsonb, $12) returning id`,
              [
                ctx.target.groupId, ctx.target.institutionId, runId, enrolmentId, subs[0].status, subs[0].sgpa, subs[0].cgpa,
                attempted, earned, subs.filter((r) => !r.subject.passed).length, JSON.stringify(subjects), access.user.id,
              ],
            );
            ids.push(made[0].id as string);
          }
        }
        await after(tx, ids);
        return ids;
      },
      { reason: note },
    );
  }

  // ------------------------------------------------------------ computation

  private async compute(tx: Tx, runId: string) {
    const run = (await tx.query('select * from exm.result_runs where id = $1', [runId])).rows[0];
    const b = await this.batch(tx, run.batch_id);
    const subjects = (
      await tx.query(
        `select sub.id, sub.code, sub.name, coalesce(cs.credits_override, sub.credits)::float8 as credits
           from acad.curriculum_subjects cs join acad.programme_periods pp on pp.id = cs.programme_period_id
           join acad.subjects sub on sub.id = cs.subject_id
          where pp.programme_version_id = $1 and pp.seq_no = $2
            -- An elective nobody in the batch takes needs no scheme or marks.
            and (not cs.is_elective
                 or exists (select 1 from stu.subject_registrations r join stu.enrolments e on e.id = r.enrolment_id
                             where r.subject_id = sub.id and e.batch_id = $3 and r.status = 'registered'))
          order by sub.code`,
        [b.programmeVersionId, run.period_seq, run.batch_id],
      )
    ).rows;
    if (!subjects.length) throw conflict(`Period ${run.period_seq} of this programme has no subjects`);
    const problems: string[] = [];
    const schemes = new Map<string, { heads: SchemeHeads; components: { id: string; head: string; max: number; weight: number | null; name: string; sheetId: string | null }[] }>();
    for (const s of subjects) {
      const sc = (
        await tx.query(`select id, heads from exm.schemes where programme_version_id = $1 and subject_id = $2 and academic_year_id = $3 and status = 'approved'`, [
          b.programmeVersionId,
          s.id,
          run.academic_year_id,
        ])
      ).rows[0];
      if (!sc) {
        problems.push(`${s.code}: no approved assessment scheme for this year`);
        continue;
      }
      const comps = (
        await tx.query(
          `select c.id, t.head, c.max_marks::float8 as max, c.weight::float8 as weight, c.name, ms.id as "sheetId", ms.status
             from exm.scheme_components c join exm.exam_types t on t.id = c.exam_type_id
             left join exm.mark_sheets ms on ms.component_id = c.id and ms.batch_id = $2
            where c.scheme_id = $1 order by c.seq`,
          [sc.id, run.batch_id],
        )
      ).rows;
      for (const c of comps) if (c.status !== 'approved') problems.push(`${s.code} ${c.name}: marks are ${c.status ?? 'not entered'}, not approved`);
      schemes.set(s.id, { heads: sc.heads, components: comps });
    }
    if (problems.length) throw unprocessable('Results cannot be computed yet', problems.map((message) => ({ path: 'marks', message })));

    const marks = new Map<string, { attendance: ComponentScore['attendance']; marks: number | null }>();
    for (const m of (
      await tx.query(
        `select m.sheet_id, m.enrolment_id, m.attendance, m.marks::float8 as marks from exm.marks m
          join exm.mark_sheets ms on ms.id = m.sheet_id where ms.batch_id = $1`,
        [run.batch_id],
      )
    ).rows) {
      marks.set(`${m.sheet_id}:${m.enrolment_id}`, { attendance: m.attendance, marks: m.marks });
    }
    // Revalued marks replace the originals, which stay as they were on the approved mark sheet.
    for (const r of (
      await tx.query(
        `select m.sheet_id, m.enrolment_id, r.final_marks::float8 as marks from exm.revaluations r join exm.marks m on m.id = r.mark_id
          where r.batch_id = $1 and r.period_seq = $2 and r.status = 'decided'`,
        [run.batch_id, run.period_seq],
      )
    ).rows) {
      marks.set(`${r.sheet_id}:${r.enrolment_id}`, { attendance: 'present', marks: r.marks });
    }
    // Approved re-exams and improvement attempts, in the order they were approved. A re-exam the
    // student sat replaces the earlier marks; an improvement counts under the regulation's rule.
    // Absence keeps the earlier marks.
    for (const a of (
      await tx.query(
        `select m.sheet_id, m.enrolment_id, a.kind, a.attendance, a.marks::float8 as marks, rv.rules -> 'improvement' ->> 'rule' as rule
           from exm.reattempts a join exm.marks m on m.id = a.mark_id
           join stu.enrolments e on e.id = a.enrolment_id join acad.regulation_versions rv on rv.id = e.regulation_version_id
          where a.batch_id = $1 and a.period_seq = $2 and a.status = 'approved' and a.attendance = 'present'
          order by a.approved_at, a.id`,
        [run.batch_id, run.period_seq],
      )
    ).rows) {
      const key = `${a.sheet_id}:${a.enrolment_id}`;
      const before = marks.get(key);
      const earlier = before?.attendance === 'present' ? (before.marks ?? 0) : null;
      const counts = a.kind === 'reexam' || a.rule === 'latest' || earlier === null ? a.marks : Math.max(earlier, a.marks);
      marks.set(key, { attendance: 'present', marks: counts });
    }
    const roster = (
      await tx.query(
        // Students on the roll, and anyone already in this period's published results: a revision
        // (after a revaluation, say) must not drop a student who has since completed or left.
        `select e.id, rv.rules from stu.enrolments e join acad.regulation_versions rv on rv.id = e.regulation_version_id
          where e.batch_id = $1
            and (e.status = any ($2::stu.enrolment_status[])
                 or exists (select 1 from exm.results r join exm.result_runs rr on rr.id = r.run_id
                             where r.enrolment_id = e.id and rr.batch_id = $1 and rr.period_seq = $3 and rr.status in ('published', 'superseded')))
          order by e.enrolment_no`,
        [run.batch_id, ON_ROLL, run.period_seq],
      )
    ).rows;

    await tx.query('delete from exm.results where run_id = $1', [runId]);
    // Electives count only for the students registered for them (or already marked in them).
    const notTaken = new Set(
      (
        await tx.query(
          `select e.id || ':' || s.id as k from stu.enrolments e cross join unnest($2::uuid[]) as s(id)
            where e.id = any ($1::uuid[]) and not acad.takes(e.id, s.id)
              and not exists (select 1 from exm.marks m join exm.mark_sheets ms on ms.id = m.sheet_id join exm.scheme_components c on c.id = ms.component_id
                               join exm.schemes sc on sc.id = c.scheme_id where m.enrolment_id = e.id and sc.subject_id = s.id and ms.batch_id = $3)`,
          [roster.map((e) => e.id), subjects.map((s) => s.id), run.batch_id],
        )
      ).rows.map((r) => r.k as string),
    );
    for (const e of roster) {
      const rules: RulesV1 = rulesV1.parse(e.rules);
      const inputs: SubjectInput[] = subjects.filter((s) => !notTaken.has(`${e.id}:${s.id}`)).map((s) => {
        const sc = schemes.get(s.id)!;
        let missing = false;
        const heads: SubjectInput['heads'] = {};
        for (const [head, rule] of Object.entries(sc.heads)) {
          heads[head] = {
            rule,
            scores: sc.components
              .filter((c) => c.head === head)
              .map((c) => {
                const m = marks.get(`${c.sheetId}:${e.id}`);
                if (!m) missing = true;
                return { max: c.max, weight: c.weight, attendance: m?.attendance ?? 'absent', marks: m?.marks ?? null };
              }),
          };
        }
        return { subjectId: s.id, code: s.code, name: s.name, credits: s.credits, heads, missing };
      });
      const results = periodSubjects(rules, inputs).filter((s) => s.taken || s.withheld);
      const earlier = (
        await tx.query(
          `select r.sgpa::float8 as sgpa, r.subjects from exm.results r join exm.result_runs rr on rr.id = r.run_id
            where r.enrolment_id = $1 and rr.status = 'published' and rr.period_seq <> $2`,
          [e.id, run.period_seq],
        )
      ).rows as { sgpa: number | null; subjects: SubjectResult[] }[];
      const outcome = periodOutcome(rules, results, earlier);
      await tx.query(
        `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, sgpa, cgpa, credits_attempted, credits_earned, backlogs, subjects, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, app.current_user_id())`,
        [
          run.group_id, run.institution_id, runId, e.id, outcome.status, outcome.sgpa, outcome.cgpa, outcome.creditsAttempted,
          outcome.creditsEarned, outcome.backlogs, JSON.stringify(results),
        ],
      );
    }
    await tx.query('update exm.result_runs set computed_at = now() where id = $1', [runId]);
  }

  // ------------------------------------------------------------ helpers

  private checkHeads(rules: RulesV1, heads: SchemeHeads) {
    const known = Object.keys(rules.passing.perHead);
    const unknown = Object.keys(heads).filter((h) => !known.includes(h));
    if (unknown.length) {
      throw unprocessable(
        'Unknown heads',
        unknown.map((h) => ({ path: `heads.${h}`, message: `the regulation has no passing rule for "${h}" (it has: ${known.join(', ')})` })),
      );
    }
  }

  private async schemeIn(tx: Tx, id: string): Promise<Row> {
    const s = await getRow<Row>(tx, SCHEMES, id, 'Assessment scheme');
    const meta = (
      await tx.query(
        `select pr.department_id as "departmentId", pr.code || ' ' || v.version_label as "programmeLabel", sub.code as "subjectCode",
                sub.name as "subjectName", y.label as "yearLabel"
           from acad.programme_versions v join acad.programmes pr on pr.id = v.programme_id, acad.subjects sub, acad.academic_years y
          where v.id = $1 and sub.id = $2 and y.id = $3`,
        [s.programmeVersionId, s.subjectId, s.academicYearId],
      )
    ).rows[0];
    const components = (
      await tx.query(
        `select c.id, c.version, c.seq, c.name, c.max_marks::float8 as "maxMarks", c.weight::float8 as weight, c.scheduled_on as "scheduledOn",
                c.exam_type_id as "examTypeId", t.code as "examTypeCode", t.name as "examTypeName", t.head,
                c.evaluator_user_id as "evaluatorUserId", u.display_name as "evaluatorName"
           from exm.scheme_components c join exm.exam_types t on t.id = c.exam_type_id left join iam.users u on u.id = c.evaluator_user_id
          where c.scheme_id = $1 order by c.seq`,
        [id],
      )
    ).rows;
    const problems = schemeProblems(
      s.heads as SchemeHeads,
      components.map((c) => ({ head: c.head, name: c.name, max: c.maxMarks, weight: c.weight })),
    );
    return { ...s, ...meta, components, problems };
  }

  private async sheetIn(tx: Tx, access: AccessContext, id: string) {
    const sheet = await getRow<Row & { status: string; groupId: string; institutionId: string; batchId: string; componentId: string }>(tx, SHEETS, id, 'Mark sheet');
    const b = await this.batch(tx, sheet.batchId as string);
    const c = await this.componentInfo(tx, sheet.componentId as string);
    const canEnter = await this.canEnter(tx, access, b.target, c, sheet.batchId as string);
    if (!canEnter && !access.has('exm.scheme.view', b.target)) throw notFound('Mark sheet');
    const roster = (
      await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", d.code as "divisionCode",
                concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name, m.attendance, m.marks::float8 as marks,
                (select coalesce(jsonb_object_agg(pm.part_id, pm.marks), '{}') from obe.part_marks pm where pm.sheet_id = $1 and pm.enrolment_id = e.id) as parts
           from stu.enrolments e join stu.students s on s.id = e.student_id left join acad.divisions d on d.id = e.division_id
           left join exm.marks m on m.enrolment_id = e.id and m.sheet_id = $1
          where e.batch_id = $2 and ((e.status = any ($3::stu.enrolment_status[]) and acad.takes(e.id, $4)) or m.id is not null)
          order by e.enrolment_no`,
        [id, sheet.batchId, ON_ROLL, c.subjectId],
      )
    ).rows;
    const review = (await tx.query('select review_required from exm.settings where institution_id = $1', [sheet.institutionId])).rows[0]?.review_required ?? true;
    // The questions of an assessment split into questions, for question-wise marks.
    const parts = (
      await tx.query(
        `select p.id, p.seq, p.label, p.max_marks::float8 as "maxMarks",
                coalesce((select array_agg(o.code order by o.code) from acad.course_outcomes o where o.id = any (p.co_ids)), '{}') as "coCodes"
           from obe.component_parts p where p.component_id = $1 order by p.seq`,
        [sheet.componentId],
      )
    ).rows;
    return {
      ...sheet,
      target: b.target,
      batchCode: b.code,
      component: c,
      roster,
      parts,
      reviewRequired: review,
      canEnter,
      canReview: access.has('exm.marks.review', b.target),
      canApprove: access.has('exm.marks.approve', b.target),
    };
  }

  private async componentInfo(tx: Tx, id: string) {
    const { rows } = await tx.query(
      `select c.id, c.name, c.max_marks::float8 as "maxMarks", c.evaluator_user_id as "evaluatorUserId", t.code as "examTypeCode", t.head,
              s.id as "schemeId", s.status as "schemeStatus", s.programme_version_id as "programmeVersionId", s.subject_id as "subjectId",
              sub.code as "subjectCode", sub.name as "subjectName"
         from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id join exm.exam_types t on t.id = c.exam_type_id
         join acad.subjects sub on sub.id = s.subject_id where c.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Component');
    return rows[0];
  }

  /** exm.marks.enter_any in scope, or exm.marks.enter_own as the evaluator or a teacher of the subject for the batch. */
  private async canEnter(tx: Tx, access: AccessContext, t: Target, c: { evaluatorUserId: string | null; subjectId: string }, batchId: string) {
    if (access.has('exm.marks.enter_any', t)) return true;
    if (!access.has('exm.marks.enter_own', t)) return false;
    if (c.evaluatorUserId === access.user.id) return true;
    const { rows } = await tx.query(
      `select 1 from tt.teaching_assignments where subject_id = $1 and batch_id = $2 and faculty_user_id = $3 and status = 'active' limit 1`,
      [c.subjectId, batchId, access.user.id],
    );
    return !!rows[0];
  }

  private async batch(tx: Tx, id: string): Promise<{ target: Target; programmeVersionId: string; code: string }> {
    const { rows } = await tx.query(
      `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId",
              b.programme_version_id as "programmeVersionId", b.code
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
        where b.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Batch');
    return { target: targetOf(rows[0]), programmeVersionId: rows[0].programmeVersionId, code: rows[0].code };
  }

  private async programme(tx: Tx, programmeVersionId: string): Promise<{ target: Target; rules: RulesV1 }> {
    const { rows } = await tx.query(
      `select v.group_id as "groupId", v.institution_id as "institutionId", p.department_id as "departmentId", rv.rules
         from acad.programme_versions v join acad.programmes p on p.id = v.programme_id
         join acad.regulation_versions rv on rv.id = v.regulation_version_id where v.id = $1`,
      [programmeVersionId],
    );
    if (!rows[0]) throw notFound('Programme version');
    return { target: targetOf(rows[0]), rules: rulesV1.parse(rows[0].rules) };
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }
}
