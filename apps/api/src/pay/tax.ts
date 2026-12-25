import { z } from 'zod';
import { uuid } from '../common/validation';

const money = z.number().min(0).max(1000000000).multipleOf(0.01);

export const slabSchema = z
  .array(z.strictObject({ upTo: money.positive().nullable(), percent: z.number().min(0).max(100).multipleOf(0.01) }))
  .min(1)
  .max(15)
  .superRefine((slabs, ctx) => {
    slabs.forEach((s, i) => {
      const last = i === slabs.length - 1;
      if (last && s.upTo !== null) ctx.addIssue({ code: 'custom', path: [i, 'upTo'], message: 'The last slab has no upper limit' });
      if (!last && s.upTo === null) ctx.addIssue({ code: 'custom', path: [i, 'upTo'], message: 'Only the last slab has no upper limit' });
      const prev = i > 0 ? slabs[i - 1].upTo : null;
      if (prev !== null && s.upTo !== null && s.upTo <= prev) ctx.addIssue({ code: 'custom', path: [i, 'upTo'], message: 'Slabs go upwards' });
    });
  });

const ruleBase = {
  standardDeduction: money,
  slabs: slabSchema,
  rebateIncome: money.positive().nullable(),
  rebateMax: money.positive().nullable(),
  marginalRelief: z.boolean().default(false),
  cessPercent: z.number().min(0).max(20).multipleOf(0.01),
  isDefault: z.boolean().default(false),
  deductions: z
    .array(z.strictObject({ code: z.string().trim().regex(/^[A-Za-z0-9()_-]{1,20}$/), label: z.string().trim().min(2).max(120), cap: money.positive().nullable() }))
    .max(30)
    .default([])
    .refine((d) => new Set(d.map((x) => x.code.toUpperCase())).size === d.length, 'Each deduction appears once'),
};
const checkRebate = (r: { rebateIncome: number | null; rebateMax: number | null; marginalRelief: boolean }, ctx: z.RefinementCtx) => {
  if ((r.rebateIncome === null) !== (r.rebateMax === null)) ctx.addIssue({ code: 'custom', path: ['rebateMax'], message: 'A rebate needs both its income limit and its most' });
  if (r.marginalRelief && r.rebateIncome === null) ctx.addIssue({ code: 'custom', path: ['marginalRelief'], message: 'Marginal relief goes with a rebate' });
};
export const taxRuleCreate = z
  .strictObject({ institutionId: uuid, fyStart: z.iso.date().refine((d) => d.endsWith('-01'), 'The first day of a month'), regime: z.enum(['new', 'old']), ...ruleBase })
  .superRefine(checkRebate);
export const taxRuleUpdate = z.strictObject(ruleBase).superRefine(checkRebate);

export const declarationFields = z.strictObject({
  fyStart: z.iso.date(),
  regime: z.enum(['new', 'old']),
  otherIncome: money.default(0),
  previousIncome: money.default(0),
  previousTds: money.default(0),
  items: z
    .array(z.strictObject({ code: z.string().trim().min(1).max(20), amount: money }))
    .max(30)
    .default([]),
});

export interface TaxRule {
  regime: 'new' | 'old';
  standardDeduction: number;
  slabs: { upTo: number | null; percent: number }[];
  rebateIncome: number | null;
  rebateMax: number | null;
  marginalRelief: boolean;
  cessPercent: number;
  deductions: { code: string; label: string; cap: number | null }[];
}
export interface Declaration {
  regime: 'new' | 'old';
  otherIncome: number;
  previousIncome: number;
  previousTds: number;
  items: { code: string; amount: number }[];
}

/** Deductions a declaration may take under a rule: only those the rule lists, each up to its cap. */
export function allowedDeductions(rule: TaxRule, items: { code: string; amount: number }[]) {
  return items.reduce((t, i) => {
    const d = rule.deductions.find((x) => x.code.toUpperCase() === i.code.toUpperCase());
    return d ? t + Math.min(i.amount, d.cap ?? i.amount) : t;
  }, 0);
}

/** A year's tax on a taxable income: slabs, then the rebate (with marginal relief), then cess. Rounded to the rupee. */
export function annualTax(rule: TaxRule, taxable: number) {
  let tax = 0;
  let floor = 0;
  for (const s of rule.slabs) {
    const top = s.upTo ?? Number.POSITIVE_INFINITY;
    if (taxable > floor) tax += ((Math.min(taxable, top) - floor) * s.percent) / 100;
    floor = top;
  }
  if (rule.rebateIncome !== null && rule.rebateMax !== null) {
    if (taxable <= rule.rebateIncome) tax = Math.max(0, tax - rule.rebateMax);
    else if (rule.marginalRelief) tax = Math.min(tax, taxable - rule.rebateIncome);
  }
  return Math.round(tax * (1 + rule.cessPercent / 100));
}

/**
 * This month's tax: the year's salary projected from what was paid so far, this month and the
 * months left at the full monthly salary, plus other income and an earlier employer's salary; less
 * the standard deduction and allowed deductions. The year's tax less what was already deducted is
 * spread over the months left, this one included.
 */
export function monthlyTds(input: {
  rule: TaxRule;
  declaration: Declaration | null;
  paidSoFar: number;
  tdsSoFar: number;
  thisMonth: number;
  fullMonth: number;
  monthsLeft: number;
}) {
  const d = input.declaration;
  const salary = input.paidSoFar + input.thisMonth + input.fullMonth * Math.max(0, input.monthsLeft - 1) + (d?.previousIncome ?? 0);
  const deductions = d && d.regime === input.rule.regime ? allowedDeductions(input.rule, d.items) : 0;
  const taxable = Math.max(0, Math.round(salary - input.rule.standardDeduction + (d?.otherIncome ?? 0) - deductions));
  const year = annualTax(input.rule, taxable);
  const left = Math.max(0, year - input.tdsSoFar - (d?.previousTds ?? 0));
  return { taxable, year, amount: Math.round(left / Math.max(1, input.monthsLeft)) };
}
