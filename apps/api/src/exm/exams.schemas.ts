import { z } from 'zod';
import { uuid } from '../common/validation';
import { schemeHeads } from './compute';

const status = z.enum(['active', 'inactive']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');

export const examTypeCreate = z.strictObject({
  groupId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,24}$/, 'letters, digits, _ or -, 2 to 24'),
  name: z.string().trim().min(2).max(100),
  head: z.string().trim().regex(/^[a-z][a-z0-9_]{0,30}$/, 'lower-case, as named in the regulation, e.g. internal'),
  mode: z.enum(['offline', 'online']).default('offline'),
  /** Whether students may ask for these marks to be revalued once results are published. */
  revaluable: z.boolean().default(false),
  /** Whether students may take these papers again: a re-exam after failing, or an improvement attempt. */
  reattemptable: z.boolean().default(false),
});
export const examTypeUpdate = z.strictObject({
  name: z.string().trim().min(2).max(100).optional(),
  status: status.optional(),
  revaluable: z.boolean().optional(),
  reattemptable: z.boolean().optional(),
});
export const examTypeListQuery = z.object({ groupId: uuid.optional(), status: status.optional() });

const fee = z.number().min(0).max(100000).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals');
/** Fees per paper for a revaluation, a re-exam and an improvement attempt; 0 charges nothing. */
export const feesPut = z
  .strictObject({
    feeHeadId: uuid.nullable(),
    revaluationFee: fee,
    reexamFee: fee,
    improvementFee: fee,
    dueDays: z.number().int().min(0).max(90),
  })
  .refine((v) => v.feeHeadId !== null || (v.revaluationFee === 0 && v.reexamFee === 0 && v.improvementFee === 0), {
    path: ['feeHeadId'],
    message: 'choose the fee head the fees are charged under',
  });
export const settingsPut = z.strictObject({ reviewRequired: z.boolean(), questionApprovalRequired: z.boolean().optional() });

export const schemeCreate = z.strictObject({ programmeVersionId: uuid, subjectId: uuid, academicYearId: uuid, heads: schemeHeads });
export const schemeUpdate = z.strictObject({ heads: schemeHeads });
export const schemeListQuery = z.object({
  programmeVersionId: uuid.optional(),
  subjectId: uuid.optional(),
  academicYearId: uuid.optional(),
  status: z.enum(['draft', 'approved', 'retired']).optional(),
});
export const templateQuery = z.object({ programmeVersionId: uuid });

export const componentCreate = z.strictObject({
  examTypeId: uuid,
  seq: z.number().int().min(1).max(50),
  name: z.string().trim().min(2).max(100),
  maxMarks: z.number().positive().max(1000),
  weight: z.number().positive().max(100).nullable().optional(),
  scheduledOn: isoDate.nullable().optional(),
  evaluatorUserId: uuid.nullable().optional(),
});
export const componentUpdate = z.strictObject({
  examTypeId: uuid.optional(),
  seq: z.number().int().min(1).max(50).optional(),
  name: z.string().trim().min(2).max(100).optional(),
  maxMarks: z.number().positive().max(1000).optional(),
  weight: z.number().positive().max(100).nullable().optional(),
  scheduledOn: isoDate.nullable().optional(),
  evaluatorUserId: uuid.nullable().optional(),
});

export const classQuery = z.object({ batchId: uuid, academicYearId: uuid });
export const sheetOpen = z.strictObject({ componentId: uuid, batchId: uuid });
export const marksPut = z.strictObject({
  marks: z
    .array(
      z
        .strictObject({
          enrolmentId: uuid,
          attendance: z.enum(['present', 'absent', 'exempt']),
          marks: z.number().min(0).max(1000).nullable().optional(),
          /** Question-wise marks, by question id, for an assessment split into questions; the total defaults to their sum. */
          parts: z.record(uuid, z.number().min(0).max(1000).nullable()).optional(),
        })
        .transform((m) =>
          m.attendance === 'present' && (m.marks === null || m.marks === undefined) && m.parts && Object.values(m.parts).some((x) => x !== null)
            ? { ...m, marks: Math.round(Object.values(m.parts).reduce<number>((t, x) => t + (x ?? 0), 0) * 100) / 100 }
            : m,
        )
        .refine((m) => !m.parts || m.attendance === 'present', { path: ['parts'], message: 'question-wise marks are only for a present student' })
        .refine((m) => (m.attendance === 'present') === (m.marks !== null && m.marks !== undefined), {
          path: ['marks'],
          message: 'give marks for a present student, and only then',
        }),
    )
    .min(1)
    .max(2000)
    .refine((m) => new Set(m.map((x) => x.enrolmentId)).size === m.length, 'each student may appear once'),
});
export const sheetStatus = z.strictObject({ status: z.enum(['submitted', 'reviewed', 'approved', 'open']) });

export const runCreate = z.strictObject({ batchId: uuid, periodSeq: z.number().int().min(1).max(40), academicYearId: uuid });
export const runListQuery = z.object({ batchId: uuid.optional(), status: z.enum(['draft', 'published', 'superseded']).optional() });
export const runRevise = z.strictObject({ note: z.string().trim().min(5).max(500) });

export type ExamTypeCreate = z.infer<typeof examTypeCreate>;
export type SchemeCreate = z.infer<typeof schemeCreate>;
export type ComponentCreate = z.infer<typeof componentCreate>;
export type ComponentUpdate = z.infer<typeof componentUpdate>;
export type MarksPut = z.infer<typeof marksPut>;
export type RunCreate = z.infer<typeof runCreate>;

export type FeesPut = z.infer<typeof feesPut>;
