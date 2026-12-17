import { z } from 'zod';

/**
 * Regulation rules document, schema version 1 (SRS section 9.2).
 * Every academic rule a university's ordinance sets lives here as data, so no
 * grading scale, passing mark or attendance limit is written into code.
 * Unknown keys are refused so a typo cannot silently drop a rule.
 */

const pct = z.number().min(0).max(100);
const roundingMode = z.enum(['half_up', 'half_even', 'up', 'down']);

const band = z.strictObject({
  min: pct,
  grade: z.string().trim().min(1).max(4),
  points: z.number().min(0).max(10),
  description: z.string().max(60).optional(),
});

export const rulesV1 = z
  .strictObject({
    schemaVersion: z.literal(1),
    structure: z.strictObject({
      allowed: z
        .array(z.enum(['annual', 'semester', 'trimester', 'term', 'module', 'credit', 'custom']))
        .min(1)
        .refine((a) => new Set(a).size === a.length, 'structure types must not repeat'),
    }),
    rounding: z.strictObject({
      marks: roundingMode,
      marksDecimals: z.number().int().min(0).max(2),
      sgpaDecimals: z.number().int().min(0).max(3),
      cgpaDecimals: z.number().int().min(0).max(3),
    }),
    gradeScale: z.strictObject({
      basis: z.enum(['percentage']),
      bands: z.array(band).min(2).max(20),
      special: z.array(z.string().trim().min(1).max(4)).max(10).default([]),
    }),
    passing: z.strictObject({
      perHead: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), pct),
      aggregate: pct,
      basis: z.enum(['percentage_of_max']),
    }),
    gpa: z.strictObject({
      method: z.enum(['credit_weighted', 'simple_average']),
      includeFailedInSgpa: z.boolean(),
      cgpa: z.enum(['all_periods_credit_weighted', 'average_of_sgpa']),
    }),
    attendance: z.strictObject({
      minimumPercent: pct,
      condonationPercent: pct,
      basis: z.enum(['per_subject', 'per_period', 'aggregate']),
      excusedCountsAsPresent: z.boolean(),
    }),
    grace: z.strictObject({
      maxPerSubject: z.number().min(0).max(100),
      maxPerPeriod: z.number().min(0).max(1000),
      onlyToPass: z.boolean(),
    }),
    progression: z.strictObject({
      atkt: z
        .strictObject({
          maxBacklogs: z.number().int().min(0).max(100),
          mustClearBeforePeriod: z.number().int().min(1).max(40).nullable(),
        })
        .nullable(),
    }),
    revaluation: z.strictObject({
      windowDays: z.number().int().min(0).max(365),
      rule: z.enum(['higher_of', 'latest', 'average']),
      minChangeToApply: z.number().min(0).max(100),
    }),
    improvement: z.strictObject({
      rule: z.enum(['best_of', 'latest', 'not_allowed']),
      maxAttempts: z.number().int().min(0).max(10),
    }),
    completion: z.strictObject({
      minCredits: z.number().min(0).max(1000),
      maxDurationFactor: z.number().min(1).max(5),
    }),
  })
  .superRefine((r, ctx) => {
    const bands = r.gradeScale.bands;
    for (let i = 1; i < bands.length; i++) {
      if (bands[i].min >= bands[i - 1].min) {
        ctx.addIssue({ code: 'custom', path: ['gradeScale', 'bands', i, 'min'], message: 'bands must be listed from highest to lowest minimum' });
      }
      if (bands[i].points > bands[i - 1].points) {
        ctx.addIssue({ code: 'custom', path: ['gradeScale', 'bands', i, 'points'], message: 'grade points must not rise as the minimum falls' });
      }
    }
    if (bands[bands.length - 1]?.min !== 0) {
      ctx.addIssue({ code: 'custom', path: ['gradeScale', 'bands'], message: 'the lowest band must start at 0 so every score gets a grade' });
    }
    const grades = [...bands.map((b) => b.grade), ...r.gradeScale.special];
    if (new Set(grades).size !== grades.length) {
      ctx.addIssue({ code: 'custom', path: ['gradeScale'], message: 'grade letters must be unique, including special grades' });
    }
    if (r.attendance.condonationPercent > r.attendance.minimumPercent) {
      ctx.addIssue({ code: 'custom', path: ['attendance', 'condonationPercent'], message: 'condonation cannot exceed the minimum attendance' });
    }
    if (r.grace.maxPerSubject > r.grace.maxPerPeriod) {
      ctx.addIssue({ code: 'custom', path: ['grace', 'maxPerSubject'], message: 'grace per subject cannot exceed grace per period' });
    }
  });

export type RulesV1 = z.infer<typeof rulesV1>;

/** The example from SRS 9.2, offered as a starting point for a new draft. Illustrative only. */
export const RULES_TEMPLATE: RulesV1 = {
  schemaVersion: 1,
  structure: { allowed: ['semester'] },
  rounding: { marks: 'half_up', marksDecimals: 0, sgpaDecimals: 2, cgpaDecimals: 2 },
  gradeScale: {
    basis: 'percentage',
    bands: [
      { min: 90, grade: 'O', points: 10 },
      { min: 80, grade: 'A+', points: 9 },
      { min: 70, grade: 'A', points: 8 },
      { min: 60, grade: 'B+', points: 7 },
      { min: 55, grade: 'B', points: 6 },
      { min: 50, grade: 'C', points: 5 },
      { min: 40, grade: 'P', points: 4 },
      { min: 0, grade: 'F', points: 0 },
    ],
    special: ['AB', 'W', 'I'],
  },
  passing: { perHead: { internal: 40, external: 40 }, aggregate: 40, basis: 'percentage_of_max' },
  gpa: { method: 'credit_weighted', includeFailedInSgpa: false, cgpa: 'all_periods_credit_weighted' },
  attendance: { minimumPercent: 75, condonationPercent: 10, basis: 'per_subject', excusedCountsAsPresent: true },
  grace: { maxPerSubject: 5, maxPerPeriod: 10, onlyToPass: true },
  progression: { atkt: { maxBacklogs: 4, mustClearBeforePeriod: 5 } },
  revaluation: { windowDays: 15, rule: 'higher_of', minChangeToApply: 0 },
  improvement: { rule: 'best_of', maxAttempts: 1 },
  completion: { minCredits: 132, maxDurationFactor: 2 },
};

/** A grade for a percentage under these rules. Used by the rule preview. */
export function gradeFor(rules: RulesV1, percent: number): { grade: string; points: number } {
  const b = rules.gradeScale.bands.find((x) => percent >= x.min) ?? rules.gradeScale.bands[rules.gradeScale.bands.length - 1];
  return { grade: b.grade, points: b.points };
}
