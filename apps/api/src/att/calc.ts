/**
 * ATT-03: attendance percentages and eligibility, using the attendance rules of the student's
 * regulation version. Nothing here knows a percentage limit of its own.
 */
export interface AttendanceRules {
  minimumPercent: number;
  condonationPercent: number;
  basis: 'per_subject' | 'per_period' | 'aggregate';
  excusedCountsAsPresent: boolean;
}

export interface Tally {
  conducted: number;
  present: number;
  excused: number;
}

export type Eligibility = 'eligible' | 'needs_condonation' | 'not_eligible';

/** Excused marks (medical or duty leave) count as attended only if the regulation says so. */
export function percent(t: Tally, rules: AttendanceRules): number | null {
  if (t.conducted === 0) return null;
  const attended = t.present + (rules.excusedCountsAsPresent ? t.excused : 0);
  return Math.round((attended / t.conducted) * 10000) / 100;
}

export function classify(p: number | null, rules: AttendanceRules): Eligibility | null {
  if (p === null) return null;
  if (p >= rules.minimumPercent) return 'eligible';
  if (p >= rules.minimumPercent - rules.condonationPercent) return 'needs_condonation';
  return 'not_eligible';
}

const worse: Record<Eligibility, number> = { eligible: 0, needs_condonation: 1, not_eligible: 2 };

/**
 * The student's standing on the regulation's basis: every subject must meet the minimum
 * (per_subject), the period as a whole (per_period), or all periods so far (aggregate).
 */
export function standing(
  rules: AttendanceRules,
  subjects: (number | null)[],
  period: number | null,
  cumulative: number | null,
): { status: Eligibility | null; basisPercent: number | null } {
  if (rules.basis === 'per_period') return { status: classify(period, rules), basisPercent: period };
  if (rules.basis === 'aggregate') return { status: classify(cumulative, rules), basisPercent: cumulative };
  let status: Eligibility | null = null;
  let lowest: number | null = null;
  for (const p of subjects) {
    const c = classify(p, rules);
    if (c && (!status || worse[c] > worse[status])) status = c;
    if (p !== null && (lowest === null || p < lowest)) lowest = p;
  }
  return { status, basisPercent: lowest };
}

export function add(a: Tally, b: Tally): Tally {
  return { conducted: a.conducted + b.conducted, present: a.present + b.present, excused: a.excused + b.excused };
}
export const ZERO: Tally = { conducted: 0, present: 0, excused: 0 };
