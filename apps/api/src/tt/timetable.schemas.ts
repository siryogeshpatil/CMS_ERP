import { z } from 'zod';
import { uuid } from '../common/validation';

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
export const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, 'time as HH:MM (24-hour)')
  .transform((v) => v.slice(0, 5));
const status = z.enum(['active', 'inactive']);
const kind = z.enum(['lecture', 'tutorial', 'practical']);
const later = <T extends { startTime?: string; endTime?: string }>(v: T) => !v.startTime || !v.endTime || v.endTime > v.startTime;
const laterIssue = { path: ['endTime'], message: 'must be after the start time' };

// ------------------------------------------------------------- rooms
export const roomCreate = z.strictObject({
  institutionId: uuid,
  campusId: uuid.nullable().optional(),
  code: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,32}$/, 'letters, digits, . _ or -, up to 32'),
  name: z.string().trim().min(1).max(200),
  capacity: z.number().int().min(1).max(5000).nullable().optional(),
});
export const roomUpdate = z.strictObject({
  campusId: uuid.nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  capacity: z.number().int().min(1).max(5000).nullable().optional(),
  status: status.optional(),
});
export const roomListQuery = z.object({ institutionId: uuid.optional(), status: status.optional() });

// ------------------------------------------------------------- teaching assignments
export const assignmentCreate = z.strictObject({
  termId: uuid,
  batchId: uuid,
  divisionId: uuid.nullable().optional(),
  subjectId: uuid,
  kind: kind.default('lecture'),
  facultyUserId: uuid,
});
export const assignmentUpdate = z.strictObject({ facultyUserId: uuid.optional(), status: status.optional() });
export const assignmentListQuery = z.object({
  termId: uuid.optional(),
  batchId: uuid.optional(),
  facultyUserId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
  status: status.optional(),
});
export const slotCreate = z
  .strictObject({ weekday: z.number().int().min(1).max(7), startTime: clock, endTime: clock, roomId: uuid.nullable().optional() })
  .refine(later, laterIssue);
export const timetableQuery = z
  .object({ termId: uuid, batchId: uuid.optional(), divisionId: uuid.optional(), facultyUserId: uuid.optional(), roomId: uuid.optional() });
export const generate = z
  .strictObject({ from: isoDate.optional(), to: isoDate.optional(), batchId: uuid.optional() })
  .refine((v) => !v.from || !v.to || v.to >= v.from, { path: ['to'], message: 'must be on or after from' });
export const staffQuery = z.object({ institutionId: uuid });

// ------------------------------------------------------------- lectures
export const lectureCreate = z
  .strictObject({
    assignmentId: uuid,
    lectureDate: isoDate,
    startTime: clock,
    endTime: clock,
    roomId: uuid.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine(later, laterIssue);
export const lectureUpdate = z
  .strictObject({
    lectureDate: isoDate.optional(),
    startTime: clock.optional(),
    endTime: clock.optional(),
    roomId: uuid.nullable().optional(),
    facultyUserId: uuid.optional(),
    topicCovered: z.string().trim().min(2).max(500).optional(),
    topicId: uuid.nullable().optional(),
    /** The teaching plan entry the lecture covered; null to unmark. */
    planItemId: uuid.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine(later, laterIssue);
export const lectureCancel = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const lectureListQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  termId: uuid.optional(),
  batchId: uuid.optional(),
  assignmentId: uuid.optional(),
  facultyUserId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
  status: z.enum(['scheduled', 'completed', 'cancelled']).optional(),
});

export type RoomCreate = z.infer<typeof roomCreate>;
export type RoomUpdate = z.infer<typeof roomUpdate>;
export type AssignmentCreate = z.infer<typeof assignmentCreate>;
export type AssignmentUpdate = z.infer<typeof assignmentUpdate>;
export type SlotCreate = z.infer<typeof slotCreate>;
export type LectureCreate = z.infer<typeof lectureCreate>;
export type LectureUpdate = z.infer<typeof lectureUpdate>;
