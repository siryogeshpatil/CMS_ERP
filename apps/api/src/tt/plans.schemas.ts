import { z } from 'zod';
import { updateOf, uuid } from '../common/validation';
import { isoDate } from './timetable.schemas';

export const itemCreate = z.strictObject({
  /** A topic of the subject's syllabus; the title defaults to the topic's. */
  topicId: uuid.nullable().optional(),
  title: z.string().trim().min(2).max(300).optional(),
  plannedOn: isoDate,
  lectures: z.number().int().min(1).max(30).default(1),
  method: z.string().trim().max(100).default(''),
  notes: z.string().trim().max(1000).default(''),
  /** Where it goes in the plan; left out, it goes at the end. */
  seq: z.number().int().min(1).max(500).optional(),
});
export const itemUpdate = updateOf(itemCreate.omit({ seq: true }).extend({ seq: z.number().int().min(1).max(500) }));
export const returnPlan = z.strictObject({ note: z.string().trim().min(2).max(1000) });
export const planListQuery = z.object({
  institutionId: uuid,
  termId: uuid.optional(),
  status: z.enum(['none', 'draft', 'submitted', 'approved', 'returned']).optional(),
  mine: z.enum(['true', 'false']).optional(),
  /** Only classes with entries due and not yet covered. */
  behind: z.enum(['true', 'false']).optional(),
});

export type ItemCreate = z.infer<typeof itemCreate>;
export type ItemUpdate = z.infer<typeof itemUpdate>;

export const planCopy = z.strictObject({ fromPlanId: uuid });
