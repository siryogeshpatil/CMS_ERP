import { z } from 'zod';
import { FILE_KINDS } from '../files/detect';
import { uuid } from '../common/validation';

/** Marks with at most two decimal places, kept as an exact decimal string for the database. */
const marks = (max = 99999.99) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((n) => /^\d+(\.\d{1,2})?$/.test(String(n)), 'at most two decimal places')
    .transform((n) => String(n));

const when = z.iso.datetime({ offset: true });

const fields = {
  title: z.string().trim().min(2).max(200),
  instructions: z.string().max(20000).default(''),
  maxMarks: marks().refine((s) => Number(s) > 0, 'must be more than 0'),
  opensAt: when,
  dueAt: when,
  lateUntil: when.nullable().default(null),
  latePenaltyPercent: marks(100).default('0'),
  allowText: z.boolean().default(true),
  maxFiles: z.number().int().min(0).max(10).default(0),
  maxFileMb: z.number().int().min(1).max(50).default(10),
  fileKinds: z.array(z.enum(FILE_KINDS)).max(FILE_KINDS.length).default([]),
  /** Hours before the due time to remind students who have not handed in; null for no reminder. */
  remindHours: z.number().int().min(1).max(168).nullable().default(null),
};

function times<T extends { opensAt?: string; dueAt?: string; lateUntil?: string | null }>(v: T, ctx: z.RefinementCtx) {
  if (v.opensAt && v.dueAt && Date.parse(v.dueAt) <= Date.parse(v.opensAt)) {
    ctx.addIssue({ code: 'custom', path: ['dueAt'], message: 'must be after the opening time' });
  }
  if (v.dueAt && v.lateUntil && Date.parse(v.lateUntil) <= Date.parse(v.dueAt)) {
    ctx.addIssue({ code: 'custom', path: ['lateUntil'], message: 'must be after the due time' });
  }
}

export const assignmentCreate = z
  .object({ teachingAssignmentId: uuid, ...fields })
  .strict()
  .superRefine((v, ctx) => {
    times(v, ctx);
    if (!v.allowText && v.maxFiles === 0) ctx.addIssue({ code: 'custom', path: ['maxFiles'], message: 'allow a text answer, files, or both' });
    if (v.maxFiles > 0 && v.fileKinds.length === 0) ctx.addIssue({ code: 'custom', path: ['fileKinds'], message: 'choose at least one file type' });
  });
export type AssignmentCreate = z.infer<typeof assignmentCreate>;

export const assignmentUpdate = z
  .object({
    title: fields.title,
    instructions: z.string().max(20000),
    maxMarks: fields.maxMarks,
    opensAt: when,
    dueAt: when,
    lateUntil: when.nullable(),
    latePenaltyPercent: marks(100),
    allowText: z.boolean(),
    maxFiles: fields.maxFiles.unwrap(),
    maxFileMb: fields.maxFileMb.unwrap(),
    fileKinds: z.array(z.enum(FILE_KINDS)),
    remindHours: fields.remindHours.unwrap(),
  })
  .partial()
  .strict()
  .superRefine(times);
export type AssignmentUpdate = z.infer<typeof assignmentUpdate>;

export const assignmentListQuery = z.object({
  teachingAssignmentId: uuid.optional(),
  batchId: uuid.optional(),
  status: z.enum(['draft', 'published', 'closed']).optional(),
  mine: z.enum(['true', 'false']).optional(),
});

export const gradePut = z
  .object({ marks: marks(), feedback: z.string().trim().max(5000).nullable().default(null) })
  .strict();

export const returnPost = z.object({ submissionIds: z.array(uuid).max(1000).optional() }).strict();

export const handIn = z
  .object({ body: z.string().max(50000).default(''), fileIds: z.array(uuid).max(10).default([]) })
  .strict();
