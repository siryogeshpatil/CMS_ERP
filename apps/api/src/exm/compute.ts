import { z } from 'zod';
import type { RulesV1 } from '../acad/rules';

/**
 * IAS-02 and RES-01 as pure functions: how a head is worked out from its components, and how a
 * student's period result follows from the heads and the regulation version. No limit, weight or
 * grade lives here; everything comes from the scheme or the regulation.
 */

const headKey = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/);
export const headRule = z
  .strictObject({
    formula: z.enum(['sum', 'scaled', 'weighted', 'best_n', 'average']),
    outOf: z.number().positive().max(1000),
    n: z.number().int().min(1).max(50).optional(),
  })
  .refine((h) => (h.formula === 'best_n') === (h.n !== undefined), { path: ['n'], message: 'give n for best_n, and only then' });
export const schemeHeads = z.record(headKey, headRule).refine((h) => Object.keys(h).length >= 1 && Object.keys(h).length <= 10, 'one to ten heads');
export type HeadRule = z.infer<typeof headRule>;
export type SchemeHeads = z.infer<typeof schemeHeads>;

export interface ComponentScore {
  max: number;
  weight: number | null;
  attendance: 'present' | 'absent' | 'exempt';
  marks: number | null;
}

/** Checks a scheme can be approved: each head has components and its formula fits them. */
export function schemeProblems(heads: SchemeHeads, components: { head: string; name: string; max: number; weight: number | null }[]): string[] {
  const out: string[] = [];
  for (const c of components) if (!heads[c.head]) out.push(`${c.name} counts towards "${c.head}", which this scheme has no rule for`);
  for (const [head, rule] of Object.entries(heads)) {
    const list = components.filter((c) => c.head === head);
    if (!list.length) {
      out.push(`"${head}" has no components`);
      continue;
    }
    if (rule.formula === 'sum') {
      const total = list.reduce((t, c) => t + c.max, 0);
      if (Math.abs(total - rule.outOf) > 1e-9) out.push(`"${head}" adds its components, so their maximums must total ${rule.outOf} (they total ${total})`);
    }
    if (rule.formula === 'weighted') {
      if (list.some((c) => c.weight === null)) out.push(`"${head}" is weighted, so every component needs a weight`);
      else if (Math.abs(list.reduce((t, c) => t + (c.weight ?? 0), 0) - 100) > 1e-9) out.push(`the weights in "${head}" must add up to 100`);
    }
    if (rule.formula === 'best_n' && rule.n! > list.length) out.push(`"${head}" takes the best ${rule.n} but has only ${list.length} components`);
  }
  return out;
}

/** A head's marks out of `outOf`. Exempt components are left out; absent counts as zero. */
export function headScore(rule: HeadRule, scores: ComponentScore[]): { obtained: number; absent: boolean; counted: number } {
  const used = scores.filter((s) => s.attendance !== 'exempt');
  if (!used.length) return { obtained: 0, absent: false, counted: 0 };
  const absent = used.every((s) => s.attendance === 'absent');
  const value = (s: ComponentScore) => (s.attendance === 'absent' ? 0 : (s.marks ?? 0));
  const ratio = (list: ComponentScore[]) => list.reduce((t, s) => t + value(s), 0) / list.reduce((t, s) => t + s.max, 0);
  let fraction: number;
  switch (rule.formula) {
    case 'sum':
    case 'scaled':
      fraction = ratio(used);
      break;
    case 'weighted': {
      const w = used.reduce((t, s) => t + (s.weight ?? 0), 0);
      fraction = used.reduce((t, s) => t + (value(s) / s.max) * (s.weight ?? 0), 0) / w;
      break;
    }
    case 'best_n': {
      const best = [...used].sort((a, b) => value(b) / b.max - value(a) / a.max).slice(0, rule.n);
      fraction = ratio(best);
      break;
    }
    case 'average':
      fraction = used.reduce((t, s) => t + value(s) / s.max, 0) / used.length;
      break;
  }
  return { obtained: fraction * rule.outOf, absent, counted: used.length };
}

export function roundTo(x: number, decimals: number, mode: RulesV1['rounding']['marks']): number {
  const f = 10 ** decimals;
  const v = x * f;
  let r: number;
  if (mode === 'up') r = Math.ceil(v - 1e-9);
  else if (mode === 'down') r = Math.floor(v + 1e-9);
  else if (mode === 'half_even') {
    const fl = Math.floor(v);
    const diff = v - fl;
    r = Math.abs(diff - 0.5) < 1e-9 ? (fl % 2 === 0 ? fl : fl + 1) : Math.round(v);
  } else r = Math.floor(v + 0.5 + 1e-9);
  return r / f;
}

export interface SubjectInput {
  subjectId: string;
  code: string;
  name: string;
  credits: number;
  /** Per head: the rule and the student's component scores. */
  heads: Record<string, { rule: HeadRule; scores: ComponentScore[] }>;
  /** True when the student has no entry yet for some component (joined late, for example). */
  missing: boolean;
}

export interface SubjectResult {
  subjectId: string;
  code: string;
  name: string;
  credits: number;
  taken: boolean;
  withheld: boolean;
  heads: Record<string, { obtained: number; outOf: number; percent: number; minimum: number | null; passed: boolean; absent: boolean }>;
  total: number;
  max: number;
  grace: number;
  percent: number;
  passed: boolean;
  grade: string;
  points: number;
}

const pctOf = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);

/** One period's subjects for one student, including grace within the regulation's limits. */
export function periodSubjects(rules: RulesV1, subjects: SubjectInput[]): SubjectResult[] {
  const r = rules.rounding;
  const round = (x: number) => roundTo(x, r.marksDecimals, r.marks);
  const failBand = rules.gradeScale.bands[rules.gradeScale.bands.length - 1];
  const absentGrade = rules.gradeScale.special.includes('AB') ? 'AB' : failBand.grade;

  const results: (SubjectResult & { need: number | null })[] = subjects.map((s) => {
    const heads: SubjectResult['heads'] = {};
    let taken = false;
    for (const [head, { rule, scores }] of Object.entries(s.heads)) {
      const h = headScore(rule, scores);
      if (h.counted) taken = true;
      const obtained = round(h.obtained);
      const minimum = rules.passing.perHead[head] ?? null;
      const percent = pctOf(obtained, rule.outOf);
      heads[head] = { obtained, outOf: rule.outOf, percent: round(percent), minimum, passed: minimum === null || percent >= minimum - 1e-9, absent: h.absent };
    }
    const total = Object.values(heads).reduce((t, h) => t + h.obtained, 0);
    const max = Object.values(heads).reduce((t, h) => t + h.outOf, 0);
    const percent = pctOf(total, max);
    const passed = Object.values(heads).every((h) => h.passed) && percent >= rules.passing.aggregate - 1e-9;
    // Marks needed to pass: each failing head's shortfall, or the aggregate shortfall if larger.
    let need: number | null = null;
    if (!passed && !Object.values(heads).some((h) => h.absent)) {
      const headNeed = Object.values(heads).reduce((t, h) => t + (h.passed ? 0 : (h.minimum! / 100) * h.outOf - h.obtained), 0);
      const aggNeed = (rules.passing.aggregate / 100) * max - total;
      need = roundTo(Math.max(headNeed, aggNeed, 0), r.marksDecimals, 'up');
    }
    return {
      subjectId: s.subjectId, code: s.code, name: s.name, credits: s.credits, taken, withheld: s.missing,
      heads, total: round(total), max, grace: 0, percent: round(percent), passed, grade: '', points: 0, need,
    };
  });

  // Grace goes to the subjects that need the least first, within the per-subject and per-period limits.
  let budget = rules.grace.maxPerPeriod;
  for (const s of [...results].filter((x) => x.taken && !x.withheld && x.need !== null).sort((a, b) => a.need! - b.need!)) {
    if (s.need! <= rules.grace.maxPerSubject && s.need! <= budget) {
      budget -= s.need!;
      s.grace = s.need!;
      s.passed = true;
      for (const h of Object.values(s.heads)) if (!h.passed) h.passed = true;
    }
  }

  return results.map(({ need: _n, ...s }) => {
    const allAbsent = Object.values(s.heads).length > 0 && Object.values(s.heads).some((h) => h.absent);
    const percent = pctOf(s.total + s.grace, s.max);
    let grade = failBand.grade;
    let points = failBand.points;
    if (s.passed) {
      const b = rules.gradeScale.bands.find((x) => percent >= x.min - 1e-9) ?? failBand;
      grade = b.grade;
      points = b.points;
    } else if (allAbsent) grade = absentGrade;
    return { ...s, percent: round(percent), grade, points };
  });
}

export function gpa(rules: RulesV1, subjects: { credits: number; points: number; passed: boolean }[], decimals: number): number | null {
  const used = rules.gpa.includeFailedInSgpa ? subjects : subjects.filter((s) => s.passed);
  if (!used.length) return null;
  const value =
    rules.gpa.method === 'credit_weighted'
      ? (() => {
          const c = used.reduce((t, s) => t + s.credits, 0);
          return c > 0 ? used.reduce((t, s) => t + s.points * s.credits, 0) / c : null;
        })()
      : used.reduce((t, s) => t + s.points, 0) / used.length;
  return value === null ? null : roundTo(value, decimals, 'half_up');
}

export interface PeriodOutcome {
  status: 'pass' | 'atkt' | 'fail' | 'withheld';
  sgpa: number | null;
  cgpa: number | null;
  creditsAttempted: number;
  creditsEarned: number;
  backlogs: number;
}

/**
 * The student's standing for the period. `earlier` are the subjects from their published
 * results for other periods, used for CGPA and the backlog count.
 */
export function periodOutcome(
  rules: RulesV1,
  subjects: SubjectResult[],
  earlier: { sgpa: number | null; subjects: { credits: number; points: number; passed: boolean; taken: boolean; withheld: boolean }[] }[],
): PeriodOutcome {
  const taken = subjects.filter((s) => s.taken && !s.withheld);
  const withheld = subjects.some((s) => s.withheld);
  const failedNow = taken.filter((s) => !s.passed).length;
  const failedBefore = earlier.flatMap((e) => e.subjects).filter((s) => s.taken && !s.withheld && !s.passed).length;
  const backlogs = failedNow + failedBefore;
  const sgpa = gpa(rules, taken, rules.rounding.sgpaDecimals);
  let cgpa: number | null;
  if (rules.gpa.cgpa === 'average_of_sgpa') {
    const all = [...earlier.map((e) => e.sgpa), sgpa].filter((x): x is number => x !== null);
    cgpa = all.length ? roundTo(all.reduce((t, x) => t + x, 0) / all.length, rules.rounding.cgpaDecimals, 'half_up') : null;
  } else {
    cgpa = gpa(rules, [...earlier.flatMap((e) => e.subjects).filter((s) => s.taken && !s.withheld), ...taken], rules.rounding.cgpaDecimals);
  }
  let status: PeriodOutcome['status'];
  if (withheld) status = 'withheld';
  else if (backlogs === 0) status = 'pass';
  else if (rules.progression.atkt && backlogs <= rules.progression.atkt.maxBacklogs) status = 'atkt';
  else status = 'fail';
  return {
    status,
    sgpa,
    cgpa,
    creditsAttempted: taken.reduce((t, s) => t + s.credits, 0),
    creditsEarned: taken.filter((s) => s.passed).reduce((t, s) => t + s.credits, 0),
    backlogs,
  };
}
