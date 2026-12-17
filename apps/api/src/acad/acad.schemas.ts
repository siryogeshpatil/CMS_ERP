import { z } from 'zod';
import { name, uuid } from '../common/validation';

const status = z.enum(['active', 'inactive']);
const versionStatus = z.enum(['draft', 'published', 'retired']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const search = z.string().trim().max(100).optional();
const longCode = z.string().trim().regex(/^[A-Za-z0-9_.-]{2,40}$/, 'letters, digits, _ . or -, 2 to 40 characters');
const shortCode = z.string().trim().regex(/^[A-Za-z0-9_-]{2,32}$/, 'letters, digits, _ or -, 2 to 32 characters');
const longName = z.string().trim().min(2).max(300);
const note = z.string().trim().max(2000);
const year = z.number().int().min(1950).max(2200);
const credits = z.number().min(0).max(60);

// ------------------------------------------------------------ categories
export const categoryCreate = z.strictObject({ groupId: uuid, code: shortCode, name });
export const categoryUpdate = z.strictObject({ name: name.optional(), status: status.optional() });
export const categoryListQuery = z.object({ groupId: uuid.optional(), status: status.optional() });

// ----------------------------------------------------------- regulations
export const regulationCreate = z.strictObject({
  groupId: uuid,
  authorityId: uuid,
  code: longCode,
  name: longName,
  description: note.optional(),
});
export const regulationUpdate = z.strictObject({
  name: longName.optional(),
  description: note.nullable().optional(),
  status: status.optional(),
});
export const regulationListQuery = z.object({
  groupId: uuid.optional(),
  authorityId: uuid.optional(),
  status: status.optional(),
  q: search,
});

// Rules are checked against the rules schema in the service, so its errors carry full paths.
export const regulationVersionCreate = z.strictObject({
  regulationId: uuid,
  effectiveFrom: isoDate,
  rules: z.record(z.string(), z.unknown()).optional(),
  copyFromVersionId: uuid.optional(),
  ordinanceRef: z.string().trim().max(300).optional(),
  notes: note.optional(),
});
export const regulationVersionUpdate = z.strictObject({
  effectiveFrom: isoDate.optional(),
  rules: z.record(z.string(), z.unknown()).optional(),
  ordinanceRef: z.string().trim().max(300).nullable().optional(),
  notes: note.nullable().optional(),
});
export const regulationVersionListQuery = z.object({ regulationId: uuid.optional(), status: versionStatus.optional() });

const headScore = z.strictObject({ obtained: z.number().min(0), max: z.number().positive() });
export const rulePreview = z.strictObject({
  samples: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(60),
        heads: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), headScore),
        attendancePercent: z.number().min(0).max(100).optional(),
      }),
    )
    .min(1)
    .max(50),
});

// ------------------------------------------------------------ programmes
export const programmeCreate = z.strictObject({
  institutionId: uuid,
  departmentId: uuid.optional(),
  categoryId: uuid,
  authorityId: uuid.optional(),
  code: longCode,
  name: longName,
});
export const programmeUpdate = z.strictObject({
  name: longName.optional(),
  departmentId: uuid.nullable().optional(),
  authorityId: uuid.nullable().optional(),
  status: status.optional(),
});
export const programmeListQuery = z.object({
  institutionId: uuid.optional(),
  departmentId: uuid.optional(),
  categoryId: uuid.optional(),
  status: status.optional(),
  q: search,
});

const structureType = z.enum(['annual', 'semester', 'trimester', 'term', 'module', 'credit', 'custom']);
const versionFields = {
  versionLabel: z.string().trim().regex(/^[A-Za-z0-9 _./()-]{1,40}$/, 'up to 40 letters, digits, spaces or _ . / ( ) -'),
  regulationVersionId: uuid,
  structureType,
  periodCount: z.number().int().min(1).max(40),
  durationValue: z.number().positive().max(9999),
  durationUnit: z.enum(['weeks', 'months', 'years', 'hours']),
  minCredits: z.number().min(0).max(9999).default(0),
  appliesFromBatch: year,
  appliesToBatch: year.nullable().optional(),
};
export const programmeVersionCreate = z
  .strictObject({
    programmeId: uuid,
    ...versionFields,
    /** Creates periods 1..periodCount named "<periodLabel> n" (e.g. "Semester 1"). */
    periodLabel: z.string().trim().min(1).max(40).optional(),
  })
  .refine((v) => v.appliesToBatch == null || v.appliesToBatch >= v.appliesFromBatch, {
    path: ['appliesToBatch'],
    message: 'must be the same as or after appliesFromBatch',
  });
export const programmeVersionUpdate = z.strictObject({
  versionLabel: versionFields.versionLabel.optional(),
  regulationVersionId: uuid.optional(),
  structureType: structureType.optional(),
  periodCount: versionFields.periodCount.optional(),
  durationValue: versionFields.durationValue.optional(),
  durationUnit: versionFields.durationUnit.optional(),
  minCredits: z.number().min(0).max(9999).optional(),
  appliesFromBatch: year.optional(),
  appliesToBatch: year.nullable().optional(),
});
export const programmeVersionListQuery = z.object({ programmeId: uuid.optional(), status: versionStatus.optional() });

export const periodCreate = z.strictObject({
  seqNo: z.number().int().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  creditsRequired: z.number().min(0).max(999).nullable().optional(),
});
export const periodUpdate = z.strictObject({
  label: z.string().trim().min(1).max(60).optional(),
  creditsRequired: z.number().min(0).max(999).nullable().optional(),
});

export const curriculumCreate = z
  .strictObject({
    subjectId: uuid,
    isElective: z.boolean().default(false),
    electiveGroup: z.string().trim().regex(/^[A-Za-z0-9 _-]{1,40}$/).nullable().optional(),
    creditsOverride: credits.nullable().optional(),
  })
  .refine((v) => v.isElective || !v.electiveGroup, { path: ['electiveGroup'], message: 'only electives have a group' });

// -------------------------------------------------------------- subjects
const ltp = z
  .strictObject({
    lecture: z.number().min(0).max(40).optional(),
    tutorial: z.number().min(0).max(40).optional(),
    practical: z.number().min(0).max(40).optional(),
  })
  .default({});
const subjectType = z.enum(['theory', 'practical', 'theory_practical', 'project', 'internship', 'seminar', 'fieldwork', 'other']);
export const subjectCreate = z.strictObject({
  institutionId: uuid,
  departmentId: uuid.optional(),
  code: longCode,
  name: longName,
  subjectType,
  credits: credits.default(0),
  ltpHours: ltp,
});
export const subjectUpdate = z.strictObject({
  name: longName.optional(),
  departmentId: uuid.nullable().optional(),
  subjectType: subjectType.optional(),
  credits: credits.optional(),
  ltpHours: ltp.optional(),
  status: status.optional(),
});
export const subjectListQuery = z.object({
  institutionId: uuid.optional(),
  departmentId: uuid.optional(),
  subjectType: subjectType.optional(),
  status: status.optional(),
  q: search,
});

export type CategoryCreate = z.infer<typeof categoryCreate>;
export type CategoryUpdate = z.infer<typeof categoryUpdate>;
export type RegulationCreate = z.infer<typeof regulationCreate>;
export type RegulationUpdate = z.infer<typeof regulationUpdate>;
export type RegulationVersionCreate = z.infer<typeof regulationVersionCreate>;
export type RegulationVersionUpdate = z.infer<typeof regulationVersionUpdate>;
export type RulePreview = z.infer<typeof rulePreview>;
export type ProgrammeCreate = z.infer<typeof programmeCreate>;
export type ProgrammeUpdate = z.infer<typeof programmeUpdate>;
export type ProgrammeVersionCreate = z.infer<typeof programmeVersionCreate>;
export type ProgrammeVersionUpdate = z.infer<typeof programmeVersionUpdate>;
export type PeriodCreate = z.infer<typeof periodCreate>;
export type PeriodUpdate = z.infer<typeof periodUpdate>;
export type CurriculumCreate = z.infer<typeof curriculumCreate>;
export type SubjectCreate = z.infer<typeof subjectCreate>;
export type SubjectUpdate = z.infer<typeof subjectUpdate>;
