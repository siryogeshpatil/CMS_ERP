import { z } from 'zod';
import { uuid } from '../common/validation';
import { DIFFICULTY } from '../qbk/questions.schemas';

const when = z.iso.datetime({ offset: true });
const marks = z
  .number()
  .min(0)
  .max(1000)
  .refine((n) => /^\d+(\.\d{1,2})?$/.test(String(n)), 'at most two decimal places');

// The section an item is in, counted from 1, when the paper has sections.
const section = z.number().int().min(1).max(20).optional();

const item = z.union([
  z.strictObject({ questionId: uuid, section }),
  z.strictObject({
    section,
    draw: z.strictObject({
      count: z.number().int().min(1).max(200),
      marks: marks.refine((n) => n > 0, 'must be more than 0'),
      difficulty: z.enum(DIFFICULTY).nullable().optional(),
      unitId: uuid.nullable().optional(),
    }),
  }),
]);

const settings = {
  title: z.string().trim().min(2).max(200),
  instructions: z.string().max(10000),
  opensAt: when,
  closesAt: when,
  durationMinutes: z.number().int().min(1).max(600),
  attemptsAllowed: z.number().int().min(1).max(5),
  scorePolicy: z.enum(['best', 'last']),
  lateGraceMinutes: z.number().int().min(0).max(30),
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  showAnswers: z.boolean(),
  // Continuing an attempt on another device or sign-in needs a code from the invigilator.
  resumeCodeRequired: z.boolean(),
  paper: z.array(item).max(200),
  sections: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(200),
        instructions: z.string().trim().max(2000).default(''),
        // Students answer any this many of the section's questions; the best count.
        answerAny: z.number().int().min(1).max(200).nullable().default(null),
      }),
    )
    .max(20),
};

const window = (v: { opensAt?: string; closesAt?: string }, ctx: z.RefinementCtx) => {
  if (v.opensAt && v.closesAt && Date.parse(v.closesAt) <= Date.parse(v.opensAt)) {
    ctx.addIssue({ code: 'custom', path: ['closesAt'], message: 'must be after the opening time' });
  }
};

export const examCreate = z
  .strictObject({
    componentId: uuid,
    batchId: uuid,
    title: settings.title,
    instructions: settings.instructions.default(''),
    opensAt: settings.opensAt,
    closesAt: settings.closesAt,
    durationMinutes: settings.durationMinutes,
    attemptsAllowed: settings.attemptsAllowed.default(1),
    scorePolicy: settings.scorePolicy.default('best'),
    lateGraceMinutes: settings.lateGraceMinutes.default(0),
    shuffleQuestions: settings.shuffleQuestions.default(true),
    shuffleOptions: settings.shuffleOptions.default(true),
    showAnswers: settings.showAnswers.default(false),
    resumeCodeRequired: settings.resumeCodeRequired.default(false),
    paper: settings.paper.default([]),
    sections: settings.sections.default([]),
  })
  .superRefine(window);
export type ExamCreate = z.infer<typeof examCreate>;

export const examUpdate = z.strictObject(settings).partial().superRefine(window);
export type ExamUpdate = z.infer<typeof examUpdate>;

export const examListQuery = z.object({ batchId: uuid, academicYearId: uuid });

export const answerMarks = z.strictObject({ marks: marks.nullable(), feedback: z.string().trim().max(5000).nullable().default(null) });

export const answersPut = z.strictObject({
  answers: z
    .array(z.strictObject({ questionId: uuid, response: z.unknown().optional(), markedForReview: z.boolean().optional() }))
    .max(200),
});

export const attemptStart = z.strictObject({ resumeCode: z.string().trim().regex(/^\d{6}$/, 'six digits').optional() });

export const eventPost = z.strictObject({ kind: z.enum(['blur', 'focus']) });
export type AnswersPut = z.infer<typeof answersPut>;
