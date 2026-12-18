import { z } from 'zod';
import { uuid } from '../common/validation';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const title = z.string().trim().min(2).max(300);
const outcomeCode = z.string().trim().regex(/^[A-Za-z0-9_.-]{1,16}$/, 'up to 16 letters, digits, _ . or -');
const statement = z.string().trim().min(5).max(2000);
const status = z.enum(['active', 'inactive']);

// ---------------------------------------------------------------- syllabus
export const unitCreate = z.strictObject({
  seqNo: z.number().int().min(1).max(50),
  title,
  plannedHours: z.number().min(0).max(500).nullable().optional(),
});
export const unitUpdate = unitCreate.partial();
export const topicCreate = z.strictObject({
  seqNo: z.number().int().min(1).max(100),
  title,
  plannedHours: z.number().min(0).max(100).nullable().optional(),
});
export const topicUpdate = topicCreate.partial();

// ---------------------------------------------------------------- outcomes
export const programmeOutcomeCreate = z.strictObject({ kind: z.enum(['PO', 'PSO']), code: outcomeCode, statement });
export const programmeOutcomeUpdate = z.strictObject({ statement: statement.optional() });
const bloom = z.enum(['remember', 'understand', 'apply', 'analyse', 'evaluate', 'create']);
export const courseOutcomeCreate = z.strictObject({ subjectId: uuid, code: outcomeCode, statement, bloomLevel: bloom.nullable().optional() });
export const courseOutcomeUpdate = z.strictObject({ statement: statement.optional(), bloomLevel: bloom.nullable().optional() });
/** The full set of mappings for one course outcome; strength 0 or a missing PO means "not mapped". */
export const mappingsReplace = z.strictObject({
  mappings: z
    .array(z.strictObject({ poId: uuid, strength: z.number().int().min(0).max(3) }))
    .max(60)
    .refine((m) => new Set(m.map((x) => x.poId)).size === m.length, 'each outcome may appear once'),
});

// ---------------------------------------------------------------- calendar
export const yearCreate = z
  .strictObject({
    institutionId: uuid,
    label: z.string().trim().regex(/^[0-9A-Za-z /-]{4,20}$/, 'for example 2026-27'),
    startDate: isoDate,
    endDate: isoDate,
  })
  .refine((y) => y.endDate > y.startDate, { path: ['endDate'], message: 'must be after the start date' });
export const yearUpdate = z.strictObject({
  label: z.string().trim().regex(/^[0-9A-Za-z /-]{4,20}$/).optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  status: status.optional(),
});
export const yearListQuery = z.object({ institutionId: uuid.optional(), status: status.optional() });

export const termCreate = z
  .strictObject({
    academicYearId: uuid,
    programmeVersionId: uuid.optional(),
    periodSeq: z.number().int().min(1).max(40).optional(),
    label: z.string().trim().min(1).max(60),
    startDate: isoDate,
    endDate: isoDate,
  })
  .refine((t) => t.endDate > t.startDate, { path: ['endDate'], message: 'must be after the start date' })
  .refine((t) => !!t.programmeVersionId === !!t.periodSeq, {
    path: ['periodSeq'],
    message: 'give both a programme version and its period number, or neither',
  });
export const termUpdate = z.strictObject({
  label: z.string().trim().min(1).max(60).optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  status: z.enum(['planned', 'active', 'closed']).optional(),
});
export const termListQuery = z.object({ academicYearId: uuid.optional(), programmeVersionId: uuid.optional() });

const eventType = z.enum(['teaching', 'holiday', 'vacation', 'exam_window', 'ia_window', 'registration', 'result_date', 'other']);
export const eventCreate = z
  .strictObject({
    academicYearId: uuid,
    programmeVersionId: uuid.optional(),
    eventType,
    title: z.string().trim().min(2).max(200),
    startDate: isoDate,
    endDate: isoDate,
    notes: z.string().trim().max(1000).optional(),
  })
  .refine((e) => e.endDate >= e.startDate, { path: ['endDate'], message: 'must be on or after the start date' });
export const eventUpdate = z.strictObject({
  eventType: eventType.optional(),
  title: z.string().trim().min(2).max(200).optional(),
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  status: status.optional(),
});
export const eventListQuery = z.object({
  academicYearId: uuid.optional(),
  institutionId: uuid.optional(),
  eventType: eventType.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  status: status.optional(),
});

export type UnitCreate = z.infer<typeof unitCreate>;
export type UnitUpdate = z.infer<typeof unitUpdate>;
export type TopicCreate = z.infer<typeof topicCreate>;
export type TopicUpdate = z.infer<typeof topicUpdate>;
export type ProgrammeOutcomeCreate = z.infer<typeof programmeOutcomeCreate>;
export type ProgrammeOutcomeUpdate = z.infer<typeof programmeOutcomeUpdate>;
export type CourseOutcomeCreate = z.infer<typeof courseOutcomeCreate>;
export type CourseOutcomeUpdate = z.infer<typeof courseOutcomeUpdate>;
export type MappingsReplace = z.infer<typeof mappingsReplace>;
export type YearCreate = z.infer<typeof yearCreate>;
export type YearUpdate = z.infer<typeof yearUpdate>;
export type TermCreate = z.infer<typeof termCreate>;
export type TermUpdate = z.infer<typeof termUpdate>;
export type EventCreate = z.infer<typeof eventCreate>;
export type EventUpdate = z.infer<typeof eventUpdate>;
