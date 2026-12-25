import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { Mailer } from '../auth/mailer';
import { targetOf } from '../acad/acad.service';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, unprocessable } from '../common/problem';
import { TimetableService } from '../tt/timetable.service';
import { add, type AttendanceRules, classify, percent, standing, type Tally, ZERO } from './calc';
import type * as S from './attendance.schemas';

export const STATUS_CODES: TableDef = {
  table: 'att.status_codes',
  fields: { groupId: 'group_id', code: 'code', label: 'label', kind: 'kind', sortOrder: 'sort_order', status: 'status' },
};
const CORRECTIONS: TableDef = {
  table: 'att.corrections',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', lectureId: 'lecture_id', enrolmentId: 'enrolment_id',
    fromStatusCodeId: 'from_status_code_id', toStatusCodeId: 'to_status_code_id', reason: 'reason', status: 'status',
    requestedBy: 'requested_by', requestedAt: 'requested_at', decidedBy: 'decided_by', decidedAt: 'decided_at', decisionNote: 'decision_note',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };
const LIVE = ['admitted', 'active'];

/** One checked row of the attendance import (AT-v1). */
export interface ImportedMark {
  lectureId: string;
  enrolmentId: string;
  statusCodeId: string;
  /** How the lecture takes marks, as checked: on the register, completing it, or as a correction request. */
  mode: 'mark' | 'complete' | 'correction';
  reason: string | null;
  topicCovered: string | null;
}

const tallyOf = (r: { conducted: number; present: number; excused: number }): Tally => ({
  conducted: Number(r.conducted), present: Number(r.present), excused: Number(r.excused),
});

@Injectable()
export class AttendanceService {
  constructor(
    private readonly db: DbService,
    private readonly tt: TimetableService,
    private readonly mailer: Mailer,
  ) {}

  // ------------------------------------------------------------ status codes (ATT-01)

  listStatusCodes(access: AccessContext, q: { groupId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      const page = await listRows<Row>(tx, STATUS_CODES, f, q);
      return { ...page, data: page.data.sort((a, b) => (a.sortOrder as number) - (b.sortOrder as number)) };
    });
  }

  createStatusCode(access: AccessContext, input: S.StatusCodeCreate) {
    access.assert('att.settings.manage', { groupId: input.groupId });
    return this.db.tx(access, (tx) => insertRow<Row>(tx, STATUS_CODES, input, access.user.id));
  }

  updateStatusCode(access: AccessContext, id: string, version: number, input: S.StatusCodeUpdate) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, STATUS_CODES, id, 'Attendance status');
      access.assert('att.settings.manage', { groupId: row.groupId as string });
      return updateRow<Row>(tx, STATUS_CODES, id, version, input, 'Attendance status');
    });
  }

  // ------------------------------------------------------------ settings (ATT-02, ATT-04)

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!access.has('att.settings.manage', { groupId, institutionId }) && !access.has('tt.timetable.view', { groupId, institutionId })) {
        throw forbidden('Missing permission att.settings.manage for this scope');
      }
      return {
        institutionId,
        ...((await this.settings(tx, institutionId)) ?? { markingWindowHours: null, warningMarginPercent: null, correctionWorkflowId: null, correctionWorkflowName: null }),
      };
    });
  }

  putSettings(access: AccessContext, institutionId: string, input: S.SettingsPut) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('att.settings.manage', { groupId, institutionId });
      if (input.correctionWorkflowId) {
        const wf = (await tx.query('select active from wfl.workflows where id = $1 and institution_id = $2', [input.correctionWorkflowId, institutionId])).rows[0];
        if (!wf) throw unprocessable('Choose a workflow of this institution', [{ path: 'correctionWorkflowId', message: 'not a workflow of this institution' }]);
        if (!wf.active) throw unprocessable('This workflow is inactive', [{ path: 'correctionWorkflowId', message: 'inactive' }]);
      }
      const keep = input.correctionWorkflowId === undefined;
      await tx.query(
        `insert into att.settings (group_id, institution_id, marking_window_hours, warning_margin_percent, correction_workflow_id, created_by, updated_by)
         values ($1, $2, $3, $4, $6, $5, $5)
         on conflict (institution_id) do update set marking_window_hours = excluded.marking_window_hours,
           warning_margin_percent = excluded.warning_margin_percent,
           correction_workflow_id = case when $7 then att.settings.correction_workflow_id else excluded.correction_workflow_id end`,
        [groupId, institutionId, input.markingWindowHours, input.warningMarginPercent, access.user.id, keep ? null : input.correctionWorkflowId, keep],
      );
      return { institutionId, ...(await this.settings(tx, institutionId)) };
    });
  }

  // ------------------------------------------------------------ the register

  /** The class list for a lecture with each student's mark, the status codes and the window. */
  register(access: AccessContext, lectureId: string) {
    return this.db.tx(access, (tx) => this.registerIn(tx, access, lectureId));
  }

  private async registerIn(tx: Tx, access: AccessContext, lectureId: string) {
    {
      const l = await this.tt.lectureView(tx, lectureId);
      const t = targetOf(l);
      if (!(access.has('att.report.view', t) || access.has('att.correction.approve', t))) this.tt.assertTeaches(access, l);
      const roster = (
        await tx.query(
          `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", d.code as "divisionCode",
                  concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name,
                  m.status_code_id as "statusCodeId", m.source, m.marked_at as "markedAt"
             from stu.enrolments e
             join stu.students s on s.id = e.student_id
             left join acad.divisions d on d.id = e.division_id
             left join att.marks m on m.enrolment_id = e.id and m.lecture_id = $1
            where e.batch_id = $2 and ($3::uuid is null or e.division_id = $3)
              and ((e.status = any ($4::stu.enrolment_status[]) and acad.takes(e.id, $5)) or m.id is not null)
            order by e.enrolment_no`,
          [lectureId, l.batchId, l.divisionId, LIVE, l.subjectId],
        )
      ).rows;
      const codes = (
        await tx.query(
          `select id, code, label, kind from att.status_codes where group_id = $1 and status = 'active' order by sort_order, code`,
          [l.groupId],
        )
      ).rows;
      const w = (
        await tx.query(
          `select s.marking_window_hours as hours,
                  tt.local_ts($1, $2::date, $3::time) + make_interval(hours => s.marking_window_hours) as "closesAt",
                  tt.local_ts($1, $2::date, $4::time) <= now() as started
             from (select $1::uuid as institution_id) x left join att.settings s on s.institution_id = x.institution_id`,
          [l.institutionId, l.lectureDate, l.endTime, l.startTime],
        )
      ).rows[0];
      const pending = (
        await tx.query(`select enrolment_id as "enrolmentId", to_status_code_id as "toStatusCodeId" from att.corrections where lecture_id = $1 and status = 'pending'`, [
          lectureId,
        ])
      ).rows;
      return {
        lecture: l,
        statusCodes: codes,
        roster,
        window: {
          hours: w.hours,
          closesAt: w.closesAt,
          started: w.started,
          open: w.hours !== null && w.started && new Date(w.closesAt) >= new Date(),
        },
        pendingCorrections: pending,
        canMark: this.canMark(access, l),
      };
    }
  }

  /**
   * Marks (or re-marks within the window) the whole class. When the lecture is still scheduled
   * this also completes it, which needs the topic covered and a mark for every student.
   */
  mark(access: AccessContext, lectureId: string, input: S.MarkAttendance) {
    return this.db.tx(access, async (tx) => {
      await this.markIn(tx, access, lectureId, input);
      return this.registerIn(tx, access, lectureId);
    });
  }

  private async markIn(tx: Tx, access: AccessContext, lectureId: string, input: S.MarkAttendance) {
    {
      const l = await this.tt.lectureView(tx, lectureId);
      this.tt.assertTeaches(access, l);
      if (l.status === 'cancelled') throw conflict('The lecture was cancelled');
      const completing = l.status === 'scheduled';
      if (input.planItemId) {
        const item = await this.tt.planItem(tx, l.assignmentId as string, input.planItemId);
        input = { ...input, topicCovered: input.topicCovered ?? item.title, topicId: input.topicId !== undefined ? input.topicId : (item.topicId ?? undefined) };
      }
      if (completing && !input.topicCovered) {
        throw unprocessable('Give the topic covered', [{ path: 'topicCovered', message: 'required when completing the lecture' }]);
      }
      if (input.topicId) await this.tt.checkTopic(tx, l.subjectId as string, input.topicId);
      if (completing) {
        const { rows } = await tx.query(
          `select e.id from stu.enrolments e where e.batch_id = $1 and ($2::uuid is null or e.division_id = $2)
              and e.status = any ($3::stu.enrolment_status[]) and acad.takes(e.id, $4)`,
          [l.batchId, l.divisionId, LIVE, l.subjectId],
        );
        const given = new Set(input.marks.map((m) => m.enrolmentId));
        const missing = rows.filter((r) => !given.has(r.id)).length;
        if (missing) throw unprocessable('Mark every student', [{ path: 'marks', message: `${missing} student(s) on the class list have no mark` }]);
      }
      for (const m of input.marks) {
        await tx.query(
          `insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id, source, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $7)
           on conflict (lecture_id, enrolment_id) do update set status_code_id = excluded.status_code_id, source = excluded.source
            where att.marks.status_code_id is distinct from excluded.status_code_id`,
          [l.groupId, l.institutionId, lectureId, m.enrolmentId, m.statusCodeId, input.source, access.user.id],
        );
      }
      if (completing || input.topicCovered || input.topicId !== undefined || input.planItemId !== undefined) {
        await tx.query(
          `update tt.lectures set status = 'completed', topic_covered = coalesce($2, topic_covered),
                  topic_id = case when $4 then $3::uuid else topic_id end,
                  plan_item_id = case when $6 then $5::uuid else plan_item_id end
            where id = $1`,
          [lectureId, input.topicCovered ?? null, input.topicId ?? null, input.topicId !== undefined, input.planItemId ?? null, input.planItemId !== undefined],
        );
      }
    }
  }

  // ------------------------------------------------------------ corrections (ATT-02)

  listCorrections(access: AccessContext, q: { institutionId?: string; status?: string; mine?: string } & ListQuery) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `c.institution_id = ${p}`, q.institutionId);
      f.add((p) => `c.status = ${p}::att.correction_status`, q.status);
      f.add((p) => `c.requested_by = ${p}`, q.mine === 'true' ? access.user.id : undefined);
      if (q.cursor) f.add((p) => `c.id > ${p}`, q.cursor);
      f.params.push(q.limit + 1);
      const { rows } = await tx.query(
        `select c.id, c.version, c.status, c.reason, c.requested_at as "requestedAt", c.decided_at as "decidedAt", c.decision_note as "decisionNote",
                c.requested_by as "requestedBy", ru.display_name as "requestedByName", du.display_name as "decidedByName",
                c.lecture_id as "lectureId", l.lecture_no as "lectureNo", l.lecture_date as "lectureDate", sub.code as "subjectCode",
                c.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo",
                concat_ws(' ', s.first_name, s.middle_name, s.last_name) as "studentName",
                fc.code as "fromCode", tc.code as "toCode",
                c.group_id as "groupId", c.institution_id as "institutionId", p.department_id as "departmentId",
                c.workflow_request_id as "workflowRequestId", wq.status as "workflowStatus",
                case when wq.status = 'in_progress' then wq.steps -> (wq.current_seq - 1) ->> 'name' end as "workflowStep"
           from att.corrections c
           left join wfl.requests wq on wq.id = c.workflow_request_id
           join tt.lectures l on l.id = c.lecture_id
           join acad.subjects sub on sub.id = l.subject_id
           join acad.batches b on b.id = l.batch_id
           join acad.programme_versions v on v.id = b.programme_version_id
           join acad.programmes p on p.id = v.programme_id
           join stu.enrolments e on e.id = c.enrolment_id
           join stu.students s on s.id = e.student_id
           left join att.status_codes fc on fc.id = c.from_status_code_id
           join att.status_codes tc on tc.id = c.to_status_code_id
           join iam.users ru on ru.id = c.requested_by
           left join iam.users du on du.id = c.decided_by
          ${f.where.length ? `where ${f.where.join(' and ')}` : ''}
          order by c.id limit $${f.params.length}`,
        f.params,
      );
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      return {
        data: page
          .filter((r) => r.requestedBy === access.user.id || access.has('att.correction.approve', targetOf(r)))
          .map((r) => ({
            ...r,
            canDecide:
              r.status === 'pending' && r.workflowStatus !== 'in_progress' && r.requestedBy !== access.user.id && access.has('att.correction.approve', targetOf(r)),
          })),
        nextCursor: more ? page[page.length - 1].id : null,
      };
    });
  }

  requestCorrection(access: AccessContext, input: S.CorrectionCreate) {
    return this.db.tx(access, (tx) => this.requestCorrectionIn(tx, access, input));
  }

  private async requestCorrectionIn(tx: Tx, access: AccessContext, input: S.CorrectionCreate) {
    {
      const l = await this.tt.lectureView(tx, input.lectureId);
      const t = targetOf(l);
      if (!access.has('att.mark.any', t)) {
        if (l.facultyUserId !== access.user.id) throw forbidden('Only the lecture’s faculty member can request a correction');
        access.assert('att.correction.request', t);
      }
      if (l.status !== 'completed') throw conflict('Attendance can only be corrected for a completed lecture');
      const open = (
        await tx.query(
          `select tt.local_ts($1, $2::date, $3::time) + make_interval(hours => s.marking_window_hours) >= now() as open
             from att.settings s where s.institution_id = $1`,
          [l.institutionId, l.lectureDate, l.endTime],
        )
      ).rows[0]?.open;
      if (open) throw conflict('The marking window is still open; change the mark on the register instead');
      const current = (
        await tx.query('select status_code_id from att.marks where lecture_id = $1 and enrolment_id = $2', [input.lectureId, input.enrolmentId])
      ).rows[0];
      const enrolment = (
        await tx.query('select batch_id, division_id from stu.enrolments where id = $1', [input.enrolmentId])
      ).rows[0];
      if (!enrolment || enrolment.batch_id !== l.batchId || (l.divisionId && enrolment.division_id !== l.divisionId)) {
        throw unprocessable('Not in this class', [{ path: 'enrolmentId', message: 'the student is not in this lecture’s class' }]);
      }
      if (current?.status_code_id === input.toStatusCodeId) throw conflict('The student already has that mark');
      const pending = await tx.query(`select 1 from att.corrections where lecture_id = $1 and enrolment_id = $2 and status = 'pending'`, [
        input.lectureId,
        input.enrolmentId,
      ]);
      if (pending.rows[0]) throw conflict('A correction for this student and lecture is already waiting for a decision');
      return insertRow<Row>(
        tx,
        CORRECTIONS,
        {
          groupId: l.groupId, institutionId: l.institutionId, lectureId: input.lectureId, enrolmentId: input.enrolmentId,
          fromStatusCodeId: current?.status_code_id ?? null, toStatusCodeId: input.toStatusCodeId, reason: input.reason,
          requestedBy: access.user.id,
        },
        access.user.id,
      );
    }
  }

  decideCorrection(access: AccessContext, id: string, version: number, decision: 'approve' | 'reject', note?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const c = await getRow<Row>(tx, CORRECTIONS, id, 'Correction request');
        const l = await this.tt.lectureView(tx, c.lectureId as string);
        access.assert('att.correction.approve', targetOf(l));
        if (c.requestedBy === access.user.id) throw forbidden('You cannot decide your own correction request');
        const wf = (await tx.query('select q.status from att.corrections c join wfl.requests q on q.id = c.workflow_request_id where c.id = $1', [id])).rows[0];
        if (wf?.status === 'in_progress') throw conflict('This correction is in an approval workflow; it is decided in Approvals');
        const row = await updateRow<Row>(
          tx,
          CORRECTIONS,
          id,
          version,
          { status: decision === 'approve' ? 'approved' : 'rejected', decisionNote: note ?? null },
          'Correction request',
        );
        if (decision === 'approve') {
          await tx.query("select set_config('app.att_correction', 'on', true)");
          await tx.query(
            `insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id, source, created_by, updated_by)
             values ($1, $2, $3, $4, $5, 'manual', $6, $6)
             on conflict (lecture_id, enrolment_id) do update set status_code_id = excluded.status_code_id`,
            [l.groupId, l.institutionId, c.lectureId, c.enrolmentId, c.toStatusCodeId, access.user.id],
          );
          await tx.query("select set_config('app.att_correction', '', true)");
        }
        return row;
      },
      { reason: note || `Attendance correction ${decision === 'approve' ? 'approved' : 'rejected'}` },
    );
  }

  // ------------------------------------------------------------ percentages (ATT-03) and defaulters (ATT-04)

  summary(access: AccessContext, q: { termId?: string; batchId?: string; divisionId?: string; assignmentId?: string }) {
    return this.db.tx(access, (tx) => this.summarise(tx, access, q));
  }

  defaulters(access: AccessContext, q: { termId: string; batchId: string; divisionId?: string; threshold?: number }) {
    return this.db.tx(access, async (tx) => {
      const s = await this.summarise(tx, access, q, 'att.report.view');
      const students = s.students.filter((st) =>
        q.threshold !== undefined
          ? st.basisPercent !== null && st.basisPercent < q.threshold
          : st.standing === 'needs_condonation' || st.standing === 'not_eligible',
      );
      return { ...s, threshold: q.threshold ?? null, students };
    });
  }

  /** Emails students (and their primary guardian) whose attendance is below minimum + margin. */
  sendAlerts(access: AccessContext, q: { termId: string; batchId: string; divisionId?: string }) {
    return this.db.tx(access, async (tx) => {
      const s = await this.summarise(tx, access, q, 'att.alert.send');
      const settings = await this.settings(tx, s.institutionId);
      if (!settings) throw conflict('Set the attendance settings for this institution first');
      let alerted = 0;
      let messages = 0;
      for (const st of s.students) {
        const threshold = st.minimumPercent + settings.warningMarginPercent;
        if (st.basisPercent === null || st.basisPercent >= threshold) continue;
        const to = (
          await tx.query(
            `select s.email from stu.enrolments e join stu.students s on s.id = e.student_id where e.id = $1 and s.email is not null
             union select g.email from stu.enrolments e join stu.guardians g on g.student_id = e.student_id
              where e.id = $1 and g.is_primary and g.email is not null`,
            [st.enrolmentId],
          )
        ).rows.map((r) => r.email as string);
        for (const email of to) {
          await this.mailer.send({
            to: email,
            template: 'attendance_shortage',
            data: { name: st.name, percent: String(st.basisPercent), minimum: String(st.minimumPercent), term: s.term.label, enrolmentNo: st.enrolmentNo },
          });
        }
        await tx.query(
          `insert into att.alerts (group_id, institution_id, enrolment_id, term_id, percent, threshold, recipients, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [s.groupId, s.institutionId, st.enrolmentId, q.termId, st.basisPercent, threshold, to.length, access.user.id],
        );
        alerted++;
        messages += to.length;
      }
      return { alerted, messages };
    });
  }

  /** One student's attendance by term and subject, for the student record. */
  enrolmentAttendance(access: AccessContext, enrolmentId: string) {
    return this.db.tx(access, async (tx) => {
      const e = (
        await tx.query(
          `select e.id, e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId",
                  rv.rules -> 'attendance' as rules
             from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id
             join acad.programmes p on p.id = v.programme_id join acad.regulation_versions rv on rv.id = e.regulation_version_id
            where e.id = $1`,
          [enrolmentId],
        )
      ).rows[0];
      if (!e) throw notFound('Enrolment');
      const t = targetOf(e);
      if (!access.has('att.report.view', t) && !access.has('stu.student.view', t)) throw notFound('Enrolment');
      const rules = e.rules as AttendanceRules;
      const rows = (
        await tx.query(
          `select l.term_id as "termId", t.label as "termLabel", t.start_date as "startDate", l.subject_id as "subjectId", sub.code as "subjectCode",
                  sub.name as "subjectName", count(*)::int as conducted,
                  count(*) filter (where sc.kind = 'present')::int as present, count(*) filter (where sc.kind = 'excused')::int as excused
             from att.marks m join tt.lectures l on l.id = m.lecture_id and l.status <> 'cancelled'
             join att.status_codes sc on sc.id = m.status_code_id
             join acad.academic_terms t on t.id = l.term_id join acad.subjects sub on sub.id = l.subject_id
            where m.enrolment_id = $1
            group by 1, 2, 3, 4, 5, 6 order by 3, 5`,
          [enrolmentId],
        )
      ).rows;
      const terms = new Map<string, { termId: string; termLabel: string; subjects: unknown[]; total: Tally }>();
      let cumulative = ZERO;
      for (const r of rows) {
        const tally = tallyOf(r);
        const term = terms.get(r.termId) ?? { termId: r.termId as string, termLabel: r.termLabel as string, subjects: [] as unknown[], total: ZERO };
        const p = percent(tally, rules);
        term.subjects.push({ subjectId: r.subjectId, subjectCode: r.subjectCode, subjectName: r.subjectName, ...tally, percent: p, status: classify(p, rules) });
        term.total = add(term.total, tally);
        terms.set(r.termId, term);
        cumulative = add(cumulative, tally);
      }
      const cp = percent(cumulative, rules);
      return {
        rules,
        terms: [...terms.values()].map((x) => ({ ...x, percent: percent(x.total, rules), status: classify(percent(x.total, rules), rules) })),
        cumulative: { ...cumulative, percent: cp, status: classify(cp, rules) },
      };
    });
  }

  // ------------------------------------------------------------ Excel back-entry (AT-v1)

  /**
   * One batch's lectures that the caller can mark and that have started, with how each would take
   * marks now: on the register while its window is open, or as correction requests after it.
   */
  async importContext(tx: Tx, access: AccessContext, batchId: string) {
    const b = (
      await tx.query(
        `select b.id, b.code, b.name, b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
           from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
          where b.id = $1`,
        [batchId],
      )
    ).rows[0];
    if (!b) throw notFound('Batch');
    const target = targetOf(b);
    if (!access.has('att.mark.any', target) && !access.has('att.mark.own', target)) throw forbidden('You cannot mark attendance for this batch');
    const lectures = (
      await tx.query(
        `select l.id, l.lecture_no::text as "lectureNo", l.lecture_date::text as "lectureDate", to_char(l.start_time, 'HH24:MI') as "startTime",
                l.division_id as "divisionId", d.code as "divisionCode", s.code::text as "subjectCode", l.status::text as status, l.faculty_user_id as "facultyUserId",
                l.group_id as "groupId", l.institution_id as "institutionId", $2::uuid as "departmentId",
                (st.marking_window_hours is not null
                   and tt.local_ts(l.institution_id, l.lecture_date, l.end_time) + make_interval(hours => st.marking_window_hours) >= now()) as "windowOpen"
           from tt.lectures l join acad.subjects s on s.id = l.subject_id left join acad.divisions d on d.id = l.division_id
           left join att.settings st on st.institution_id = l.institution_id
          where l.batch_id = $1 and l.status <> 'cancelled' and tt.local_ts(l.institution_id, l.lecture_date, l.start_time) <= now()
          order by l.lecture_date desc, l.start_time desc`,
        [batchId, b.departmentId],
      )
    ).rows.filter((l) => this.canMark(access, l)) as {
      id: string; lectureNo: string; lectureDate: string; startTime: string; divisionId: string | null; divisionCode: string | null; subjectCode: string; status: string; windowOpen: boolean;
    }[];
    const roster = (
      await tx.query(`select id, enrolment_no as "enrolmentNo", division_id as "divisionId", status = any($2::stu.enrolment_status[]) as live from stu.enrolments where batch_id = $1`, [
        batchId,
        LIVE,
      ])
    ).rows as { id: string; enrolmentNo: string; divisionId: string | null; live: boolean }[];
    const ids = lectures.map((l) => l.id);
    const marks = (await tx.query('select lecture_id || $2 || enrolment_id as k, status_code_id as s from att.marks where lecture_id = any($1::uuid[])', [ids, '|'])).rows;
    const pending = (
      await tx.query(`select lecture_id || $2 || enrolment_id as k from att.corrections where lecture_id = any($1::uuid[]) and status = 'pending'`, [ids, '|'])
    ).rows.map((r) => r.k as string);
    const codes = (await tx.query(`select id, code::text as code, label from att.status_codes where group_id = $1 and status = 'active' order by sort_order, code`, [b.groupId]))
      .rows as { id: string; code: string; label: string }[];
    return {
      target: target as { groupId: string; institutionId: string; departmentId?: string | null },
      batch: { code: String(b.code), name: String(b.name) },
      lectures,
      roster,
      marks: new Map(marks.map((m) => [m.k as string, m.s as string])),
      pending: new Set(pending),
      codes,
      canRequest: access.has('att.mark.any', target) || access.has('att.correction.request', target),
    };
  }

  /**
   * Writes checked rows in one transaction, lecture by lecture: marks on the register (completing a
   * lecture with its topic when it was still scheduled) or correction requests once the window has closed.
   */
  importMarks(access: AccessContext, batchId: string, rows: ImportedMark[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, batchId);
      const lectures = new Map(ctx.lectures.map((l) => [l.id, l]));
      const byLecture = new Map<string, ImportedMark[]>();
      for (const r of rows) byLecture.set(r.lectureId, [...(byLecture.get(r.lectureId) ?? []), r]);
      const ids: string[] = [];
      for (const [lectureId, list] of byLecture) {
        const l = lectures.get(lectureId);
        const mode = !l ? null : l.status === 'completed' ? (l.windowOpen ? 'mark' : 'correction') : l.windowOpen ? 'complete' : null;
        if (mode !== list[0].mode) {
          throw conflict(`Lecture ${l?.lectureNo ?? ''} changed after the file was checked (its marking window may have closed); upload the file again`.replace('  ', ' '));
        }
        if (mode === 'correction') {
          for (const r of list) {
            const c = await this.requestCorrectionIn(tx, access, { lectureId, enrolmentId: r.enrolmentId, toStatusCodeId: r.statusCodeId, reason: r.reason! });
            ids.push(c.id as string);
          }
        } else {
          await this.markIn(tx, access, lectureId, {
            source: 'import',
            marks: list.map((r) => ({ enrolmentId: r.enrolmentId, statusCodeId: r.statusCodeId })),
            ...(mode === 'complete' ? { topicCovered: list.find((r) => r.topicCovered)!.topicCovered! } : {}),
          });
          const { rows: made } = await tx.query('select id from att.marks where lecture_id = $1 and enrolment_id = any($2::uuid[])', [lectureId, list.map((r) => r.enrolmentId)]);
          ids.push(...made.map((m) => m.id as string));
        }
      }
      await after(tx, ids);
      return ids;
    });
  }

  // ------------------------------------------------------------ helpers

  private canMark(access: AccessContext, l: Row): boolean {
    const t = targetOf(l);
    return access.has('att.mark.any', t) || (l.facultyUserId === access.user.id && access.has('att.mark.own', t));
  }

  /**
   * Per student: each subject's tally in the term, the term total and the cumulative total over
   * all terms, judged by the student's own regulation version.
   */
  /** A batch's attendance standing for a term, for hall tickets; the caller names the permission it holds. */
  standings(tx: Tx, access: AccessContext, termId: string, batchId: string, permission: string) {
    return this.summarise(tx, access, { termId, batchId }, permission);
  }

  private async summarise(
    tx: Tx,
    access: AccessContext,
    q: { termId?: string; batchId?: string; divisionId?: string; assignmentId?: string },
    permission = 'att.report.view',
  ) {
    let { termId, batchId, divisionId } = q;
    let subjectId: string | undefined;
    if (q.assignmentId) {
      const a = (
        await tx.query(
          `select term_id, batch_id, division_id, subject_id, faculty_user_id from tt.teaching_assignments where id = $1`,
          [q.assignmentId],
        )
      ).rows[0];
      if (!a) throw notFound('Teaching assignment');
      termId = a.term_id;
      batchId = a.batch_id;
      divisionId = a.division_id ?? undefined;
      subjectId = a.subject_id;
    }
    const cls = (
      await tx.query(
        `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId", b.code as "batchCode"
           from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
          where b.id = $1`,
        [batchId],
      )
    ).rows[0];
    if (!cls) throw notFound('Batch');
    const t: Target = targetOf(cls);
    if (!access.has(permission, t)) {
      // A teacher may see the percentages for the class and subject they teach.
      const own =
        q.assignmentId &&
        (await tx.query('select 1 from tt.teaching_assignments where id = $1 and faculty_user_id = $2', [q.assignmentId, access.user.id])).rows[0];
      if (!own || !access.has('att.mark.own', t)) access.assert(permission, t);
    }
    const term = (await tx.query('select id, label, start_date as "startDate", end_date as "endDate" from acad.academic_terms where id = $1', [termId]))
      .rows[0];
    if (!term) throw notFound('Academic term');

    const subjects = (
      await tx.query(
        `select distinct s.id, s.code, s.name from tt.teaching_assignments a join acad.subjects s on s.id = a.subject_id
          where a.term_id = $1 and a.batch_id = $2 and ($3::uuid is null or a.division_id is null or a.division_id = $3)
            and ($4::uuid is null or a.subject_id = $4)
          order by s.code`,
        [termId, batchId, divisionId ?? null, subjectId ?? null],
      )
    ).rows;
    const students = (
      await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", e.student_id as "studentId", d.code as "divisionCode",
                concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name, rv.rules -> 'attendance' as rules
           from stu.enrolments e join stu.students s on s.id = e.student_id
           left join acad.divisions d on d.id = e.division_id
           join acad.regulation_versions rv on rv.id = e.regulation_version_id
          where e.batch_id = $1 and ($2::uuid is null or e.division_id = $2)
            and (e.status = any ($3::stu.enrolment_status[])
                 or exists (select 1 from att.marks m join tt.lectures l on l.id = m.lecture_id where m.enrolment_id = e.id and l.term_id = $4))
            and ($5::uuid is null or acad.takes(e.id, $5)
                 or exists (select 1 from att.marks m join tt.lectures l on l.id = m.lecture_id where m.enrolment_id = e.id and l.subject_id = $5))
          order by e.enrolment_no`,
        [batchId, divisionId ?? null, LIVE, termId, subjectId ?? null],
      )
    ).rows;
    const ids = students.map((s) => s.enrolmentId);
    const termTallies = (
      await tx.query(
        `select m.enrolment_id as "enrolmentId", l.subject_id as "subjectId", count(*)::int as conducted,
                count(*) filter (where sc.kind = 'present')::int as present, count(*) filter (where sc.kind = 'excused')::int as excused
           from att.marks m join tt.lectures l on l.id = m.lecture_id and l.status <> 'cancelled'
           join att.status_codes sc on sc.id = m.status_code_id
          where m.enrolment_id = any ($1::uuid[]) and l.term_id = $2
          group by 1, 2`,
        [ids, termId],
      )
    ).rows;
    const cumulativeTallies = (
      await tx.query(
        `select m.enrolment_id as "enrolmentId", count(*)::int as conducted,
                count(*) filter (where sc.kind = 'present')::int as present, count(*) filter (where sc.kind = 'excused')::int as excused
           from att.marks m join tt.lectures l on l.id = m.lecture_id and l.status <> 'cancelled'
           join att.status_codes sc on sc.id = m.status_code_id
           join acad.academic_terms t on t.id = l.term_id
          where m.enrolment_id = any ($1::uuid[]) and t.start_date <= $2
          group by 1`,
        [ids, term.endDate],
      )
    ).rows;
    const cumulativeBy = new Map(cumulativeTallies.map((r) => [r.enrolmentId, tallyOf(r)]));

    return {
      groupId: cls.groupId as string,
      institutionId: cls.institutionId as string,
      term,
      batchCode: cls.batchCode as string,
      subjects,
      students: students.map((st) => {
        const rules = st.rules as AttendanceRules;
        const bySubject: Record<string, Tally & { percent: number | null; status: string | null }> = {};
        let period = ZERO;
        for (const r of termTallies.filter((x) => x.enrolmentId === st.enrolmentId)) {
          if (subjectId && r.subjectId !== subjectId) continue;
          const tally = tallyOf(r);
          const p = percent(tally, rules);
          bySubject[r.subjectId] = { ...tally, percent: p, status: classify(p, rules) };
          period = add(period, tally);
        }
        const pp = percent(period, rules);
        const cp = subjectId ? pp : percent(cumulativeBy.get(st.enrolmentId) ?? ZERO, rules);
        const judged = subjectId
          ? { status: classify(pp, rules), basisPercent: pp }
          : standing(rules, subjects.map((s) => bySubject[s.id]?.percent ?? null), pp, cp);
        return {
          enrolmentId: st.enrolmentId as string,
          studentId: st.studentId as string,
          enrolmentNo: st.enrolmentNo as string,
          divisionCode: st.divisionCode as string | null,
          name: st.name as string,
          subjects: bySubject,
          period: { ...period, percent: pp },
          cumulativePercent: cp,
          basis: rules.basis,
          minimumPercent: rules.minimumPercent,
          condonationPercent: rules.condonationPercent,
          standing: judged.status,
          basisPercent: judged.basisPercent,
        };
      }),
    };
  }

  private async settings(tx: Tx, institutionId: string) {
    const { rows } = await tx.query(
      `select s.version, s.marking_window_hours as "markingWindowHours", s.warning_margin_percent::float8 as "warningMarginPercent",
              s.correction_workflow_id as "correctionWorkflowId", w.name as "correctionWorkflowName"
         from att.settings s left join wfl.workflows w on w.id = s.correction_workflow_id where s.institution_id = $1`,
      [institutionId],
    );
    return rows[0] as
      | { version: number; markingWindowHours: number; warningMarginPercent: number; correctionWorkflowId: string | null; correctionWorkflowName: string | null }
      | undefined;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }
}
