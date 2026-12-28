import { createHash, randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, Problem } from '../common/problem';
import { ExamsService } from '../exm/exams.service';
import { FileStore } from '../files/file-store';
import type * as S from './online-exams.schemas';

type Row = Record<string, unknown> & { id: string; version: number };

const VIEW = `
  select e.id, e.version, e.component_id as "componentId", e.batch_id as "batchId", b.code as "batchCode", e.title, e.instructions,
         e.opens_at as "opensAt", e.closes_at as "closesAt", e.duration_minutes as "durationMinutes", e.attempts_allowed as "attemptsAllowed",
         e.score_policy as "scorePolicy", e.late_grace_minutes as "lateGraceMinutes", e.shuffle_questions as "shuffleQuestions",
         e.shuffle_options as "shuffleOptions", e.show_answers as "showAnswers", e.resume_code_required as "resumeCodeRequired", e.paper, e.sections, e.status, e.published_at as "publishedAt",
         e.results_released_at as "resultsReleasedAt", c.name as "componentName", c.max_marks::float8 as "maxMarks",
         c.evaluator_user_id as "evaluatorUserId", s.subject_id as "subjectId", sub.code as "subjectCode", sub.name as "subjectName",
         s.academic_year_id as "academicYearId", onl.question_count(e.paper) as "questionCount",
         e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId"
    from onl.exams e
    join exm.scheme_components c on c.id = e.component_id
    join exm.schemes s on s.id = c.scheme_id
    join acad.subjects sub on sub.id = s.subject_id
    join acad.batches b on b.id = e.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id`;

const COLUMNS: Record<string, string> = {
  title: 'title', instructions: 'instructions', opensAt: 'opens_at', closesAt: 'closes_at', durationMinutes: 'duration_minutes',
  attemptsAllowed: 'attempts_allowed', scorePolicy: 'score_policy', lateGraceMinutes: 'late_grace_minutes', shuffleQuestions: 'shuffle_questions',
  shuffleOptions: 'shuffle_options', showAnswers: 'show_answers', paper: 'paper', sections: 'sections',
  resumeCodeRequired: 'resume_code_required',
};
const CASTS: Record<string, string> = { scorePolicy: '::onl.score_policy', paper: '::jsonb', sections: '::jsonb' };

const targetOf = (r: Record<string, unknown>): Target => ({
  groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string) ?? null,
});
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

/**
 * EXM-03 to EXM-05: online exams for a component of an approved assessment scheme and a batch.
 * Who may set and mark them follows marks entry: the subject's teacher or the component's
 * evaluator (exm.marks.enter_own), or exm.marks.enter_any in scope.
 */
@Injectable()
export class OnlineExamsService {
  constructor(
    private readonly db: DbService,
    private readonly exams: ExamsService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ staff side

  /** The batch's online components for the year, with their exam if one is set. */
  list(access: AccessContext, q: { batchId: string; academicYearId: string }) {
    return this.db.tx(access, async (tx) => {
      const b = await this.batch(tx, q.batchId);
      const { rows } = await tx.query(
        `select c.id as "componentId", c.name as "componentName", c.max_marks::float8 as "maxMarks", c.evaluator_user_id as "evaluatorUserId",
                t.code as "examTypeCode", sub.id as "subjectId", sub.code as "subjectCode", sub.name as "subjectName", pp.seq_no as "periodSeq",
                e.id as "examId", e.title, e.status, e.opens_at as "opensAt", e.closes_at as "closesAt", e.results_released_at as "resultsReleasedAt"
           from exm.schemes s
           join exm.scheme_components c on c.scheme_id = s.id
           join exm.exam_types t on t.id = c.exam_type_id and t.mode = 'online'
           join acad.subjects sub on sub.id = s.subject_id
           join acad.curriculum_subjects cs on cs.subject_id = s.subject_id
           join acad.programme_periods pp on pp.id = cs.programme_period_id and pp.programme_version_id = s.programme_version_id
           left join onl.exams e on e.component_id = c.id and e.batch_id = $1
          where s.programme_version_id = $2 and s.academic_year_id = $3 and s.status = 'approved'
          order by pp.seq_no, sub.code, c.seq`,
        [q.batchId, b.programmeVersionId, q.academicYearId],
      );
      const data = [];
      for (const r of rows) {
        const canManage = await this.canManage(tx, access, { ...b.target, subjectId: r.subjectId, evaluatorUserId: r.evaluatorUserId }, q.batchId);
        if (canManage || this.canView(access, b.target)) data.push({ ...r, canManage });
      }
      return { data };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const e = await this.viewIn(tx, id);
      const canManage = await this.canManage(tx, access, e, e.batchId as string);
      if (!canManage && !this.canView(access, targetOf(e))) throw notFound('Online exam');
      return { ...e, paperDetail: await this.paperDetail(tx, e), canManage };
    });
  }

  create(access: AccessContext, input: S.ExamCreate) {
    return this.db.tx(access, async (tx) => {
      const b = await this.batch(tx, input.batchId);
      const c = (
        await tx.query(
          `select c.id, s.subject_id as "subjectId", c.evaluator_user_id as "evaluatorUserId" from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id
            where c.id = $1`,
          [input.componentId],
        )
      ).rows[0];
      if (!c) throw notFound('Component');
      if (!(await this.canManage(tx, access, { ...b.target, ...c }, input.batchId))) {
        if (!this.canView(access, b.target)) throw notFound('Batch');
        throw forbidden('You do not teach or evaluate this subject for this batch');
      }
      const id = (
        await tx.query(
          `insert into onl.exams (group_id, institution_id, component_id, batch_id, title, instructions, opens_at, closes_at, duration_minutes,
                                  attempts_allowed, score_policy, late_grace_minutes, shuffle_questions, shuffle_options, show_answers, paper, sections, resume_code_required,
                                  created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::onl.score_policy, $12, $13, $14, $15, $16::jsonb, $18::jsonb, $19, $17, $17) returning id`,
          [b.target.groupId, b.target.institutionId, input.componentId, input.batchId, input.title, input.instructions, input.opensAt, input.closesAt,
           input.durationMinutes, input.attemptsAllowed, input.scorePolicy, input.lateGraceMinutes, input.shuffleQuestions, input.shuffleOptions,
           input.showAnswers, JSON.stringify(input.paper), access.user.id, JSON.stringify(input.sections), input.resumeCodeRequired],
        )
      ).rows[0].id as string;
      return this.viewIn(tx, id);
    });
  }

  update(access: AccessContext, id: string, version: number, input: S.ExamUpdate) {
    return this.db.tx(access, async (tx) => {
      await this.managed(tx, access, id);
      await this.setIn(tx, id, version, input);
      return this.viewIn(tx, id);
    });
  }

  publish(access: AccessContext, id: string, version: number) {
    return this.transition(access, id, version, 'draft', { status: 'published' });
  }

  close(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const e = await this.managed(tx, access, id);
      if (e.status !== 'published') throw conflict(`The exam is ${e.status}`);
      await this.setIn(tx, id, version, {}, "status = 'closed'");
      await tx.query('select onl.expire_visible($1)', [id]);
      return this.viewIn(tx, id);
    });
  }

  /** Lets students see their marks; needs every answer marked. */
  release(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const e = await this.managed(tx, access, id);
      if (e.status !== 'closed') throw conflict('Close the exam before releasing results');
      if (e.resultsReleasedAt) throw conflict('The results are already released');
      await this.assertMarked(tx, id);
      await this.setIn(tx, id, version, {}, 'results_released_at = now()');
      return this.viewIn(tx, id);
    });
  }

  /** Everyone on the roll, with their attempts and the score that counts. */
  attempts(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const e = await this.viewIn(tx, id);
      if (!(await this.canManage(tx, access, e, e.batchId as string)) && !this.canView(access, targetOf(e))) throw notFound('Online exam');
      await tx.query('select onl.expire_visible($1)', [id]);
      const { rows } = await tx.query(
        `select en.id as "enrolmentId", en.enrolment_no as "enrolmentNo", concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
                coalesce((select json_agg(json_build_object(
                    'id', a.id, 'attemptNo', a.attempt_no, 'status', a.status, 'startedAt', a.started_at, 'deadlineAt', a.deadline_at,
                    'submittedAt', a.submitted_at, 'autoSubmitted', a.auto_submitted, 'isLate', a.is_late, 'autoMarks', a.auto_marks::float8,
                    'manualMarks', a.manual_marks::float8, 'totalMarks', a.total_marks::float8, 'pendingManual', a.pending_manual,
                    'focusLost', (select count(*) from onl.events v where v.attempt_id = a.id and v.kind = 'blur'),
                    'ipChanges', (select count(*) from onl.events v where v.attempt_id = a.id and v.kind in ('ip_change', 'session_change'))
                  ) order by a.attempt_no) from onl.attempts a where a.exam_id = $1 and a.enrolment_id = en.id), '[]') as attempts
           from onl.exams e join stu.enrolments en on en.batch_id = e.batch_id join stu.students st on st.id = en.student_id
          where e.id = $1
            and ((en.status in ('admitted', 'active')
                  and acad.takes(en.id, (select s.subject_id from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = e.component_id)))
                 or exists (select 1 from onl.attempts a where a.exam_id = e.id and a.enrolment_id = en.id))
          order by en.enrolment_no`,
        [id],
      );
      return { data: rows.map((r) => ({ ...r, counted: counted(r.attempts, e.scorePolicy as string) })) };
    });
  }

  /** One attempt with the answer key, the answers, marks and the event log. */
  attempt(access: AccessContext, id: string, attemptId: string) {
    return this.db.tx(access, async (tx) => {
      const e = await this.viewIn(tx, id);
      if (!(await this.canManage(tx, access, e, e.batchId as string)) && !this.canView(access, targetOf(e))) throw notFound('Online exam');
      await tx.query('select onl.expire_visible($1)', [id]);
      const a = (
        await tx.query(
          `select a.id, a.attempt_no as "attemptNo", a.status, a.started_at as "startedAt", a.deadline_at as "deadlineAt", a.submitted_at as "submittedAt",
                  a.auto_submitted as "autoSubmitted", a.is_late as "isLate", a.auto_marks::float8 as "autoMarks", a.manual_marks::float8 as "manualMarks",
                  a.total_marks::float8 as "totalMarks", a.pending_manual as "pendingManual", en.enrolment_no as "enrolmentNo",
                  concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName"
             from onl.attempts a join stu.enrolments en on en.id = a.enrolment_id join stu.students st on st.id = en.student_id
            where a.id = $1 and a.exam_id = $2`,
          [attemptId, id],
        )
      ).rows[0];
      if (!a) throw notFound('Attempt');
      const questions = (
        await tx.query(
          `select q.id, aq.position, aq.section_no as "section", aq.version, q.type, q.body, q.image_file_id is not null as "hasImage", q.image_alt as "imageAlt", q.options, q.answer, q.marks::float8 as marks, q.negative_marks::float8 as "negativeMarks",
                  q.explanation, aq.option_order as "optionOrder", aq.response, aq.auto_marks::float8 as "autoMarks", aq.manual_marks::float8 as "manualMarks",
                  aq.feedback, eu.display_name as "evaluatedBy", aq.evaluated_at as "evaluatedAt", ca.counted as counts
             from onl.attempt_questions aq join qbk.questions q on q.id = aq.question_id left join iam.users eu on eu.id = aq.evaluated_by
             join onl.counted_answers($1) ca on ca.question_id = aq.question_id
            where aq.attempt_id = $1 order by aq.position`,
          [attemptId],
        )
      ).rows;
      const events = (
        await tx.query(`select kind, at, ip, detail from onl.events where attempt_id = $1 and kind <> 'autosave' order by at`, [attemptId])
      ).rows;
      const saves = Number((await tx.query(`select count(*) from onl.events where attempt_id = $1 and kind = 'autosave'`, [attemptId])).rows[0].count);
      const sections = (await tx.query('select sections from onl.exams where id = $1', [id])).rows[0].sections;
      return { ...a, sections, questions, events, autosaves: saves };
    });
  }

  markAnswer(access: AccessContext, id: string, attemptId: string, questionId: string, input: { marks: number | null; feedback: string | null }) {
    return this.db.tx(access, async (tx) => {
      const e = await this.managed(tx, access, id);
      if (e.resultsReleasedAt) throw conflict('Results are released; marks can no longer change');
      const { rowCount } = await tx.query(
        `update onl.attempt_questions aq set manual_marks = $3::numeric, feedback = $4
           from onl.attempts a where a.id = aq.attempt_id and a.exam_id = $5 and aq.attempt_id = $1 and aq.question_id = $2`,
        [attemptId, questionId, input.marks === null ? null : String(input.marks), input.feedback, id],
      );
      if (!rowCount) throw notFound('Answer');
      return (
        await tx.query(
          `select total_marks::float8 as "totalMarks", pending_manual as "pendingManual", auto_marks::float8 as "autoMarks", manual_marks::float8 as "manualMarks"
             from onl.attempts where id = $1`,
          [attemptId],
        )
      ).rows[0];
    });
  }

  /**
   * Puts each student's counted score into the component's mark sheet (absent when they made no
   * attempt). The sheet then follows the usual submit, review and approval chain.
   */
  async sendToMarks(access: AccessContext, id: string) {
    const { batchId, componentId, marks, title } = await this.db.tx(access, async (tx) => {
      const e = await this.managed(tx, access, id);
      if (e.status !== 'closed') throw conflict('Close the exam before sending its marks');
      await this.assertMarked(tx, id);
      const roster = await this.attemptsIn(tx, id, e.scorePolicy as string);
      return {
        batchId: e.batchId as string,
        componentId: e.componentId as string,
        title: e.title as string,
        marks: roster.map((r) =>
          r.counted === null
            ? { enrolmentId: r.enrolmentId, attendance: 'absent' as const }
            : { enrolmentId: r.enrolmentId, attendance: 'present' as const, marks: r.counted },
        ),
      };
    });
    const sheet = (await this.exams.openSheet(access, { componentId, batchId })) as { id: string };
    await this.exams.putMarks(access, sheet.id, { marks }, `From the online exam "${title}"`);
    return { sheetId: sheet.id, students: marks.length };
  }

  // ------------------------------------------------------------ the student's side

  myExams(access: AccessContext, enrolmentId: string) {
    return this.mine(access, 'Enrolment', async (tx) => ({ data: (await tx.query('select portal.my_exams($1) as x', [enrolmentId])).rows[0].x }));
  }

  myExam(access: AccessContext, enrolmentId: string, examId: string) {
    return this.mine(access, 'Exam', async (tx) => (await tx.query('select portal.my_exam($1, $2) as x', [enrolmentId, examId])).rows[0].x);
  }

  /** Starts or resumes an attempt; resuming elsewhere may need the invigilator's code (a wrong one is still recorded). */
  async start(access: AccessContext, enrolmentId: string, examId: string, resumeCode?: string) {
    const out = await this.mine(access, 'Exam', async (tx) =>
      (await tx.query('select portal.start_attempt($1, $2, $3, $4, $5) as x', [
        enrolmentId, examId, access.sessionId, access.ip, resumeCode ? codeHash(examId, enrolmentId, resumeCode) : null,
      ])).rows[0].x,
    );
    if (out.refused === 'code_required') throw resumeCodeNeeded();
    if (out.refused === 'code_wrong') throw new Problem(409, 'resume-code-wrong', 'Wrong resume code', 'That code is wrong or has expired. Ask your invigilator for a new one.');
    return { attemptId: out.attemptId as string };
  }

  myAttempt(access: AccessContext, enrolmentId: string, attemptId: string) {
    return this.mine(access, 'Attempt', async (tx) => {
      await tx.query('select portal.check_attempt_device($1, $2, $3)', [enrolmentId, attemptId, access.sessionId]);
      return (await tx.query('select portal.my_attempt($1, $2) as x', [enrolmentId, attemptId])).rows[0].x;
    });
  }

  /** A six-digit code that lets the student continue this attempt on another device, once, within 15 minutes. */
  issueResumeCode(access: AccessContext, id: string, attemptId: string) {
    return this.db.tx(access, async (tx) => {
      await this.managed(tx, access, id);
      const a = (await tx.query('select enrolment_id as "enrolmentId" from onl.attempts where id = $1 and exam_id = $2', [attemptId, id])).rows[0];
      if (!a) throw notFound('Attempt');
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const expiresAt = (await tx.query('select onl.issue_resume_code($1, $2) as t', [attemptId, codeHash(id, a.enrolmentId, code)])).rows[0].t;
      return { code, expiresAt };
    });
  }

  /** The picture of a question in the student's own attempt. */
  myImage(access: AccessContext, enrolmentId: string, attemptId: string, questionId: string) {
    return this.mine(access, 'Image', async (tx) => {
      const f = (
        await tx.query('select storage_key as "key", media_type as "mediaType" from portal.my_question_image($1, $2, $3)', [enrolmentId, attemptId, questionId])
      ).rows[0];
      return { mediaType: f.mediaType as string, content: await this.store.read(f.key) };
    });
  }

  async save(access: AccessContext, enrolmentId: string, attemptId: string, answers: S.AnswersPut) {
    const out = await this.mine(access, 'Attempt', async (tx) =>
      (await tx.query('select portal.save_answers($1, $2, $3::jsonb, $4, $5) as x', [
        enrolmentId, attemptId, JSON.stringify(answers.answers.map((a) => ({ ...a, response: a.response ?? null }))), access.sessionId, access.ip,
      ])).rows[0].x,
    );
    // The attempt was submitted automatically (time up); that has been saved, so now say so.
    if (out.closed) throw conflict('The time for this attempt is over; it was submitted with the answers saved before');
    return out;
  }

  event(access: AccessContext, enrolmentId: string, attemptId: string, kind: string) {
    return this.mine(access, 'Attempt', async (tx) => {
      await tx.query('select portal.log_exam_event($1, $2, $3, $4, $5)', [enrolmentId, attemptId, kind, access.sessionId, access.ip]);
      return { ok: true };
    });
  }

  submit(access: AccessContext, enrolmentId: string, attemptId: string) {
    return this.mine(access, 'Attempt', async (tx) => {
      await tx.query('select portal.submit_attempt($1, $2, $3, $4)', [enrolmentId, attemptId, access.sessionId, access.ip]);
      return (await tx.query('select portal.my_attempt($1, $2) as x', [enrolmentId, attemptId])).rows[0].x;
    });
  }

  // ------------------------------------------------------------ helpers

  private canView(access: AccessContext, t: Target) {
    return access.has('exm.scheme.view', t);
  }

  private async canManage(tx: Tx, access: AccessContext, r: Record<string, unknown>, batchId: string) {
    const t = targetOf(r);
    if (access.has('exm.marks.enter_any', t)) return true;
    if (!access.has('exm.marks.enter_own', t)) return false;
    if (r.evaluatorUserId === access.user.id) return true;
    const { rows } = await tx.query(
      `select 1 from tt.teaching_assignments where subject_id = $1 and batch_id = $2 and faculty_user_id = $3 and status = 'active' limit 1`,
      [r.subjectId, batchId, access.user.id],
    );
    return !!rows[0];
  }

  private async managed(tx: Tx, access: AccessContext, id: string) {
    const e = await this.viewIn(tx, id);
    if (!(await this.canManage(tx, access, e, e.batchId as string))) {
      if (!this.canView(access, targetOf(e))) throw notFound('Online exam');
      throw forbidden('You do not teach or evaluate this subject for this batch');
    }
    return e;
  }

  private async transition(access: AccessContext, id: string, version: number, from: string, set: { status: string }) {
    return this.db.tx(access, async (tx) => {
      const e = await this.managed(tx, access, id);
      if (e.status !== from) throw conflict(`The exam is ${e.status}`);
      await this.setIn(tx, id, version, {}, `status = '${set.status}'`);
      return this.viewIn(tx, id);
    });
  }

  private async setIn(tx: Tx, id: string, version: number, input: S.ExamUpdate, extra?: string) {
    const entries = Object.entries(input).filter(([, v]) => v !== undefined);
    const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 3}${CASTS[k] ?? ''}`);
    if (extra) sets.push(extra);
    if (!sets.length) return;
    const { rowCount } = await tx.query(`update onl.exams set ${sets.join(', ')} where id = $1 and version = $2`, [
      id, version, ...entries.map(([k, v]) => (k === 'paper' || k === 'sections' ? JSON.stringify(v) : v)),
    ]);
    if (!rowCount) throw precondition();
  }

  private async assertMarked(tx: Tx, id: string) {
    const pending = Number(
      (await tx.query(`select coalesce(sum(pending_manual), 0) as n from onl.attempts where exam_id = $1 and status = 'submitted'`, [id])).rows[0].n,
    );
    if (pending) throw conflict(`${pending} answer${pending === 1 ? '' : 's'} still need marking`);
  }

  private async attemptsIn(tx: Tx, id: string, policy: string) {
    const { rows } = await tx.query(
      `select en.id as "enrolmentId",
              coalesce((select json_agg(json_build_object('attemptNo', a.attempt_no, 'status', a.status, 'totalMarks', a.total_marks::float8) order by a.attempt_no)
                          from onl.attempts a where a.exam_id = $1 and a.enrolment_id = en.id), '[]') as attempts
         from onl.exams e join stu.enrolments en on en.batch_id = e.batch_id
        where e.id = $1 and en.status in ('admitted', 'active')
          and acad.takes(en.id, (select s.subject_id from exm.scheme_components c join exm.schemes s on s.id = c.scheme_id where c.id = e.component_id))`,
      [id],
    );
    return rows.map((r) => ({ enrolmentId: r.enrolmentId as string, counted: counted(r.attempts, policy) }));
  }

  private async paperDetail(tx: Tx, e: Row) {
    const paper = e.paper as (({ questionId: string } | { draw: { count: number; marks: number; difficulty?: string | null; unitId?: string | null } }) & { section?: number })[];
    const sections = (e.sections ?? []) as { title: string; instructions: string; answerAny: number | null }[];
    const ids = paper.flatMap((p) => ('questionId' in p ? [p.questionId] : []));
    const qs = ids.length
      ? (
          await tx.query(
            `select id, type, body, marks::float8 as marks, negative_marks::float8 as "negativeMarks", difficulty, status from qbk.questions where id = any ($1::uuid[])`,
            [ids],
          )
        ).rows
      : [];
    const out: Record<string, any>[] = [];
    for (const p of paper) {
      if ('questionId' in p) {
        out.push({ kind: 'fixed', section: p.section ?? null, question: qs.find((q) => q.id === p.questionId) ?? null });
      } else {
        const available = Number(
          (
            await tx.query(
              `select count(*) from qbk.questions where subject_id = $1 and status = 'approved' and marks = $2::numeric
                 and ($3::qbk.difficulty is null or difficulty = $3::qbk.difficulty) and ($4::uuid is null or unit_id = $4::uuid)`,
              [e.subjectId, String(p.draw.marks), p.draw.difficulty ?? null, p.draw.unitId ?? null],
            )
          ).rows[0].count,
        );
        out.push({ kind: 'draw', section: p.section ?? null, ...p.draw, available });
      }
    }
    const count = (p: Record<string, any>) => (p.kind === 'fixed' ? 1 : Number(p.count));
    const each = (p: Record<string, any>) => Number(p.kind === 'fixed' ? (p.question?.marks ?? 0) : p.marks);
    const worth = (items: Record<string, any>[]) => items.reduce((s, p) => s + count(p) * each(p), 0);
    // A section where students answer any N counts N questions (of equal marks, which publishing checks).
    const summary = sections.map((s, i) => {
      const items = out.filter((p) => p.section === i + 1);
      const questions = items.reduce((n, p) => n + count(p), 0);
      const marks = s.answerAny && items.length ? s.answerAny * Math.max(...items.map(each)) : worth(items);
      return { ...s, questions, marks: Math.round(marks * 100) / 100 };
    });
    const total = sections.length ? summary.reduce((t, s) => t + s.marks, 0) : worth(out);
    return { items: out, sections: summary, totalMarks: Math.round(total * 100) / 100 };
  }

  private async batch(tx: Tx, id: string): Promise<{ target: Target; programmeVersionId: string }> {
    const { rows } = await tx.query(
      `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId", b.programme_version_id as "programmeVersionId"
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id where b.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Batch');
    return { target: targetOf(rows[0]), programmeVersionId: rows[0].programmeVersionId };
  }

  private async viewIn(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${VIEW} where e.id = $1`, [id]);
    if (!rows[0]) throw notFound('Online exam');
    return rows[0] as Row;
  }

  private mine<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('question') ? 'Question' : what);
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        if (code === '55000' && msg.startsWith('this attempt is open on another device')) throw resumeCodeNeeded();
        throw e;
      }
    });
  }
}

/** The score that counts: the best or the last submitted attempt's total (null if none, or not all marked). */
/** Codes are kept only as a hash tied to the exam and the student. */
const codeHash = (examId: string, enrolmentId: string, code: string) => createHash('sha256').update(`${examId}:${enrolmentId}:${code}`).digest('hex');
const resumeCodeNeeded = () =>
  new Problem(409, 'resume-code-required', 'Resume code needed', 'This attempt is open on another device or sign-in. Ask your invigilator for a resume code to continue here.');

function counted(attempts: { status: string; totalMarks: number | null; attemptNo: number }[], policy: string): number | null {
  const done = attempts.filter((a) => a.status === 'submitted' && a.totalMarks !== null);
  if (!done.length) return null;
  if (policy === 'last') return done[done.length - 1].totalMarks;
  return Math.max(...done.map((a) => a.totalMarks as number));
}
