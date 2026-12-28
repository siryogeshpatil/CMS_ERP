import { z } from 'zod';
import { uuid } from '../common/validation';

export const FORM_KINDS = ['lecture', 'subject', 'faculty', 'course', 'institutional'] as const;
export const QUESTION_TYPES = ['rating', 'single', 'multi', 'yesno', 'short', 'long'] as const;

const when = z.iso.datetime({ offset: true });
const scalePoint = z.strictObject({ value: z.number().int().min(-10).max(10), label: z.string().trim().min(1).max(60) });

const question = z
  .strictObject({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,20}$/, 'letters, digits, _ or -, up to 20 characters'),
    text: z.string().trim().min(1).max(1000),
    type: z.enum(QUESTION_TYPES),
    mandatory: z.boolean(),
    help: z.string().trim().max(500).optional(),
    options: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    scale: z.array(scalePoint).min(2).max(11).optional(),
    /** The course outcome a rating question asks about (its code, such as CO1), for indirect CO attainment. */
    outcome: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,16}$/, 'a course outcome code, such as CO1').optional(),
    /** Shown only when an earlier question was answered with one of these. */
    showIf: z
      .strictObject({
        code: z.string().trim().max(20),
        answers: z.array(z.union([z.string().trim().min(1).max(200), z.number().int().min(-10).max(10)])).min(1).max(20),
      })
      .optional(),
  })
  .superRefine((q, ctx) => {
    const choice = q.type === 'single' || q.type === 'multi';
    if (choice && (!q.options || q.options.length < 2)) ctx.addIssue({ code: 'custom', path: ['options'], message: 'give at least two options' });
    if (!choice && q.options) ctx.addIssue({ code: 'custom', path: ['options'], message: 'only choice questions have options' });
    if (q.options && new Set(q.options).size !== q.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'options must differ' });
    if (q.type === 'rating' && !q.scale) ctx.addIssue({ code: 'custom', path: ['scale'], message: 'a rating question needs a scale' });
    if (q.type !== 'rating' && q.outcome) ctx.addIssue({ code: 'custom', path: ['outcome'], message: 'only rating questions can name a course outcome' });
    if (q.type !== 'rating' && q.scale) ctx.addIssue({ code: 'custom', path: ['scale'], message: 'only rating questions have a scale' });
    if (q.scale && new Set(q.scale.map((p) => p.value)).size !== q.scale.length) ctx.addIssue({ code: 'custom', path: ['scale'], message: 'scale values must differ' });
  });

export const questions = z
  .array(question)
  .max(100)
  .superRefine((qs, ctx) => {
    const seen = new Set<string>();
    qs.forEach((q, i) => {
      const k = q.code.toLowerCase();
      if (seen.has(k)) ctx.addIssue({ code: 'custom', path: [i, 'code'], message: 'question codes must differ' });
      seen.add(k);
      if (!q.showIf) return;
      // The condition is on an earlier question with fixed answers, and names only answers it can have.
      const path = [i, 'showIf'];
      const on = qs.slice(0, i).find((x) => x.code === q.showIf!.code);
      if (!on) return ctx.addIssue({ code: 'custom', path: [...path, 'code'], message: 'choose an earlier question' });
      const allowed: (string | number)[] | null =
        on.type === 'single' || on.type === 'multi' ? (on.options ?? []) : on.type === 'yesno' ? ['yes', 'no'] : on.type === 'rating' ? (on.scale ?? []).map((p) => p.value) : null;
      if (!allowed) return ctx.addIssue({ code: 'custom', path: [...path, 'code'], message: 'a question can depend only on a choice, yes/no or rating question' });
      if (new Set(q.showIf.answers).size !== q.showIf.answers.length) ctx.addIssue({ code: 'custom', path: [...path, 'answers'], message: 'each answer once' });
      if (q.showIf.answers.some((a) => !allowed.includes(a))) ctx.addIssue({ code: 'custom', path: [...path, 'answers'], message: 'every answer must be one the earlier question offers' });
    });
  });

const formFields = {
  name: z.string().trim().min(2).max(200),
  confidential: z.boolean(),
  minResponses: z.number().int().min(1).max(1000),
  minSharePct: z.number().int().min(0).max(100),
};

export const formCreate = z.strictObject({
  institutionId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,20}$/, 'letters, digits, _ or -, 2 to 20 characters'),
  kind: z.enum(FORM_KINDS),
  ...formFields,
  confidential: formFields.confidential.default(true),
  minResponses: formFields.minResponses.default(5),
  minSharePct: formFields.minSharePct.default(30),
  /** Start from the standard lecture form (eight ratings and a comment). */
  template: z.enum(['lecture-default']).optional(),
});
export const formUpdate = z.strictObject(formFields).partial();
export const versionUpdate = z.strictObject({ questions });
export const formListQuery = z.object({ institutionId: uuid.optional(), kind: z.enum(FORM_KINDS).optional() });

export const settingsPut = z.strictObject({
  lectureFormId: uuid.nullable(),
  windowHours: z.number().int().min(1).max(720),
  eligibility: z.enum(['present', 'all']),
});

export const instanceCreate = z
  .strictObject({
    formId: uuid,
    batchId: uuid,
    divisionId: uuid.nullable().default(null),
    subjectId: uuid.nullable().default(null),
    facultyUserId: uuid.nullable().default(null),
    title: z.string().trim().min(2).max(200),
    opensAt: when,
    closesAt: when,
    /** Hours before closing to remind students who have not answered; null for no automatic reminder. */
    remindHours: z.number().int().min(1).max(168).nullable().default(null),
  })
  .refine((v) => Date.parse(v.closesAt) > Date.parse(v.opensAt), { path: ['closesAt'], message: 'must be after the opening time' })
  .refine((v) => !v.facultyUserId || v.subjectId, { path: ['subjectId'], message: 'choose the subject the teacher teaches' });

export const instanceListQuery = z.object({
  institutionId: uuid.optional(),
  batchId: uuid.optional(),
  formId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
});

export const reportQuery = z.object({
  formId: uuid,
  subjectId: uuid.optional(),
  facultyUserId: uuid.optional(),
  batchId: uuid.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

/** The results as a file: the same filters, or one sent form (instanceId). */
export const exportQuery = reportQuery.extend({ instanceId: uuid.optional(), format: z.enum(['xlsx', 'pdf', 'csv']) });
export type ExportQuery = z.infer<typeof exportQuery>;

export const commentQuery = z.object({ status: z.enum(['pending', 'approved', 'hidden']).default('pending') });
export const commentDecision = z.strictObject({ status: z.enum(['approved', 'hidden']) });

export const answersPost = z.strictObject({
  answers: z.record(z.string().max(20), z.union([z.number(), z.string().max(5000), z.array(z.string().max(200)).max(20), z.null()])),
});

export type FormCreate = z.infer<typeof formCreate>;
export type FormUpdate = z.infer<typeof formUpdate>;
export type InstanceCreate = z.infer<typeof instanceCreate>;
export type ReportQuery = z.infer<typeof reportQuery>;
export type Question = z.infer<typeof question>;
