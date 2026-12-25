import { z } from 'zod';
import { updateOf, uuid } from '../common/validation';

const codeOf = (max: number) => z.string().trim().regex(new RegExp(`^[A-Za-z0-9_.-]{1,${max}}$`), `letters, digits, '.', '_' or '-', up to ${max} characters`);

export const frameworkCreate = z.strictObject({
  groupId: uuid,
  // Leave out for a framework every institution of the group uses.
  institutionId: uuid.nullable().optional(),
  code: z.string().trim().regex(/^[A-Za-z0-9_.-]{2,40}$/, "letters, digits, '.', '_' or '-', 2 to 40 characters"),
  name: z.string().trim().min(2).max(200),
  body: z.string().trim().min(2).max(100),
  unit: z.enum(['institution', 'programme']),
  description: z.string().trim().max(2000).default(''),
});
export const frameworkUpdate = updateOf(frameworkCreate.omit({ groupId: true, institutionId: true, code: true }));
export const frameworkQuery = z.object({ institutionId: uuid.optional() });

export const versionCreate = z.strictObject({ label: z.string().trim().min(1).max(100), copyFrom: uuid.optional() });
export const versionUpdate = z.strictObject({ label: z.string().trim().min(1).max(100) });

export const criterionCreate = z.strictObject({
  code: codeOf(20),
  title: z.string().trim().min(2).max(300),
  parentId: uuid.nullable().optional(),
  seq: z.number().int().min(0).max(9999).default(0),
});
export const criterionUpdate = updateOf(criterionCreate);

export const metricCreate = z.strictObject({
  code: codeOf(20),
  title: z.string().trim().min(2).max(500),
  kind: z.enum(['quantitative', 'qualitative']),
  valueType: z.enum(['number', 'percent', 'text', 'yes_no']),
  unit: z.string().trim().max(40).default(''),
  weightage: z.number().min(0).max(100000).nullable().default(null),
  description: z.string().trim().max(4000).default(''),
  seq: z.number().int().min(0).max(9999).default(0),
});
export const metricUpdate = updateOf(metricCreate);

export const workspaceQuery = z.object({ versionId: uuid, institutionId: uuid, academicYearId: uuid, programmeId: uuid.optional() });

export const valuePut = z.strictObject({
  metricId: uuid,
  institutionId: uuid,
  academicYearId: uuid,
  programmeId: uuid.nullable().optional(),
  value: z.union([z.number().min(-1e12).max(1e12), z.string().max(20000), z.boolean()]),
  notes: z.string().trim().max(2000).default(''),
});

export const evidenceQuery = z.object({ institutionId: uuid, academicYearId: uuid.optional() });
export const evidenceCreate = z
  .strictObject({
    institutionId: uuid,
    academicYearId: uuid,
    programmeId: uuid.nullable().optional(),
    title: z.string().trim().min(2).max(300),
    description: z.string().trim().max(2000).default(''),
    fileId: uuid.nullable().optional(),
    url: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, 'a link starting with https://').nullable().optional(),
    metricIds: z.array(uuid).max(50).default([]),
  })
  .refine((e) => !!e.fileId || !!e.url, { message: 'attach a file or give a link', path: ['fileId'] });
export const evidenceMetricsPut = z.strictObject({ metricIds: z.array(uuid).max(50) });
export const uploadQuery = z.object({ institutionId: uuid });

export const sourceSet = z.strictObject({ source: z.string().trim().min(1).max(64).nullable() });
export const exportQuery = workspaceQuery.extend({ format: z.enum(['xlsx', 'pdf', 'csv']).default('xlsx') });
