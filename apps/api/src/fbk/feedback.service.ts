import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, Problem } from '../common/problem';
import { type Table, toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import type * as S from './feedback.schemas';

type Row = Record<string, unknown>;

/** One form from the feedback questions import (FB-v1), with its full list of questions. */
export interface ImportedForm {
  code: string;
  name: string;
  /** Only for a new form. */
  kind: string | null;
  questions: S.Question[];
}

export const LIKERT_5 = [
  { value: 5, label: 'Excellent' },
  { value: 4, label: 'Very good' },
  { value: 3, label: 'Good' },
  { value: 2, label: 'Satisfactory' },
  { value: 1, label: 'Poor' },
];

/** SRS 13.2: the standard lecture form, a starting point that each institution can change. */
const LECTURE_DEFAULT: S.Question[] = [
  ['LF01', 'How well did the teacher explain the topic?'],
  ['LF02', 'How clear was the teaching?'],
  ['LF03', 'How well were practical examples used?'],
  ['LF04', 'How engaging was the lecture?'],
  ['LF05', 'How well did the lecture follow the syllabus?'],
  ['LF06', 'How well were your questions answered?'],
  ['LF07', 'How well was the lecture time used?'],
  ['LF08', 'Your overall rating of this lecture'],
].map(([code, text]) => ({ code, text, type: 'rating' as const, mandatory: true, scale: LIKERT_5 }));
LECTURE_DEFAULT.push({ code: 'LF09', text: 'Anything else you would like to tell the teacher?', type: 'long', mandatory: false });

const FORM = `
  select f.id, f.version, f.group_id as "groupId", f.institution_id as "institutionId", i.name as "institutionName", f.code, f.name, f.kind,
         f.confidential, f.min_responses as "minResponses", f.min_share_pct as "minSharePct",
         (select v.version_no from fbk.versions v where v.form_id = f.id and v.status = 'published') as "publishedVersion",
         (select v.id from fbk.versions v where v.form_id = f.id and v.status = 'draft') as "draftVersionId"
    from fbk.forms f join org.institutions i on i.id = f.institution_id`;

const INSTANCE = `
  select i.id, i.version, i.group_id as "groupId", i.institution_id as "institutionId", p.department_id as "departmentId",
         i.form_id as "formId", f.name as "formName", f.kind, f.confidential, v.version_no as "versionNo", i.title,
         i.lecture_id as "lectureId", l.lecture_no as "lectureNo", i.batch_id as "batchId", b.code as "batchCode",
         i.division_id as "divisionId", d.code as "divisionCode", i.subject_id as "subjectId", sub.code as "subjectCode", sub.name as "subjectName",
         i.faculty_user_id as "facultyUserId", u.display_name as "facultyName", i.opens_at as "opensAt", i.closes_at as "closesAt",
         i.remind_hours as "remindHours"
    from fbk.instances i join fbk.forms f on f.id = i.form_id join fbk.versions v on v.id = i.version_id
    join acad.batches b on b.id = i.batch_id join acad.programme_versions pv on pv.id = b.programme_version_id
    join acad.programmes p on p.id = pv.programme_id
    left join acad.divisions d on d.id = i.division_id left join acad.subjects sub on sub.id = i.subject_id
    left join iam.users u on u.id = i.faculty_user_id left join tt.lectures l on l.id = i.lecture_id`;

interface SummaryQuestion {
  code: string;
  text: string;
  type: string;
  scale: { value: number; label: string }[] | null;
  n: number;
  mean: number | string | null;
  counts: Record<string, number> | null;
}
interface Summary {
  eligible: number;
  received: number;
  needed: number | null;
  shown: boolean;
  questions: SummaryQuestion[];
  comments: { questionCode: string; text: string }[];
}
const TYPE_LABEL: Record<string, string> = { rating: 'Rating', single: 'One choice', multi: 'Several choices', yesno: 'Yes or no', text: 'Text', short: 'Short text' };
const MEDIA = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;

/** How often the server looks for automatic feedback reminders that are due. */
const REMIND_EVERY_MS = 10 * 60_000;

const targetOf = (r: Row): Target => ({
  groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string) ?? null,
});
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

/**
 * FBK-01 to FBK-04: feedback forms with versions, feedback sent to classes (by hand, or opened by
 * a completed lecture), one answer per eligible student, and results only above the threshold.
 * Staff never read who answered or individual answers: the database hands out aggregates only.
 */
@Injectable()
export class FeedbackService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Feedback');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.remindDue().catch((e) => this.log.error(`Feedback reminders failed: ${(e as Error).message}`)), REMIND_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Sends the automatic reminders whose time has come, at every institution. */
  remindDue(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select fbk.send_due_reminders(null) as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ forms and versions (FBK-02)

  listForms(access: AccessContext, q: { institutionId?: string; kind?: string }) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${FORM} where ($1::uuid is null or f.institution_id = $1) and ($2::text is null or f.kind::text = $2) order by i.name, f.name`,
        [q.institutionId ?? null, q.kind ?? null],
      );
      return { data: rows.filter((r) => this.canSeeForms(access, r)).map((r) => ({ ...r, canManage: this.canManage(access, r) })) };
    });
  }

  getForm(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.formIn(tx, access, id));
  }

  createForm(access: AccessContext, input: S.FormCreate) {
    return this.db.tx(access, async (tx) => {
      const g = await tx.query('select group_id from org.institutions where id = $1', [input.institutionId]);
      if (!g.rows[0]) throw notFound('Institution');
      const target = { groupId: g.rows[0].group_id as string, institutionId: input.institutionId };
      access.assert('fbk.form.manage', target);
      if (input.template && input.kind !== 'lecture') throw new Problem(422, 'validation', 'Validation failed', 'The standard lecture form is for lecture feedback');
      const { rows } = await tx.query(
        `insert into fbk.forms (group_id, institution_id, code, name, kind, confidential, min_responses, min_share_pct, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) returning id`,
        [target.groupId, input.institutionId, input.code, input.name, input.kind, input.confidential, input.minResponses, input.minSharePct, access.user.id],
      );
      await tx.query(
        `insert into fbk.versions (group_id, institution_id, form_id, version_no, questions, created_by, updated_by) values ($1, $2, $3, 1, $4::jsonb, $5, $5)`,
        [target.groupId, input.institutionId, rows[0].id, JSON.stringify(input.template ? LECTURE_DEFAULT : []), access.user.id],
      );
      return this.formIn(tx, access, rows[0].id);
    });
  }

  updateForm(access: AccessContext, id: string, version: number, input: S.FormUpdate) {
    return this.db.tx(access, async (tx) => {
      const f = await this.formRow(tx, id);
      access.assert('fbk.form.manage', targetOf(f));
      const cols: Record<string, string> = { name: 'name', confidential: 'confidential', minResponses: 'min_responses', minSharePct: 'min_share_pct' };
      const sets: string[] = [];
      const params: unknown[] = [id, version];
      for (const [k, c] of Object.entries(cols)) {
        const v = (input as Record<string, unknown>)[k];
        if (v === undefined) continue;
        params.push(v);
        sets.push(`${c} = $${params.length}`);
      }
      if (input.confidential === false && f.confidential) {
        // Answers given in confidence stay that way: once anyone has answered, it cannot be switched off.
        const used = await tx.query('select 1 from fbk.instances i where i.form_id = $1 and (select received from fbk.counts(array[i.id])) > 0 limit 1', [id]);
        if (used.rows[0]) throw conflict('Students have answered this form in confidence; it stays confidential. Make a new form instead.');
      }
      if (sets.length) {
        const r = await tx.query(`update fbk.forms set ${sets.join(', ')} where id = $1 and version = $2`, params);
        if (!r.rowCount) throw precondition();
      }
      return this.formIn(tx, access, id);
    });
  }

  newVersion(access: AccessContext, formId: string) {
    return this.db.tx(access, async (tx) => {
      const f = await this.formRow(tx, formId);
      access.assert('fbk.form.manage', targetOf(f));
      const last = (
        await tx.query(`select version_no, status, questions from fbk.versions where form_id = $1 order by version_no desc limit 1`, [formId])
      ).rows[0];
      if (last.status === 'draft') throw conflict(`Version ${last.version_no} is still a draft; change that one`);
      await tx.query(
        `insert into fbk.versions (group_id, institution_id, form_id, version_no, questions, created_by, updated_by) values ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
        [f.groupId, f.institutionId, formId, last.version_no + 1, JSON.stringify(last.questions), access.user.id],
      );
      return this.formIn(tx, access, formId);
    });
  }

  updateVersion(access: AccessContext, id: string, version: number, questions: S.Question[]) {
    return this.db.tx(access, async (tx) => {
      const v = await this.versionRow(tx, id);
      access.assert('fbk.form.manage', targetOf(v));
      if (v.status !== 'draft') throw conflict('A published form cannot change; start a new version');
      const r = await tx.query('update fbk.versions set questions = $3::jsonb where id = $1 and version = $2', [id, version, JSON.stringify(questions)]);
      if (!r.rowCount) throw precondition();
      return this.formIn(tx, access, v.formId as string);
    });
  }

  publishVersion(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const v = await this.versionRow(tx, id);
      access.assert('fbk.form.manage', targetOf(v));
      if (v.version !== version) throw precondition();
      if (v.status !== 'draft') throw conflict('Only a draft can be published');
      // Feedback already sent stays on the version it was sent with.
      await tx.query(`update fbk.versions set status = 'retired' where form_id = $1 and status = 'published'`, [v.formId]);
      await tx.query(`update fbk.versions set status = 'published' where id = $1`, [id]);
      return this.formIn(tx, access, v.formId as string);
    });
  }

  // ------------------------------------------------------------ Excel import (FB-v1)

  /** The institution's forms by code, for checking an import; the caller must manage forms there. */
  async importContext(tx: Tx, access: AccessContext, institutionId: string) {
    const g = await tx.query('select group_id, code::text as code, name from org.institutions where id = $1', [institutionId]);
    if (!g.rows[0]) throw notFound('Institution');
    const target = { groupId: g.rows[0].group_id as string, institutionId };
    access.assert('fbk.form.manage', target);
    const forms = (
      await tx.query(
        `select f.id, f.code::text as code, f.name, f.kind::text as kind,
                (select v.id from fbk.versions v where v.form_id = f.id and v.status = 'draft') as "draftId",
                (select max(v.version_no) from fbk.versions v where v.form_id = f.id) as "lastNo"
           from fbk.forms f where f.institution_id = $1`,
        [institutionId],
      )
    ).rows as { id: string; code: string; name: string; kind: string; draftId: string | null; lastNo: number }[];
    return { target, institution: { code: g.rows[0].code as string, name: g.rows[0].name as string }, forms };
  }

  /**
   * Writes imported forms in one transaction: a new form gets version 1 as a draft; an existing form's
   * draft takes the file's questions, or, when it has none, a new draft version is started from the file.
   */
  importForms(access: AccessContext, institutionId: string, forms: ImportedForm[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, institutionId);
      const existing = new Map(ctx.forms.map((f) => [f.code.toUpperCase(), f]));
      const ids: string[] = [];
      for (const f of forms) {
        const json = JSON.stringify(f.questions);
        const known = existing.get(f.code.toUpperCase());
        let versionId: string;
        if (!known) {
          if (!f.kind) throw new Problem(422, 'validation', 'Validation failed', `Form ${f.code} is new and needs a kind`);
          const { rows } = await tx.query(
            `insert into fbk.forms (group_id, institution_id, code, name, kind, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
            [ctx.target.groupId, institutionId, f.code, f.name, f.kind, access.user.id],
          );
          versionId = (
            await tx.query(
              `insert into fbk.versions (group_id, institution_id, form_id, version_no, questions, created_by, updated_by) values ($1, $2, $3, 1, $4::jsonb, $5, $5) returning id`,
              [ctx.target.groupId, institutionId, rows[0].id, json, access.user.id],
            )
          ).rows[0].id;
        } else if (known.draftId) {
          await tx.query('update fbk.versions set questions = $2::jsonb, updated_by = $3 where id = $1', [known.draftId, json, access.user.id]);
          versionId = known.draftId;
        } else {
          versionId = (
            await tx.query(
              `insert into fbk.versions (group_id, institution_id, form_id, version_no, questions, created_by, updated_by) values ($1, $2, $3, $4, $5::jsonb, $6, $6) returning id`,
              [ctx.target.groupId, institutionId, known.id, known.lastNo + 1, json, access.user.id],
            )
          ).rows[0].id;
        }
        ids.push(versionId);
      }
      await after(tx, ids);
      return ids;
    });
  }

  // ------------------------------------------------------------ settings (lecture feedback, FBK-01)

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!access.hasInInstitution('fbk.form.view', groupId, institutionId) && !access.hasInInstitution('fbk.form.manage', groupId, institutionId)) {
        throw forbidden('Missing permission fbk.form.view for this scope');
      }
      const { rows } = await tx.query(
        `select version, lecture_form_id as "lectureFormId", window_hours as "windowHours", eligibility from fbk.settings where institution_id = $1`,
        [institutionId],
      );
      return { institutionId, ...(rows[0] ?? { version: 0, lectureFormId: null, windowHours: 48, eligibility: 'present' }) };
    });
  }

  putSettings(access: AccessContext, institutionId: string, input: { lectureFormId: string | null; windowHours: number; eligibility: string }) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('fbk.form.manage', { groupId, institutionId });
      if (input.lectureFormId) {
        const f = (await tx.query('select kind, institution_id from fbk.forms where id = $1', [input.lectureFormId])).rows[0];
        if (!f || f.institution_id !== institutionId) throw notFound('Form');
        if (f.kind !== 'lecture') throw conflict('Choose a form of the lecture kind');
      }
      await tx.query(
        `insert into fbk.settings (group_id, institution_id, lecture_form_id, window_hours, eligibility, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $6)
         on conflict (institution_id) do update set lecture_form_id = excluded.lecture_form_id, window_hours = excluded.window_hours,
           eligibility = excluded.eligibility`,
        [groupId, institutionId, input.lectureFormId, input.windowHours, input.eligibility, access.user.id],
      );
      return { institutionId, ...input };
    });
  }

  // ------------------------------------------------------------ sent feedback

  listInstances(access: AccessContext, q: { institutionId?: string; batchId?: string; formId?: string; mine?: string }) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${INSTANCE} where ($1::uuid is null or i.institution_id = $1) and ($2::uuid is null or i.batch_id = $2) and ($3::uuid is null or i.form_id = $3)
                      and ($4::uuid is null or i.faculty_user_id = $4)
          order by i.opens_at desc limit 500`,
        [q.institutionId ?? null, q.batchId ?? null, q.formId ?? null, q.mine === 'true' ? access.user.id : null],
      );
      const visible = rows.filter((r) => this.canSeeInstance(access, r));
      const counts = await this.counts(tx, visible.map((r) => r.id as string));
      return { data: visible.map((r) => ({ ...r, ...counts.get(r.id as string), canReport: this.canReport(access, r) })) };
    });
  }

  getInstance(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const r = await this.instanceRow(tx, id);
      if (!this.canSeeInstance(access, r)) throw notFound('Feedback');
      const counts = (await this.counts(tx, [id])).get(id);
      const summary = this.canReport(access, r) ? (await tx.query('select fbk.summary($1::uuid[]) as s', [[id]])).rows[0].s : null;
      return { ...r, ...counts, canReport: this.canReport(access, r), canRemind: access.has('fbk.form.manage', targetOf(r)), summary, reminders: await this.reminders(tx, id) };
    });
  }

  /**
   * Reminds every eligible student who has not answered, at most once a day while the feedback is
   * open. The database picks the students, so staff learn only how many were reminded.
   */
  remind(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const r = await this.instanceRow(tx, id);
      if (!this.canSeeInstance(access, r)) throw notFound('Feedback');
      access.assert('fbk.form.manage', targetOf(r));
      const students = (await tx.query('select fbk.remind($1) as n', [id])).rows[0].n as number;
      return { students, reminders: await this.reminders(tx, id) };
    });
  }

  createInstance(access: AccessContext, input: S.InstanceCreate) {
    return this.db.tx(access, async (tx) => {
      const b = (
        await tx.query(
          `select b.id, b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
             from acad.batches b join acad.programme_versions pv on pv.id = b.programme_version_id join acad.programmes p on p.id = pv.programme_id
            where b.id = $1`,
          [input.batchId],
        )
      ).rows[0];
      if (!b) throw notFound('Batch');
      access.assert('fbk.form.manage', targetOf(b));
      const v = (
        await tx.query(`select v.id, f.institution_id from fbk.forms f left join fbk.versions v on v.form_id = f.id and v.status = 'published' where f.id = $1`, [
          input.formId,
        ])
      ).rows[0];
      if (!v || v.institution_id !== b.institutionId) throw notFound('Form');
      if (!v.id) throw conflict('Publish the form before sending it');
      if (input.divisionId) {
        const d = await tx.query('select 1 from acad.divisions where id = $1 and batch_id = $2', [input.divisionId, input.batchId]);
        if (!d.rows[0]) throw notFound('Division');
      }
      if (input.subjectId) {
        const t = await tx.query(
          `select 1 from tt.teaching_assignments where batch_id = $1 and subject_id = $2 and status = 'active'
              and ($3::uuid is null or faculty_user_id = $3) limit 1`,
          [input.batchId, input.subjectId, input.facultyUserId],
        );
        if (!t.rows[0]) {
          throw conflict(input.facultyUserId ? 'That teacher does not teach this subject to the batch' : 'Nobody teaches this subject to the batch');
        }
      }
      const { rows } = await tx.query(
        `insert into fbk.instances (group_id, institution_id, form_id, version_id, title, batch_id, division_id, subject_id, faculty_user_id,
                                    opens_at, closes_at, created_by, updated_by, remind_hours)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13) returning id`,
        [b.groupId, b.institutionId, input.formId, v.id, input.title, input.batchId, input.divisionId, input.subjectId, input.facultyUserId,
          input.opensAt, input.closesAt, access.user.id, input.remindHours],
      );
      await tx.query('select fbk.enrol_instance($1)', [rows[0].id]);
      const r = await this.instanceRow(tx, rows[0].id);
      return { ...r, ...(await this.counts(tx, [rows[0].id])).get(rows[0].id), canReport: this.canReport(access, r), summary: null };
    });
  }

  /** Closes sent feedback now (it can also be reopened by moving the closing time). */
  setWindow(access: AccessContext, id: string, version: number, input: { closesAt: string }) {
    return this.db.tx(access, async (tx) => {
      const r = await this.instanceRow(tx, id);
      access.assert('fbk.form.manage', targetOf(r));
      const u = await tx.query('update fbk.instances set closes_at = greatest($3::timestamptz, opens_at + interval \'1 minute\') where id = $1 and version = $2', [
        id, version, input.closesAt,
      ]);
      if (!u.rowCount) throw precondition();
      return this.instanceRow(tx, id);
    });
  }

  /** Pooled results over every visible feedback of one form that matches (for example one teacher's lectures in a subject). */
  report(access: AccessContext, q: S.ReportQuery & { instanceId?: string }) {
    return this.db.tx(access, async (tx) => {
      const { summary, rows } = await this.pooled(tx, access, q);
      return { instances: rows.length, ...summary };
    });
  }

  /**
   * FB: the same form's results term by term, to compare. Each send counts in the term its batch was
   * in when it opened (the academic calendar's terms for the batch's programme, or the institution's);
   * sends outside every term count in their academic year, or under "Outside the calendar". Each term
   * keeps the anonymity rule on its own: with too few answers its numbers are not shown.
   */
  terms(access: AccessContext, q: S.ReportQuery) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await this.pooled(tx, access, q);
      if (!rows.length) return { periods: [], questions: [] };
      const placed = (
        await tx.query(
          `select i.id, coalesce(y.label || ' · ' || t.label, y2.label, 'Outside the calendar') as label,
                  coalesce(t.start_date, y2.start_date) as "from", coalesce(t.end_date, y2.end_date) as "to"
             from fbk.instances i
             join acad.batches b on b.id = i.batch_id
             join org.institutions inst on inst.id = i.institution_id
             left join lateral (
               select t.* from acad.academic_terms t
                where t.institution_id = i.institution_id and (t.programme_version_id = b.programme_version_id or t.programme_version_id is null)
                  and (i.opens_at at time zone inst.timezone)::date between t.start_date and t.end_date
                order by t.programme_version_id nulls last limit 1) t on true
             left join acad.academic_years y on y.id = t.academic_year_id
             left join lateral (
               select y2.* from acad.academic_years y2
                where t.id is null and y2.institution_id = i.institution_id and (i.opens_at at time zone inst.timezone)::date between y2.start_date and y2.end_date
                limit 1) y2 on true
            where i.id = any ($1::uuid[])`,
          [rows.map((r) => r.id)],
        )
      ).rows as { id: string; label: string; from: string | null; to: string | null }[];
      const groups = new Map<string, { label: string; from: string | null; to: string | null; ids: string[] }>();
      for (const p of placed) {
        const g = groups.get(p.label) ?? { label: p.label, from: p.from, to: p.to, ids: [] };
        g.ids.push(p.id);
        if (p.from && (!g.from || p.from < g.from)) g.from = p.from;
        if (p.to && (!g.to || p.to > g.to)) g.to = p.to;
        groups.set(p.label, g);
      }
      const ordered = [...groups.values()].sort((a, b) => (a.from ?? '9999').localeCompare(b.from ?? '9999') || a.label.localeCompare(b.label));
      const periods: Record<string, unknown>[] = [];
      const questions = new Map<string, { code: string; text: string; type: string; values: (number | null)[] }>();
      for (const [k, g] of ordered.entries()) {
        const s = (await tx.query('select fbk.summary($1::uuid[]) as s', [g.ids])).rows[0].s as Summary;
        periods.push({ label: g.label, from: g.from, to: g.to, sends: g.ids.length, eligible: s.eligible, received: s.received, needed: s.needed, shown: s.shown });
        for (const qn of s.questions) {
          if (qn.type !== 'rating' && qn.type !== 'yesno') continue;
          const row = questions.get(qn.code) ?? { code: qn.code, text: qn.text, type: qn.type, values: ordered.map(() => null) };
          // A rating's average, or the share answering yes.
          const yes = Number(qn.counts?.yes ?? 0);
          const all = Object.values(qn.counts ?? {}).reduce((t, c) => t + Number(c), 0);
          row.values[k] = qn.type === 'rating' ? (qn.mean === null ? null : Number(qn.mean)) : all ? Math.round((1000 * yes) / all) / 10 : null;
          row.text = qn.text;
          questions.set(qn.code, row);
        }
      }
      return { periods, questions: [...questions.values()] };
    });
  }

  private async pooled(tx: Tx, access: AccessContext, q: S.ReportQuery & { instanceId?: string }) {
    const { rows } = await tx.query(
      `${INSTANCE} where i.form_id = $1 and ($2::uuid is null or i.subject_id = $2) and ($3::uuid is null or i.faculty_user_id = $3)
                    and ($4::uuid is null or i.batch_id = $4) and ($5::date is null or i.opens_at >= $5::date)
                    and ($6::date is null or i.opens_at < $6::date + 1) and i.opens_at <= now() and ($7::uuid is null or i.id = $7)
        order by i.opens_at`,
      [q.formId, q.subjectId ?? null, q.facultyUserId ?? null, q.batchId ?? null, q.from ?? null, q.to ?? null, q.instanceId ?? null],
    );
    const visible = rows.filter((r) => this.canReport(access, r));
    const summary = (await tx.query('select fbk.summary($1::uuid[]) as s', [visible.map((r) => r.id as string)])).rows[0].s as Summary;
    return { summary, rows: visible };
  }

  /**
   * The results as Excel, PDF or CSV: one row per question with its responses, average and the count
   * for each answer, then the approved comments; a chart of the rating averages. Nothing is sent
   * while too few have answered, the same rule as on screen.
   */
  async exportReport(access: AccessContext, q: S.ExportQuery) {
    const { summary: s, rows } = await this.db.tx(access, (tx) => this.pooled(tx, access, q));
    if (!rows.length) throw notFound('Feedback');
    if (!s.shown) {
      throw conflict(`Too few have answered to show results: ${s.received} of ${s.eligible} answered, and at least ${s.needed} are needed`);
    }
    const first = rows[0];
    const same = (k: string) => rows.every((r) => r[k] === first[k]);
    const filters = [
      `Form: ${first.formName}`,
      rows.length === 1 ? `Sent as: ${first.title}` : `${rows.length} sends pooled`,
      same('batchCode') ? `Batch: ${first.batchCode}` : null,
      first.subjectCode && same('subjectCode') ? `Subject: ${first.subjectCode} ${first.subjectName}` : null,
      first.facultyName && same('facultyName') ? `Teacher: ${first.facultyName}` : null,
      q.from || q.to ? `Opened ${q.from ?? 'any time'} to ${q.to ?? 'today'}` : null,
    ].filter(Boolean);
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const share = s.eligible ? ` (${Math.round((100 * s.received) / s.eligible)}%)` : '';
    const label = (qn: SummaryQuestion, k: string) => {
      const scaled = qn.scale?.find((x) => Number(x.value) === Number(k));
      return scaled ? `${Number(k)} ${scaled.label}` : k;
    };
    const table: Table = {
      title: 'Feedback results',
      subtitle: [filters.join('; '), `${s.received} of ${s.eligible} answered${share}. Answers are anonymous. Generated ${stamp} IST by ${access.user.displayName}.`],
      columns: [
        { key: 'code', label: 'Code', type: 'text' },
        { key: 'question', label: 'Question', type: 'text' },
        { key: 'type', label: 'Type', type: 'text' },
        { key: 'n', label: 'Responses', type: 'number' },
        { key: 'mean', label: 'Average', type: 'number' },
        { key: 'answers', label: 'Answers', type: 'text' },
      ],
      rows: [
        ...s.questions.map((qn) => ({
          code: qn.code,
          question: qn.text,
          type: TYPE_LABEL[qn.type] ?? qn.type,
          n: qn.n,
          mean: qn.mean === null || qn.mean === undefined ? null : Number(qn.mean),
          answers: Object.entries(qn.counts ?? {})
            .sort(([a], [b]) => (Number.isNaN(Number(a)) || Number.isNaN(Number(b)) ? a.localeCompare(b) : Number(b) - Number(a)))
            .map(([k, c]) => `${label(qn, k)}: ${c}`)
            .join('; '),
        })),
        ...s.comments.map((c) => ({ code: c.questionCode, question: s.questions.find((qn) => qn.code === c.questionCode)?.text ?? '', type: 'Comment', n: null, mean: null, answers: c.text })),
      ],
      charts: s.questions.some((qn) => qn.type === 'rating')
        ? [
            {
              key: 'ratings',
              title: 'Average rating by question',
              unit: '',
              valueType: 'number',
              bars: s.questions.filter((qn) => qn.type === 'rating' && qn.mean !== null).map((qn) => ({ label: qn.code, value: Number(qn.mean), rows: qn.n })),
            },
          ]
        : undefined,
    };
    if (q.format === 'pdf') await loadIndicFonts();
    const content = q.format === 'csv' ? toCsv(table) : q.format === 'xlsx' ? toXlsx(table) : toPdf(table);
    const base = `feedback-${String(first.formName).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'results'}`;
    return { content, mediaType: MEDIA[q.format], filename: `${base}-${new Date().toISOString().slice(0, 10)}.${q.format}` };
  }

  // ------------------------------------------------------------ comment moderation (SRS 13.4)

  comments(access: AccessContext, status: string) {
    return this.db.tx(access, async (tx) => {
      access.assert('fbk.comment.moderate');
      const { rows } = await tx.query(
        `select c.id, c.instance_id as "instanceId", c.title, c.question_code as "questionCode", c.text, c.status, c.submitted_on as "submittedOn",
                i.group_id as "groupId", i.institution_id as "institutionId"
           from fbk.comments($1) c join fbk.instances i on i.id = c.instance_id`,
        [status],
      );
      return {
        data: rows
          .filter((r) => access.hasInInstitution('fbk.comment.moderate', r.groupId, r.institutionId))
          .map(({ groupId: _g, institutionId: _i, ...r }) => r),
      };
    });
  }

  moderate(access: AccessContext, answerId: string, status: 'approved' | 'hidden') {
    return this.db.tx(access, async (tx) => {
      const r = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from fbk.comment_scope($1)', [answerId])).rows[0];
      if (!r || !access.hasInInstitution('fbk.comment.moderate', r.groupId, r.institutionId)) throw notFound('Comment');
      await tx.query('select fbk.moderate($1, $2)', [answerId, status]);
      return { id: answerId, status };
    });
  }

  // ------------------------------------------------------------ the student's side

  myFeedback(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select portal.my_feedback($1) as x', [enrolmentId])).rows[0].x }));
  }

  myForm(access: AccessContext, enrolmentId: string, instanceId: string) {
    return this.mine(access, async (tx) => (await tx.query('select portal.my_feedback_form($1, $2) as x', [enrolmentId, instanceId])).rows[0].x);
  }

  submit(access: AccessContext, enrolmentId: string, instanceId: string, answers: Record<string, unknown>) {
    return this.mine(access, async (tx) => {
      const at = (await tx.query('select portal.submit_feedback($1, $2, $3::jsonb) as at', [enrolmentId, instanceId, JSON.stringify(answers)])).rows[0].at;
      return { submittedAt: at };
    });
  }

  // ------------------------------------------------------------ helpers

  private canSeeForms(access: AccessContext, r: Row) {
    return access.has('fbk.form.view', targetOf(r)) || access.has('fbk.form.manage', targetOf(r));
  }

  private canManage(access: AccessContext, r: Row) {
    return access.has('fbk.form.manage', targetOf(r));
  }

  private canReport(access: AccessContext, r: Row) {
    const t = targetOf(r);
    return access.has('fbk.report.view', t) || (access.has('fbk.report.own', t) && r.facultyUserId === access.user.id);
  }

  private canSeeInstance(access: AccessContext, r: Row) {
    return this.canSeeForms(access, r) || this.canReport(access, r);
  }

  private async reminders(tx: Tx, id: string) {
    const { rows } = await tx.query(
      `select r.created_at as "sentAt", r.students, r.automatic, u.display_name as "sentBy"
         from fbk.reminders r left join iam.users u on u.id = r.created_by where r.instance_id = $1 order by r.created_at desc`,
      [id],
    );
    return rows;
  }

  private async counts(tx: Tx, ids: string[]) {
    const { rows } = await tx.query('select instance_id, eligible, received from fbk.counts($1::uuid[])', [ids]);
    return new Map(rows.map((r) => [r.instance_id as string, { eligible: r.eligible as number, received: r.received as number }]));
  }

  private async formRow(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${FORM} where f.id = $1`, [id]);
    if (!rows[0]) throw notFound('Form');
    return rows[0];
  }

  private async formIn(tx: Tx, access: AccessContext, id: string) {
    const f = await this.formRow(tx, id);
    if (!this.canSeeForms(access, f)) throw notFound('Form');
    const versions = (
      await tx.query(
        `select v.id, v.version, v.version_no as "versionNo", v.status, v.questions, v.published_at as "publishedAt", u.display_name as "publishedBy",
                (select count(*)::int from fbk.instances i where i.version_id = v.id) as "sent"
           from fbk.versions v left join iam.users u on u.id = v.published_by where v.form_id = $1 order by v.version_no desc`,
        [id],
      )
    ).rows;
    return { ...f, canManage: this.canManage(access, f), versions };
  }

  private async versionRow(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(
      `select id, version, status, form_id as "formId", group_id as "groupId", institution_id as "institutionId" from fbk.versions where id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Form version');
    return rows[0];
  }

  private async instanceRow(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${INSTANCE} where i.id = $1`, [id]);
    if (!rows[0]) throw notFound('Feedback');
    return rows[0];
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : 'Feedback');
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
