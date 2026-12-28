import { z } from 'zod';
import { uuid } from '../common/validation';

export const QUESTION_TYPES = ['mcq', 'msq', 'tf', 'fib', 'numerical', 'short', 'long', 'descriptive', 'case', 'practical'] as const;
export const OBJECTIVE = new Set(['mcq', 'msq', 'tf', 'fib', 'numerical']);
export const DIFFICULTY = ['easy', 'medium', 'hard'] as const;
export const BLOOM = ['remember', 'understand', 'apply', 'analyse', 'evaluate', 'create'] as const;

/** Marks with at most two decimal places, sent to the database as an exact decimal string. */
const marks = z
  .number()
  .min(0)
  .max(1000)
  .refine((n) => /^\d+(\.\d{1,2})?$/.test(String(n)), 'at most two decimal places');

const option = z.strictObject({ key: z.string().regex(/^[A-F]$/, 'A to F'), text: z.string().trim().min(1).max(1000) });

const content = z.strictObject({
  unitId: uuid.nullable().default(null),
  topicId: uuid.nullable().default(null),
  type: z.enum(QUESTION_TYPES),
  body: z.string().trim().min(1).max(5000),
  options: z.array(option).max(6).default([]),
  answer: z.unknown().default(null),
  marks: marks.refine((n) => n > 0, 'must be more than 0'),
  negativeMarks: marks.default(0),
  difficulty: z.enum(DIFFICULTY),
  bloomLevel: z.enum(BLOOM).nullable().default(null),
  coIds: z.array(uuid).max(20).default([]),
  explanation: z.string().trim().max(5000).nullable().default(null),
  // What the question's picture shows, for students who use a screen reader. Only kept with a picture.
  imageAlt: z.string().trim().max(500).nullable().optional(),
});

const answers = {
  mcq: z.string().regex(/^[A-F]$/),
  msq: z.array(z.string().regex(/^[A-F]$/)).min(1).max(6),
  tf: z.boolean(),
  fib: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
  numerical: z.strictObject({ value: z.number().finite(), tolerance: z.number().finite().min(0) }),
};

/** The options and the answer must fit the question type. */
function fits(v: z.infer<typeof content>, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const choice = v.type === 'mcq' || v.type === 'msq';
  if (choice) {
    if (v.options.length < 2) issue('options', 'give at least two options');
    const keys = v.options.map((o) => o.key);
    if (new Set(keys).size !== keys.length) issue('options', 'each option needs its own letter');
  } else if (v.options.length) {
    issue('options', 'only multiple-choice questions have options');
  }
  if (!OBJECTIVE.has(v.type)) {
    if (v.answer !== null && v.answer !== undefined) issue('answer', 'a teacher marks this type; leave the answer empty');
    if (v.negativeMarks > 0) issue('negativeMarks', 'negative marks apply only to questions marked automatically');
    return;
  }
  const r = answers[v.type as keyof typeof answers].safeParse(v.answer);
  if (!r.success) return issue('answer', `the correct answer does not fit a ${v.type} question`);
  const keys = new Set(v.options.map((o) => o.key));
  if (v.type === 'mcq' && !keys.has(v.answer as string)) issue('answer', 'the answer must be one of the options');
  if (v.type === 'msq' && !(v.answer as string[]).every((k) => keys.has(k))) issue('answer', 'every answer must be one of the options');
  if (v.negativeMarks > v.marks) issue('negativeMarks', 'cannot be more than the marks');
}

export const questionCreate = content.extend({ subjectId: uuid }).superRefine(fits);
export const questionContent = content.superRefine(fits);
export type QuestionContent = z.infer<typeof content>;
export type QuestionCreate = QuestionContent & { subjectId: string };

export const questionListQuery = z.object({
  subjectId: uuid.optional(),
  status: z.enum(['draft', 'approved', 'retired']).optional(),
  type: z.enum(QUESTION_TYPES).optional(),
  difficulty: z.enum(DIFFICULTY).optional(),
  unitId: uuid.optional(),
  marks: z.coerce.number().min(0).optional(),
  q: z.string().trim().max(100).optional(),
});

/** A draft question's text, to find questions like it already in the subject's bank. */
export const similarQuery = z.strictObject({
  subjectId: uuid,
  body: z.string().trim().min(1).max(5000),
  /** The question being edited, whose own versions are left out. */
  excludeId: uuid.optional(),
});
export type SimilarQuery = z.infer<typeof similarQuery>;
