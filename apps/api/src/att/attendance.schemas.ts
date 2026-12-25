import { z } from 'zod';
import { uuid } from '../common/validation';

const status = z.enum(['active', 'inactive']);

export const statusCodeCreate = z.strictObject({
  groupId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,8}$/, 'letters, digits, _ or -, up to 8'),
  label: z.string().trim().min(2).max(60),
  kind: z.enum(['present', 'absent', 'excused']),
  sortOrder: z.number().int().min(0).max(100).default(0),
});
export const statusCodeUpdate = z.strictObject({
  label: z.string().trim().min(2).max(60).optional(),
  sortOrder: z.number().int().min(0).max(100).optional(),
  status: status.optional(),
});
export const statusCodeListQuery = z.object({ groupId: uuid.optional(), status: status.optional() });

export const settingsPut = z.strictObject({
  markingWindowHours: z.number().int().min(0).max(720),
  warningMarginPercent: z.number().min(0).max(50),
  /** The workflow correction requests go through; null to decide them directly; left out to keep it as it is. */
  correctionWorkflowId: uuid.nullable().optional(),
});

export const markAttendance = z.strictObject({
  /** Required when the lecture is still scheduled: marking completes it (TTL-04). */
  topicCovered: z.string().trim().min(2).max(500).optional(),
  topicId: uuid.nullable().optional(),
  /** The teaching plan entry taught; it gives the topic covered when that is left out. */
  planItemId: uuid.nullable().optional(),
  /** ATT-05: manual entry today; QR, biometric and import sources tag their marks. */
  source: z.enum(['manual', 'qr', 'biometric', 'import']).default('manual'),
  marks: z
    .array(z.strictObject({ enrolmentId: uuid, statusCodeId: uuid }))
    .min(1)
    .max(2000)
    .refine((m) => new Set(m.map((x) => x.enrolmentId)).size === m.length, 'each student may appear once'),
});

export const correctionCreate = z.strictObject({
  lectureId: uuid,
  enrolmentId: uuid,
  toStatusCodeId: uuid,
  reason: z.string().trim().min(5).max(500),
});
export const correctionDecision = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(500).optional(),
});
export const correctionListQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  mine: z.enum(['true', 'false']).optional(),
});

export const summaryQuery = z
  .object({
    termId: uuid.optional(),
    batchId: uuid.optional(),
    divisionId: uuid.optional(),
    assignmentId: uuid.optional(),
  })
  .refine((q) => !!q.assignmentId || (!!q.termId && !!q.batchId), 'give an assignmentId, or a termId and a batchId');
export const defaulterQuery = z
  .object({
    termId: uuid,
    batchId: uuid,
    divisionId: uuid.optional(),
    /** Override the regulation minimum, for an early-warning list. */
    threshold: z.coerce.number().min(0).max(100).optional(),
  });
export const alertSend = z.strictObject({ termId: uuid, batchId: uuid, divisionId: uuid.optional() });

export type StatusCodeCreate = z.infer<typeof statusCodeCreate>;
export type StatusCodeUpdate = z.infer<typeof statusCodeUpdate>;
export type MarkAttendance = z.infer<typeof markAttendance>;
export type CorrectionCreate = z.infer<typeof correctionCreate>;
export type SettingsPut = z.infer<typeof settingsPut>;
