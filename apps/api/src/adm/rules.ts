import { z } from 'zod';

const inputKey = z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'lower-case letters, digits and _');
const categoryCode = z.string().regex(/^[A-Za-z0-9_-]{1,16}$/);

/**
 * Admission rules v1 (ADM-02), stored on the cycle and frozen when it opens:
 * - inputs: the scores an applicant gives (qualifying exam %, entrance score…), each with a maximum;
 * - eligibility: minimum per input, optionally relaxed per category code, and an optional age range;
 * - merit: a weighted sum of inputs scaled to 0–100, with ordered tie-breakers.
 * There is no free-form formula: every rule is data the API checks.
 */
export const admissionRulesV1 = z
  .strictObject({
    version: z.literal(1),
    inputs: z
      .array(
        z.strictObject({
          key: inputKey,
          label: z.string().trim().min(2).max(100),
          max: z.number().positive().max(100000),
          required: z.boolean().default(true),
        }),
      )
      .min(1)
      .max(20),
    eligibility: z.strictObject({
      minimums: z
        .array(
          z.strictObject({
            input: inputKey,
            min: z.number().min(0),
            relaxed: z.record(categoryCode, z.number().min(0)).default({}),
          }),
        )
        .max(20)
        .default([]),
      minAge: z.number().int().min(10).max(80).optional(),
      maxAge: z.number().int().min(10).max(100).optional(),
      ageOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
    merit: z.strictObject({
      components: z.array(z.strictObject({ input: inputKey, weight: z.number().positive().max(100) })).min(1).max(20),
      tieBreakers: z
        .array(z.union([z.strictObject({ input: inputKey }), z.literal('date_of_birth_older_first')]))
        .max(5)
        .default(['date_of_birth_older_first']),
    }),
    /** Documents the applicant uploads; the office accepts each before verifying the application. */
    documents: z
      .array(
        z.strictObject({
          code: inputKey,
          label: z.string().trim().min(2).max(100),
          required: z.boolean().default(true),
          /** Asked only of applicants in these category codes (a caste certificate, say); empty asks everyone. */
          categories: z.array(categoryCode).max(20).default([]),
        }),
      )
      .max(20)
      .default([]),
  })
  .superRefine((r, ctx) => {
    const keys = new Map(r.inputs.map((i) => [i.key, i]));
    if (keys.size !== r.inputs.length) ctx.addIssue({ code: 'custom', path: ['inputs'], message: 'each input key may appear once' });
    const known = (path: (string | number)[], key: string) => {
      if (!keys.has(key)) ctx.addIssue({ code: 'custom', path, message: `no input called ${key}` });
    };
    r.eligibility.minimums.forEach((m, i) => {
      known(['eligibility', 'minimums', i, 'input'], m.input);
      const max = keys.get(m.input)?.max;
      if (max !== undefined && (m.min > max || Object.values(m.relaxed).some((v) => v > max))) {
        ctx.addIssue({ code: 'custom', path: ['eligibility', 'minimums', i, 'min'], message: `cannot exceed the input's maximum (${max})` });
      }
      if (Object.values(m.relaxed).some((v) => v > m.min)) {
        ctx.addIssue({ code: 'custom', path: ['eligibility', 'minimums', i, 'relaxed'], message: 'a relaxed minimum must be lower than the general one' });
      }
    });
    r.merit.components.forEach((c, i) => known(['merit', 'components', i, 'input'], c.input));
    r.merit.tieBreakers.forEach((t, i) => typeof t === 'object' && known(['merit', 'tieBreakers', i, 'input'], t.input));
    const total = r.merit.components.reduce((s, c) => s + c.weight, 0);
    if (Math.abs(total - 100) > 1e-9) ctx.addIssue({ code: 'custom', path: ['merit', 'components'], message: `weights must add up to 100 (now ${total})` });
    if (new Set(r.documents.map((d) => d.code)).size !== r.documents.length) {
      ctx.addIssue({ code: 'custom', path: ['documents'], message: 'each document code may appear once' });
    }
    if (r.eligibility.minAge !== undefined && r.eligibility.maxAge !== undefined && r.eligibility.minAge > r.eligibility.maxAge) {
      ctx.addIssue({ code: 'custom', path: ['eligibility', 'maxAge'], message: 'must not be below the minimum age' });
    }
  });

export type AdmissionRules = z.infer<typeof admissionRulesV1>;

/** A starting point the admin edits; not a rule anyone is bound by. */
export const ADMISSION_RULES_TEMPLATE: AdmissionRules = {
  version: 1,
  inputs: [{ key: 'qualifying_percentage', label: 'Qualifying examination percentage', max: 100, required: true }],
  eligibility: { minimums: [{ input: 'qualifying_percentage', min: 45, relaxed: {} }] },
  merit: { components: [{ input: 'qualifying_percentage', weight: 100 }], tieBreakers: ['date_of_birth_older_first'] },
  documents: [],
};

/** Checks an applicant's input values against the rules; returns field errors. */
export function checkInputs(rules: AdmissionRules, values: Record<string, unknown>): { path: string; message: string }[] {
  const errors: { path: string; message: string }[] = [];
  const keys = new Set(rules.inputs.map((i) => i.key));
  for (const k of Object.keys(values)) if (!keys.has(k)) errors.push({ path: `inputs.${k}`, message: 'not an input of this admission cycle' });
  for (const i of rules.inputs) {
    const v = values[i.key];
    if (v === undefined || v === null) {
      if (i.required) errors.push({ path: `inputs.${i.key}`, message: `${i.label} is required` });
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > i.max) {
      errors.push({ path: `inputs.${i.key}`, message: `${i.label} must be a number from 0 to ${i.max}` });
    }
  }
  return errors;
}

/** Whole years between two YYYY-MM-DD dates. */
export function ageOn(dob: string, on: string): number {
  const [y1, m1, d1] = dob.split('-').map(Number);
  const [y2, m2, d2] = on.split('-').map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

/** Eligibility with the reasons an applicant falls short (empty when eligible). */
export function eligibility(
  rules: AdmissionRules,
  a: { inputs: Record<string, number>; categoryCode: string | null; dateOfBirth: string },
  defaultAgeOn: string,
): string[] {
  const reasons: string[] = [];
  const label = new Map(rules.inputs.map((i) => [i.key, i.label]));
  for (const m of rules.eligibility.minimums) {
    const relaxed = a.categoryCode ? m.relaxed[a.categoryCode] : undefined;
    const min = relaxed ?? m.min;
    const v = a.inputs[m.input];
    if (v === undefined || v < min) reasons.push(`${label.get(m.input)} ${v ?? 'missing'} is below the minimum of ${min}`);
  }
  const on = rules.eligibility.ageOn ?? defaultAgeOn;
  const age = ageOn(a.dateOfBirth, on);
  if (rules.eligibility.minAge !== undefined && age < rules.eligibility.minAge) reasons.push(`age ${age} on ${on} is below ${rules.eligibility.minAge}`);
  if (rules.eligibility.maxAge !== undefined && age > rules.eligibility.maxAge) reasons.push(`age ${age} on ${on} is above ${rules.eligibility.maxAge}`);
  return reasons;
}

/** Weighted merit score on a 0–100 scale, rounded to 4 decimals. */
export function meritScore(rules: AdmissionRules, inputs: Record<string, number>): number {
  const max = new Map(rules.inputs.map((i) => [i.key, i.max]));
  const s = rules.merit.components.reduce((t, c) => t + (c.weight * (inputs[c.input] ?? 0)) / (max.get(c.input) ?? 1), 0);
  return Math.round(s * 10000) / 10000;
}

/** Sort comparator for the merit list: score, then the cycle's tie-breakers, then application number. */
export function meritOrder(rules: AdmissionRules) {
  return (
    a: { score: number; inputs: Record<string, number>; dateOfBirth: string; applicationNo: string },
    b: { score: number; inputs: Record<string, number>; dateOfBirth: string; applicationNo: string },
  ) => {
    if (a.score !== b.score) return b.score - a.score;
    for (const t of rules.merit.tieBreakers) {
      if (t === 'date_of_birth_older_first') {
        if (a.dateOfBirth !== b.dateOfBirth) return a.dateOfBirth < b.dateOfBirth ? -1 : 1;
      } else {
        const x = a.inputs[t.input] ?? 0;
        const y = b.inputs[t.input] ?? 0;
        if (x !== y) return y - x;
      }
    }
    return a.applicationNo < b.applicationNo ? -1 : a.applicationNo > b.applicationNo ? 1 : 0;
  };
}
