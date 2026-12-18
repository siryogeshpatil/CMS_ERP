import Decimal from 'decimal.js';
import { z } from 'zod';
import type { RulesV1 } from '../acad/rules';

/**
 * IAS-02 and RES-01 as pure functions: how a head is worked out from its components, and how a
 * student's period result follows from the heads and the regulation version. No limit, weight or
 * grade lives here; everything comes from the scheme or the regulation.
 *
 * All arithmetic is exact decimal (SRS NFR-15): marks never pass through binary floating point,
 * and rounding happens only where the regulation says, in the mode it names.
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

/** Exact decimals, with far more precision than any marks scheme needs. */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Dec = InstanceType<typeof D>;
const dec = (x: number | Dec) => new D(x);
const ZERO = dec(0);
const HUNDRED = dec(100);
const sum = (xs: Dec[]) => xs.reduce((t, x) => t.plus(x), ZERO);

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
      const total = sum(list.map((c) => dec(c.max)));
      if (!total.eq(rule.outOf)) out.push(`"${head}" adds its components, so their maximums must total ${rule.outOf} (they total ${total.toString()})`);
    }
    if (rule.formula === 'weighted') {
      if (list.some((c) => c.weight === null)) out.push(`"${head}" is weighted, so every component needs a weight`);
      else if (!sum(list.map((c) => dec(c.weight!))).eq(100)) out.push(`the weights in "${head}" must add up to 100`);
    }
    if (rule.formula === 'best_n' && rule.n! > list.length) out.push(`"${head}" takes the best ${rule.n} but has only ${list.length} components`);
  }
  return out;
}

function headScoreExact(rule: HeadRule, scores: ComponentScore[]): { obtained: Dec; absent: boolean; counted: number } {
  const used = scores.filter((s) => s.attendance !== 'exempt');
  if (!used.length) return { obtained: ZERO, absent: false, counted: 0 };
  const absent = used.every((s) => s.attendance === 'absent');
  const value = (s: ComponentScore) => dec(s.attendance === 'absent' ? 0 : (s.marks ?? 0));
  const share = (s: ComponentScore) => value(s).div(s.max);
  const ratio = (list: ComponentScore[]) => sum(list.map(value)).div(sum(list.map((s) => dec(s.max))));
  let fraction: Dec;
  switch (rule.formula) {
    case 'sum':
    case 'scaled':
      fraction = ratio(used);
      break;
    case 'weighted': {
      const w = sum(used.map((s) => dec(s.weight ?? 0)));
      fraction = w.isZero() ? ZERO : sum(used.map((s) => share(s).times(s.weight ?? 0))).div(w);
      break;
    }
    case 'best_n': {
      const best = [...used].sort((a, b) => share(b).comparedTo(share(a))).slice(0, rule.n);
      fraction = ratio(best);
      break;
    }
    case 'average':
      fraction = sum(used.map(share)).div(used.length);
      break;
  }
  return { obtained: fraction.times(rule.outOf), absent, counted: used.length };
}

/** A head's marks out of `outOf`, before rounding. Exempt components are left out; absent counts as zero. */
export function headScore(rule: HeadRule, scores: ComponentScore[]): { obtained: number; absent: boolean; counted: number } {
  const h = headScoreExact(rule, scores);
  return { ...h, obtained: h.obtained.toNumber() };
}

const MODES = {
  half_up: Decimal.ROUND_HALF_UP,
  half_even: Decimal.ROUND_HALF_EVEN,
  up: Decimal.ROUND_UP,
  down: Decimal.ROUND_DOWN,
} as const;

function round(x: Dec, decimals: number, mode: RulesV1['rounding']['marks']): Dec {
  return x.toDecimalPlaces(decimals, MODES[mode]);
}

/** Rounds as the regulation says, exactly (2.675 to 2 places half-up is 2.68). */
export function roundTo(x: number, decimals: number, mode: RulesV1['rounding']['marks']): number {
  return round(dec(x), decimals, mode).toNumber();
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

const pctOf = (a: Dec, b: Dec) => (b.gt(0) ? a.div(b).times(HUNDRED) : ZERO);

/** One period's subjects for one student, including grace within the regulation's limits. */
export function periodSubjects(rules: RulesV1, subjects: SubjectInput[]): SubjectResult[] {
  const r = rules.rounding;
  const marks = (x: Dec) => round(x, r.marksDecimals, r.marks);
  const bands = rules.gradeScale.bands;
  const failBand = bands[bands.length - 1];
  const absentGrade = rules.gradeScale.special.includes('AB') ? 'AB' : failBand.grade;

  type Head = { obtained: Dec; outOf: Dec; percent: Dec; minimum: number | null; passed: boolean; absent: boolean };
  const results = subjects.map((s) => {
    const heads: Record<string, Head> = {};
    let taken = false;
    for (const [head, { rule, scores }] of Object.entries(s.heads)) {
      const h = headScoreExact(rule, scores);
      if (h.counted) taken = true;
      const obtained = marks(h.obtained);
      const outOf = dec(rule.outOf);
      const minimum = rules.passing.perHead[head] ?? null;
      const percent = pctOf(obtained, outOf);
      heads[head] = { obtained, outOf, percent, minimum, passed: minimum === null || percent.gte(minimum), absent: h.absent };
    }
    const list = Object.values(heads);
    const total = sum(list.map((h) => h.obtained));
    const max = sum(list.map((h) => h.outOf));
    const passed = list.every((h) => h.passed) && pctOf(total, max).gte(rules.passing.aggregate);
    // Marks needed to pass: each failing head's shortfall, or the aggregate shortfall if larger.
    let need: Dec | null = null;
    if (!passed && !list.some((h) => h.absent)) {
      const headNeed = sum(list.filter((h) => !h.passed).map((h) => dec(h.minimum!).div(HUNDRED).times(h.outOf).minus(h.obtained)));
      const aggNeed = dec(rules.passing.aggregate).div(HUNDRED).times(max).minus(total);
      need = round(Decimal.max(headNeed, aggNeed, ZERO) as Dec, r.marksDecimals, 'up');
    }
    return { s, heads, taken, total, max, passed, need, grace: ZERO };
  });

  // Grace goes to the subjects that need the least first, within the per-subject and per-period limits.
  let budget = dec(rules.grace.maxPerPeriod);
  for (const x of results.filter((x) => x.taken && !x.s.missing && x.need !== null).sort((a, b) => a.need!.comparedTo(b.need!))) {
    if (x.need!.lte(rules.grace.maxPerSubject) && x.need!.lte(budget)) {
      budget = budget.minus(x.need!);
      x.grace = x.need!;
      x.passed = true;
      for (const h of Object.values(x.heads)) h.passed = true;
    }
  }

  return results.map((x) => {
    const percent = pctOf(x.total.plus(x.grace), x.max);
    let grade = failBand.grade;
    let points = failBand.points;
    if (x.passed) {
      const b = bands.find((band) => percent.gte(band.min)) ?? failBand;
      grade = b.grade;
      points = b.points;
    } else if (Object.values(x.heads).some((h) => h.absent)) grade = absentGrade;
    return {
      subjectId: x.s.subjectId, code: x.s.code, name: x.s.name, credits: x.s.credits, taken: x.taken, withheld: x.s.missing,
      heads: Object.fromEntries(
        Object.entries(x.heads).map(([k, h]) => [
          k,
          { obtained: h.obtained.toNumber(), outOf: h.outOf.toNumber(), percent: marks(h.percent).toNumber(), minimum: h.minimum, passed: h.passed, absent: h.absent },
        ]),
      ),
      total: marks(x.total).toNumber(),
      max: x.max.toNumber(),
      grace: x.grace.toNumber(),
      percent: marks(percent).toNumber(),
      passed: x.passed,
      grade,
      points,
    };
  });
}

export function gpa(rules: RulesV1, subjects: { credits: number; points: number; passed: boolean }[], decimals: number): number | null {
  const used = rules.gpa.includeFailedInSgpa ? subjects : subjects.filter((s) => s.passed);
  if (!used.length) return null;
  let value: Dec;
  if (rules.gpa.method === 'credit_weighted') {
    const credits = sum(used.map((s) => dec(s.credits)));
    if (credits.isZero()) return null;
    value = sum(used.map((s) => dec(s.points).times(s.credits))).div(credits);
  } else value = sum(used.map((s) => dec(s.points))).div(used.length);
  return round(value, decimals, 'half_up').toNumber();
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
    cgpa = all.length ? round(sum(all.map((x) => dec(x))).div(all.length), rules.rounding.cgpaDecimals, 'half_up').toNumber() : null;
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
    creditsAttempted: sum(taken.map((s) => dec(s.credits))).toNumber(),
    creditsEarned: sum(taken.filter((s) => s.passed).map((s) => dec(s.credits))).toNumber(),
    backlogs,
  };
}
