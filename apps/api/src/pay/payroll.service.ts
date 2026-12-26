import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { toCsv, toXlsx } from '../rpt/export';
import { payslipPdf } from './payslip-pdf';
import { type Declaration, monthlyTds, type TaxRule } from './tax';

const MANAGE = 'pay.payroll.manage';
const FINALISE = 'pay.payroll.finalise';
const money = z.number().min(0).max(100000000).multipleOf(0.01);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month such as 2026-12');

export const instQuery = z.object({ institutionId: uuid });
const componentBase = {
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/, 'Letters, digits, - or _, up to 16'),
  name: z.string().trim().min(2).max(80),
  kind: z.enum(['earning', 'deduction']),
  calc: z.enum(['fixed', 'percent']),
  percent: z.number().positive().max(100).nullish(),
  baseCodes: z.array(z.string().trim().min(1).max(16)).max(10).default([]),
  cap: money.positive().nullish(),
  prorate: z.boolean().default(true),
  seq: z.number().int().min(0).max(999).default(0),
};
const checkComponent = (c: { calc: string; percent?: number | null; baseCodes: string[]; cap?: number | null }, ctx: z.RefinementCtx) => {
  if (c.calc === 'percent' && !c.percent) ctx.addIssue({ code: 'custom', path: ['percent'], message: 'A percentage needs its rate' });
  if (c.calc === 'percent' && !c.baseCodes.length) ctx.addIssue({ code: 'custom', path: ['baseCodes'], message: 'Choose the earnings it is a percentage of' });
  if (c.calc === 'fixed' && (c.percent || c.baseCodes.length || c.cap)) ctx.addIssue({ code: 'custom', path: ['calc'], message: 'A fixed amount has no rate, base or cap' });
};
export const componentCreate = z.strictObject({ institutionId: uuid, ...componentBase }).superRefine(checkComponent);
export const componentUpdate = z.strictObject({ ...componentBase, active: z.boolean().default(true) }).superRefine(checkComponent);
export const structureCreate = z.strictObject({
  effectiveFrom: z.iso.date(),
  note: z.string().trim().max(500).nullish(),
  lines: z.array(z.strictObject({ componentId: uuid, amount: money.nullish() })).min(1).max(50),
});
export const runCreate = z.strictObject({ institutionId: uuid, month, note: z.string().trim().max(500).nullish() });
export const runCancel = z.strictObject({ reason: z.string().trim().min(5).max(500) });
export const registerQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('csv') });

interface Component {
  id: string;
  code: string;
  name: string;
  kind: 'earning' | 'deduction';
  calc: 'fixed' | 'percent';
  percent: number | null;
  baseCodes: string[];
  cap: number | null;
  prorate: boolean;
  seq: number;
  active: boolean;
}
export interface PayLine {
  code: string;
  name: string;
  kind: 'earning' | 'deduction';
  amount: number;
  /** How a percentage was worked out, e.g. "12% of BASIC, at most 1,800". */
  basis?: string;
}

const COMPONENT = `select id, version, code::text as code, name, kind, calc, percent::float8 as percent, base_codes as "baseCodes", cap::float8 as cap, prorate, seq, active
                     from pay.components`;
const inr = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

/**
 * Works out one month's payslip. Fixed amounts that prorate are scaled by payable days over the
 * days in the month; percentages apply to the earnings already worked out, then their cap.
 * Each line is rounded to the rupee. For part of a month (`share` of its days, under one
 * structure), fixed amounts that do not prorate and caps are that share of the month's.
 */
export function computePayslip(lines: { component: Component; amount: number | null }[], daysInMonth: number, payableDays: number, share = 1) {
  const factor = Math.max(0, payableDays) / daysInMonth;
  // Earnings: fixed amounts first, as percentages build on them. Deductions only use earnings, so go by order.
  const order = (l: { component: Component }) => (l.component.kind === 'earning' ? [0, l.component.calc === 'fixed' ? 0 : 1, l.component.seq] : [1, 0, l.component.seq]);
  const sorted = lines
    .filter((l) => l.component.active)
    .sort((a, b) => {
      const x = order(a);
      const y = order(b);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.component.code.localeCompare(b.component.code);
    });
  const earned = new Map<string, number>();
  const out: PayLine[] = [];
  for (const { component: c, amount } of sorted) {
    let value: number;
    let basis: string | undefined;
    if (c.calc === 'fixed') value = (amount ?? 0) * (c.prorate ? factor : share);
    else {
      const base = c.baseCodes.reduce((s, code) => s + (earned.get(code.toUpperCase()) ?? 0), 0);
      value = (base * (c.percent ?? 0)) / 100;
      if (c.cap !== null && value > c.cap * share) value = c.cap * share;
      basis = `${c.percent}% of ${c.baseCodes.join(' + ')}${c.cap !== null ? `, at most ${inr(c.cap)}` : ''}`;
    }
    value = Math.round(value);
    if (c.kind === 'earning') earned.set(c.code.toUpperCase(), value);
    out.push({ code: c.code, name: c.name, kind: c.kind, amount: value, ...(basis ? { basis } : {}) });
  }
  const gross = out.filter((l) => l.kind === 'earning').reduce((s, l) => s + l.amount, 0);
  const deductions = out.filter((l) => l.kind === 'deduction').reduce((s, l) => s + l.amount, 0);
  return { lines: out, gross, deductions, net: gross - deductions };
}

/** One part of a month paid on one structure. */
export interface Period {
  structureId: string;
  from: string;
  to: string;
  payableDays: number;
}

const dayLabel = (from: string, to: string) => `${Number(from.slice(8))}–${Number(to.slice(8))} ${MONTH_NAMES[Number(from.slice(5, 7)) - 1]}`;

/**
 * A month paid in parts, each on the structure in effect for those days: each part is worked out
 * for its share of the month, and the lines are added up, with each part's amount in the basis.
 */
export function computeSplit(parts: { period: Period; lines: { component: Component; amount: number | null }[] }[], daysInMonth: number) {
  if (parts.length === 1) return computePayslip(parts[0].lines, daysInMonth, parts[0].period.payableDays);
  const merged = new Map<string, PayLine & { pieces: string[] }>();
  for (const { period, lines } of parts) {
    const span = Number(period.to.slice(8)) - Number(period.from.slice(8)) + 1;
    const one = computePayslip(lines, daysInMonth, period.payableDays, span / daysInMonth);
    for (const l of one.lines) {
      const key = `${l.kind}:${l.code.toUpperCase()}`;
      const at = merged.get(key);
      const piece = `${inr(l.amount)} for ${dayLabel(period.from, period.to)}`;
      if (at) {
        at.amount += l.amount;
        at.pieces.push(piece);
        if (l.basis) at.basis = l.basis;
      } else merged.set(key, { ...l, pieces: [piece] });
    }
  }
  const out: PayLine[] = [...merged.values()].map(({ pieces, ...l }) => ({ ...l, basis: [l.basis, pieces.join(' + ')].filter(Boolean).join('; ') }));
  const gross = out.filter((l) => l.kind === 'earning').reduce((x, l) => x + l.amount, 0);
  const deductions = out.filter((l) => l.kind === 'deduction').reduce((x, l) => x + l.amount, 0);
  return { lines: out, gross, deductions, net: gross - deductions };
}

/** Arrears settled for one earlier month: extra earnings, and extra deductions by component code. */
export interface Arrear {
  month: string;
  structureId: string;
  earnings: number;
  deductions: Record<string, { name: string; amount: number }>;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Adds the arrears of earlier months to a month's payslip as one earnings line: positive for a
 * revision that raised pay, negative (a recovery of salary overpaid) for one that lowered it. The
 * arrears of each deduction go onto that deduction's line; a deduction taken too much before is
 * given back by lowering this month's line, or, when this month has no such line, on the arrears line.
 */
export function withArrears(r: ReturnType<typeof computePayslip>, arrears: Arrear[]) {
  const lines = r.lines.map((l) => ({ ...l }));
  let earnings = arrears.reduce((x, a) => x + a.earnings, 0);
  const notes = arrears.map((a) => `${monthName(a.month)} (${a.earnings < 0 ? '−' : ''}${inr(Math.abs(a.earnings))})`);
  const extra = new Map<string, { name: string; amount: number }>();
  for (const a of arrears) {
    for (const [code, d] of Object.entries(a.deductions)) extra.set(code, { name: d.name, amount: (extra.get(code)?.amount ?? 0) + d.amount });
  }
  for (const [code, d] of extra) {
    const at = lines.find((l) => l.kind === 'deduction' && l.code.toUpperCase() === code.toUpperCase());
    if (d.amount >= 0) {
      const note = `${inr(d.amount)} on arrears`;
      if (at) {
        at.amount += d.amount;
        at.basis = at.basis ? `${at.basis}; ${note}` : note;
      } else lines.push({ code, name: d.name, kind: 'deduction', amount: d.amount, basis: note });
      continue;
    }
    // Deducted too much in the overpaid months: give it back.
    const back = Math.min(-d.amount, at?.amount ?? 0);
    if (at && back > 0) {
      at.amount = round2(at.amount - back);
      const note = `${inr(back)} less for the months recovered`;
      at.basis = at.basis ? `${at.basis}; ${note}` : note;
    }
    const rest = round2(-d.amount - back);
    if (rest > 0) {
      earnings += rest;
      notes.push(`${d.name} deducted ${inr(rest)} too much`);
    }
  }
  earnings = round2(earnings);
  if (earnings !== 0) {
    lines.push({
      code: 'ARREARS',
      name: earnings > 0 ? 'Arrears' : 'Salary recovery',
      kind: 'earning',
      amount: earnings,
      basis: `${earnings > 0 ? 'Revised pay for' : 'Pay revised down for'} ${notes.join(', ')}`,
    });
  }
  const gross = round2(lines.filter((l) => l.kind === 'earning').reduce((x, l) => x + l.amount, 0));
  const deductions = round2(lines.filter((l) => l.kind === 'deduction').reduce((x, l) => x + l.amount, 0));
  return { lines, gross, deductions, net: round2(gross - deductions) };
}

/**
 * Adds arrears, but never recovers more in one month than leaves the net pay at zero: the latest
 * months recovered are recovered in part, and what is left is recovered in the next payroll.
 * Returns the payslip and the arrears as settled.
 */
export function settleArrears(r: ReturnType<typeof computePayslip>, arrears: Arrear[]) {
  let out = withArrears(r, arrears);
  if (out.net >= 0) return { r: out, arrears };
  let over = -out.net;
  const settled = arrears.map((a) => ({ ...a }));
  for (let i = settled.length - 1; i >= 0 && over > 0; i--) {
    const a = settled[i];
    if (a.earnings >= 0) continue;
    const less = Math.min(over, -a.earnings);
    a.earnings = round2(a.earnings + less);
    over = round2(over - less);
  }
  const kept = settled.filter((a) => a.earnings !== 0 || Object.keys(a.deductions).length);
  out = withArrears(r, kept);
  return { r: out, arrears: kept };
}

/** Payroll: salary components, staff salary structures, monthly runs and payslips. */
@Injectable()
export class PayrollService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ components

  components(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      return { data: (await tx.query(`${COMPONENT} where institution_id = $1 order by case kind when 'earning' then 0 else 1 end, seq, code`, [institutionId])).rows };
    });
  }

  createComponent(access: AccessContext, input: z.infer<typeof componentCreate>) {
    return this.run(access, async (tx) => {
      const t = await this.manage(tx, access, input.institutionId);
      await this.checkBases(tx, input.institutionId, input.code, input.baseCodes);
      const { rows } = await tx.query(
        `insert into pay.components (group_id, institution_id, code, name, kind, calc, percent, base_codes, cap, prorate, seq, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) returning id`,
        [t.groupId, input.institutionId, input.code, input.name, input.kind, input.calc, input.percent ?? null, input.baseCodes.map((c) => c.toUpperCase()), input.cap ?? null, input.prorate, input.seq, access.user.id],
      );
      return (await tx.query(`${COMPONENT} where id = $1`, [rows[0].id])).rows[0];
    });
  }

  updateComponent(access: AccessContext, id: string, version: number, input: z.infer<typeof componentUpdate>) {
    return this.run(access, async (tx) => {
      const c = (await tx.query('select institution_id as "institutionId" from pay.components where id = $1', [id])).rows[0];
      if (!c) throw notFound('Component');
      await this.manage(tx, access, c.institutionId);
      await this.checkBases(tx, c.institutionId, input.code, input.baseCodes);
      const r = await tx.query(
        `update pay.components set code = $3, name = $4, kind = $5, calc = $6, percent = $7, base_codes = $8, cap = $9, prorate = $10, seq = $11, active = $12, updated_by = $13
          where id = $1 and version = $2`,
        [id, version, input.code, input.name, input.kind, input.calc, input.percent ?? null, input.baseCodes.map((x) => x.toUpperCase()), input.cap ?? null, input.prorate, input.seq, input.active, access.user.id],
      );
      if (!r.rowCount) throw new Problem(412, 'precondition-failed', 'This component was changed by someone else', 'Reload it and try again');
      return (await tx.query(`${COMPONENT} where id = $1`, [id])).rows[0];
    });
  }

  private async checkBases(tx: Tx, institutionId: string, code: string, bases: string[]) {
    if (!bases.length) return;
    if (bases.some((b) => b.toUpperCase() === code.toUpperCase())) throw invalid('A component cannot be a percentage of itself');
    const found = (await tx.query(`select upper(code::text) as code from pay.components where institution_id = $1 and kind = 'earning' and upper(code::text) = any($2::text[])`, [
      institutionId, bases.map((b) => b.toUpperCase()),
    ])).rows.map((r) => r.code as string);
    const missing = bases.filter((b) => !found.includes(b.toUpperCase()));
    if (missing.length) throw invalid(`Not an earning here: ${missing.join(', ')}`);
  }

  // ------------------------------------------------------------ structures

  /** Staff of the institution with the structure in effect today. */
  structures(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      const { rows } = await tx.query(
        `select s.id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode", s.designation, d.name as "departmentName", s.status,
                cur.id as "structureId", cur.effective_from::text as "effectiveFrom",
                (select coalesce(sum(l.amount), 0)::float8 from pay.structure_lines l join pay.components c on c.id = l.component_id
                  where l.structure_id = cur.id and c.kind = 'earning' and c.active) as "fixedEarnings"
           from hrm.staff s join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
           left join lateral (select x.id, x.effective_from from pay.structures x where x.staff_id = s.id and x.effective_from <= app.today(s.institution_id)
                               order by x.effective_from desc limit 1) cur on true
          where s.institution_id = $1 order by s.status, u.display_name`,
        [institutionId],
      );
      return { data: rows };
    });
  }

  staffStructures(access: AccessContext, staffId: string) {
    return this.run(access, async (tx) => {
      const s = await this.staff(tx, access, staffId);
      const list = (
        await tx.query(
          `select x.id, x.effective_from::text as "effectiveFrom", x.note, x.created_at as "createdAt", u.display_name as "createdBy",
                  coalesce((select jsonb_agg(jsonb_build_object('componentId', c.id, 'code', c.code, 'name', c.name, 'kind', c.kind, 'calc', c.calc, 'amount', l.amount) order by case c.kind when 'earning' then 0 else 1 end, c.seq, c.code)
                              from pay.structure_lines l join pay.components c on c.id = l.component_id where l.structure_id = x.id), '[]') as lines
             from pay.structures x left join iam.users u on u.id = x.created_by where x.staff_id = $1 order by x.effective_from desc`,
          [staffId],
        )
      ).rows;
      return { staff: s, data: list };
    });
  }

  addStructure(access: AccessContext, staffId: string, input: z.infer<typeof structureCreate>) {
    return this.run(access, async (tx) => {
      await this.staff(tx, access, staffId);
      if (new Set(input.lines.map((l) => l.componentId)).size !== input.lines.length) throw invalid('Each component appears once');
      const id = (
        await tx.query(`insert into pay.structures (group_id, institution_id, staff_id, effective_from, note, created_by) values (null, null, $1, $2, $3, $4) returning id`, [
          staffId, input.effectiveFrom, input.note ?? null, access.user.id,
        ]).catch((e) => {
          if ((e as { code?: string }).code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'There is already a structure from that date');
          throw e;
        })
      ).rows[0].id;
      for (const l of input.lines) await tx.query('insert into pay.structure_lines (structure_id, component_id, amount) values ($1, $2, $3)', [id, l.componentId, l.amount ?? null]);
      return { id };
    });
  }

  // ------------------------------------------------------------ runs

  runs(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      const t = await this.manage(tx, access, institutionId);
      const { rows } = await tx.query(
        `select r.id, r.version, to_char(r.month, 'YYYY-MM') as month, r.status, r.note, r.finalised_at as "finalisedAt", f.display_name as "finalisedBy",
                (select count(*) from pay.payslips p where p.run_id = r.id)::int as payslips,
                (select coalesce(sum(p.net), 0) from pay.payslips p where p.run_id = r.id)::float8 as net
           from pay.runs r left join iam.users f on f.id = r.finalised_by where r.institution_id = $1 order by r.month desc, r.created_at desc`,
        [institutionId],
      );
      return { data: rows, canFinalise: access.has(FINALISE, t) };
    });
  }

  createRun(access: AccessContext, input: z.infer<typeof runCreate>) {
    return this.run(access, async (tx) => {
      const t = await this.manage(tx, access, input.institutionId);
      const today = (await tx.query('select app.today($1)::text as d', [input.institutionId])).rows[0].d as string;
      if (`${input.month}-01` > today) throw invalid('A payroll can be prepared from the first of its month');
      const id = (
        await tx.query(`insert into pay.runs (group_id, institution_id, month, note, created_by, updated_by) values ($1, $2, $3, $4, $5, $5) returning id`, [
          t.groupId, input.institutionId, `${input.month}-01`, input.note ?? null, access.user.id,
        ]).catch((e) => {
          if ((e as { code?: string }).code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'There is already a payroll for this month');
          throw e;
        })
      ).rows[0].id as string;
      await this.calculate(tx, id);
      return this.detail(tx, access, id);
    });
  }

  getRun(access: AccessContext, id: string) {
    return this.run(access, async (tx) => this.detail(tx, access, id));
  }

  recalculate(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const r = await this.runRow(tx, access, id);
      if (r.version !== version) throw new Problem(412, 'precondition-failed', 'This payroll was changed by someone else', 'Reload it and try again');
      if (r.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', `This payroll is ${r.status}; it cannot change`);
      await tx.query('update pay.runs set updated_by = $2 where id = $1', [id, access.user.id]);
      await this.calculate(tx, id);
      return this.detail(tx, access, id);
    });
  }

  finalise(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const r = await this.runRow(tx, access, id);
      access.assert(FINALISE, { groupId: r.groupId, institutionId: r.institutionId });
      const neg = (await tx.query('select count(*)::int as n from pay.payslips where run_id = $1 and net < 0', [id])).rows[0].n;
      if (neg) throw new Problem(409, 'conflict', 'Conflict', `${neg} payslip(s) would pay less than nothing; check their deductions`);
      const u = await tx.query(`update pay.runs set status = 'finalised', finalised_by = $3, finalised_at = now(), updated_by = $3 where id = $1 and version = $2 and status = 'draft'`, [
        id, version, access.user.id,
      ]);
      if (!u.rowCount) throw new Problem(412, 'precondition-failed', 'This payroll was changed by someone else', 'Reload it and try again');
      await tx.query('select pay.tell_staff($1)', [id]);
      return this.detail(tx, access, id);
    });
  }

  cancel(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(
      access,
      async (tx) => {
        await this.runRow(tx, access, id);
        const u = await tx.query(`update pay.runs set status = 'cancelled', note = $3, updated_by = $4 where id = $1 and version = $2 and status = 'draft'`, [id, version, reason, access.user.id]);
        if (!u.rowCount) throw new Problem(409, 'conflict', 'Conflict', 'Only a draft payroll can be cancelled; reload it');
        return this.detail(tx, access, id);
      },
      reason,
    );
  }

  register(access: AccessContext, id: string, format: 'csv' | 'xlsx') {
    return this.run(access, async (tx) => {
      const d = await this.detail(tx, access, id);
      const codes: { code: string; name: string; kind: string }[] = [];
      for (const p of d.payslips) for (const l of p.lines) if (!codes.some((c) => c.code === l.code)) codes.push({ code: l.code, name: l.name, kind: l.kind });
      codes.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'earning' ? -1 : 1));
      const table = {
        title: `Payroll register ${d.month}`,
        subtitle: [`${d.institutionName} · ${d.status}`],
        columns: [
          { key: 'employeeCode', label: 'Employee code', type: 'text' as const },
          { key: 'name', label: 'Name', type: 'text' as const },
          { key: 'payableDays', label: 'Payable days', type: 'number' as const },
          { key: 'lopDays', label: 'Loss of pay days', type: 'number' as const },
          ...codes.map((c) => ({ key: `c_${c.code}`, label: c.name, type: 'money' as const })),
          { key: 'gross', label: 'Gross', type: 'money' as const },
          { key: 'deductions', label: 'Deductions', type: 'money' as const },
          { key: 'net', label: 'Net pay', type: 'money' as const },
        ],
        rows: d.payslips.map((p) => ({ ...p, ...Object.fromEntries(p.lines.map((l) => [`c_${l.code}`, l.amount])) })),
      };
      return { filename: `payroll-${d.month}.${format}`, content: format === 'csv' ? toCsv(table) : toXlsx(table) };
    });
  }

  payslipPdf(access: AccessContext, payslipId: string) {
    return this.run(access, async (tx) => {
      const p = (await tx.query('select run_id from pay.payslips where id = $1', [payslipId])).rows[0];
      if (!p) throw notFound('Payslip');
      await this.runRow(tx, access, p.run_id);
      return this.pdfOf(tx, payslipId);
    });
  }

  // ------------------------------------------------------------ staff's own

  mine(access: AccessContext) {
    return this.run(access, async (tx) => ({
      data: (
        await tx.query(
          `select id, institution_name as "institutionName", to_char(month, 'YYYY-MM') as month, gross::float8 as gross, deductions::float8 as deductions, net::float8 as net
             from pay.my_payslips($1)`,
          [access.user.id],
        )
      ).rows,
    }));
  }

  myPdf(access: AccessContext, payslipId: string) {
    return this.run(access, async (tx) => {
      const own = (await tx.query('select 1 from pay.my_payslips($1) where id = $2', [access.user.id, payslipId])).rows.length;
      if (!own) throw notFound('Payslip');
      return this.pdfOf(tx, payslipId);
    });
  }

  // ------------------------------------------------------------ helpers

  /** Replaces a draft run's payslips with fresh ones from today's structures and attendance. */
  private async calculate(tx: Tx, runId: string) {
    const run = (await tx.query(`select institution_id as "institutionId", month::text as month from pay.runs where id = $1`, [runId])).rows[0];
    const start = run.month as string;
    const end = (await tx.query(`select (date_trunc('month', $1::date) + interval '1 month - 1 day')::date::text as d`, [start])).rows[0].d as string;
    const daysInMonth = Number(end.slice(8));
    await tx.query('delete from pay.payslips where run_id = $1', [runId]);
    const staff = (
      await tx.query(
        `select s.id, s.group_id as "groupId", s.joined_on::text as "joinedOn", s.relieved_on::text as "relievedOn", st.id as "structureId",
                (select coalesce(sum(case a.status when 'absent' then 1 when 'half_day' then 0.5 else 0 end), 0)::float8 from hrm.attendance a
                  where a.staff_id = s.id and a.on_date between $2 and $3) as lop
           from hrm.staff s
           join lateral (select x.id from pay.structures x where x.staff_id = s.id and x.effective_from <= $3 order by x.effective_from desc limit 1) st on true
          where s.institution_id = $1 and s.joined_on <= $3 and (s.relieved_on is null or s.relieved_on >= $2)`,
        [run.institutionId, start, end],
      )
    ).rows as { id: string; groupId: string; joinedOn: string; relievedOn: string | null; structureId: string; lop: number }[];
    const tax = await this.taxSetup(tx, run.institutionId, start);
    for (const s of staff) {
      const from = s.joinedOn > start ? s.joinedOn : start;
      const to = s.relievedOn && s.relievedOn < end ? s.relievedOn : end;
      const serviceDays = Number(to.slice(8)) - Number(from.slice(8)) + 1;
      const payable = Math.max(0, serviceDays - s.lop);
      const parts = await this.monthParts(tx, s.id, start, end, s.joinedOn, s.relievedOn);
      const periods = parts.map((p) => p.period);
      const lines = parts[parts.length - 1].lines;
      let r = computeSplit(parts, daysInMonth);
      let arrears = await this.arrears(tx, s.id, start, tax?.component.code ?? null);
      if (arrears.length) ({ r, arrears } = settleArrears(r, arrears));
      if (tax) r = await this.withTax(tx, tax, s.id, start, r, computePayslip(lines, daysInMonth, daysInMonth).gross);
      await tx.query(
        `insert into pay.payslips (group_id, institution_id, run_id, staff_id, structure_id, days_in_month, service_days, lop_days, payable_days, gross, deductions, net, lines, arrears, periods)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [s.groupId, run.institutionId, runId, s.id, s.structureId, daysInMonth, serviceDays, s.lop, payable, r.gross, r.deductions, r.net, JSON.stringify(r.lines), JSON.stringify(arrears), JSON.stringify(periods)],
      );
    }
  }

  /**
   * The parts of a month by the structures in effect: the one in effect on the 1st (or, for a
   * first structure that starts later in the month, that one from the 1st) and each that starts
   * later in the month, with the payable days of each part after loss of pay.
   */
  private async monthParts(tx: Tx, staffId: string, start: string, end: string, joinedOn: string, relievedOn: string | null) {
    const rows = (
      await tx.query(
        `select id, effective_from::text as "from" from pay.structures
          where staff_id = $1 and effective_from <= $3
            and (effective_from > $2 or effective_from = (select max(effective_from) from pay.structures where staff_id = $1 and effective_from <= $2)
                 or not exists (select 1 from pay.structures where staff_id = $1 and effective_from <= $2))
          order by effective_from`,
        [staffId, start, end],
      )
    ).rows as { id: string; from: string }[];
    // Without a structure on the 1st, the first one covers the month from the 1st.
    const starts = rows.map((r, i) => (i === 0 || r.from < start ? start : r.from));
    const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const parts: { period: Period; lines: Awaited<ReturnType<PayrollService['structureLines']>> }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const from = starts[i];
      const to = i + 1 < rows.length ? dayBefore(starts[i + 1]) : end;
      const a = joinedOn > from ? joinedOn : from;
      const b = relievedOn && relievedOn < to ? relievedOn : to;
      let payableDays = 0;
      if (a <= b) {
        const lop = (
          await tx.query(
            `select coalesce(sum(case status when 'absent' then 1 when 'half_day' then 0.5 else 0 end), 0)::float8 as n from hrm.attendance where staff_id = $1 and on_date between $2 and $3`,
            [staffId, a, b],
          )
        ).rows[0].n as number;
        payableDays = Math.max(0, Number(b.slice(8)) - Number(a.slice(8)) + 1 - lop);
      }
      parts.push({ period: { structureId: rows[i].id, from, to, payableDays }, lines: await this.structureLines(tx, rows[i].id) });
    }
    return parts;
  }

  private async structureLines(tx: Tx, structureId: string) {
    return (
      await tx.query(
        `select l.amount::float8 as amount, row_to_json(c) as component from pay.structure_lines l
           join (${COMPONENT}) c on c.id = l.component_id where l.structure_id = $1`,
        [structureId],
      )
    ).rows as { amount: number | null; component: Component }[];
  }

  /**
   * Arrears for months already paid whose structure has since been revised from an earlier date:
   * per month, what the revised structure gives (same payable days) less what was paid and any
   * arrears already settled for it. Income tax is left to the month's own working.
   */
  private async arrears(tx: Tx, staffId: string, month: string, taxCode: string | null): Promise<Arrear[]> {
    const paid = (
      await tx.query(
        `select to_char(x.month, 'YYYY-MM') as month, p.structure_id as "paidStructure", p.days_in_month as "daysInMonth", p.payable_days::float8 as "payableDays",
                p.gross::float8 as gross, p.lines, p.arrears as own, now.id as "structureId",
                coalesce((select jsonb_agg(a) from pay.payslips q join pay.runs z on z.id = q.run_id and z.status = 'finalised', jsonb_array_elements(q.arrears) a
                           where q.staff_id = p.staff_id and a ->> 'month' = to_char(x.month, 'YYYY-MM')), '[]') as settled
           from pay.payslips p join pay.runs x on x.id = p.run_id and x.status = 'finalised'
           join lateral (select y.id from pay.structures y where y.staff_id = p.staff_id and y.effective_from <= (x.month + interval '1 month - 1 day')::date
                          order by y.effective_from desc limit 1) now on true
          where p.staff_id = $1 and x.month < $2::date
            and (now.id <> p.structure_id
                 -- A structure added afterwards from a date inside the month, before its last one.
                 or exists (select 1 from pay.structures y where y.staff_id = p.staff_id and y.created_at > x.finalised_at
                             and y.effective_from between x.month and (x.month + interval '1 month - 1 day')::date))
          order by x.month`,
        [staffId, month],
      )
    ).rows as { month: string; daysInMonth: number; payableDays: number; gross: number; lines: PayLine[]; own: Arrear[]; structureId: string; settled: Arrear[] }[];
    const staff = (await tx.query('select joined_on::text as "joinedOn", relieved_on::text as "relievedOn" from hrm.staff where id = $1', [staffId])).rows[0] as {
      joinedOn: string;
      relievedOn: string | null;
    };
    const out: Arrear[] = [];
    const tax = taxCode?.toUpperCase();
    for (const m of paid) {
      const start = `${m.month}-01`;
      const end = `${m.month}-${String(m.daysInMonth).padStart(2, '0')}`;
      const parts = await this.monthParts(tx, staffId, start, end, staff.joinedOn, staff.relievedOn);
      // The same payable days as were paid: if attendance has changed since, the last part takes the difference.
      const counted = parts.reduce((x, q) => x + q.period.payableDays, 0);
      const last = parts[parts.length - 1].period;
      last.payableDays = Math.max(0, last.payableDays + m.payableDays - counted);
      const revised = computeSplit(parts, m.daysInMonth);
      // What the month's own payslip paid for that month, leaving out arrears it paid for earlier ones.
      const ownEarnings = m.gross - m.own.reduce((x, a) => x + a.earnings, 0);
      const earnings = round2(revised.gross - ownEarnings - m.settled.reduce((x, a) => x + a.earnings, 0));
      if (earnings === 0) continue;
      const deductions: Record<string, { name: string; amount: number }> = {};
      for (const l of revised.lines) {
        if (l.kind !== 'deduction' || l.code.toUpperCase() === tax) continue;
        const before =
          m.lines.filter((x) => x.kind === 'deduction' && x.code.toUpperCase() === l.code.toUpperCase()).reduce((x, y) => x + y.amount, 0) -
          m.own.reduce((x, a) => x + (a.deductions[l.code]?.amount ?? 0), 0) +
          m.settled.reduce((x, a) => x + (a.deductions[l.code]?.amount ?? 0), 0);
        const diff = round2(l.amount - before);
        // A rise owes more of a deduction; a cut gives back what was deducted too much.
        if (earnings > 0 ? diff > 0 : diff < 0) deductions[l.code] = { name: l.name, amount: diff };
      }
      out.push({ month: m.month, structureId: m.structureId, earnings, deductions });
    }
    return out;
  }

  /** The year's tax rules and the income tax component, when the college has set both for this month. */
  private async taxSetup(tx: Tx, institutionId: string, month: string) {
    const st = (await tx.query('select tds_code::text as code from pay.statutory where institution_id = $1', [institutionId])).rows[0];
    if (!st?.code) return null;
    const component = (await tx.query(`select code::text as code, name from pay.components where institution_id = $1 and code = $2 and kind = 'deduction' and active`, [institutionId, st.code])).rows[0];
    if (!component) return null;
    const rules = (
      await tx.query(
        `select to_char(fy_start, 'YYYY-MM-DD') as "fyStart", regime, is_default as "isDefault", standard_deduction::float8 as "standardDeduction", slabs,
                rebate_income::float8 as "rebateIncome", rebate_max::float8 as "rebateMax", marginal_relief as "marginalRelief", cess_percent::float8 as "cessPercent", deductions,
                (12 - ((extract(year from $2::date) - extract(year from fy_start)) * 12 + extract(month from $2::date) - extract(month from fy_start)))::int as "monthsLeft"
           from pay.tax_rules where institution_id = $1 and fy_start <= $2::date and $2::date < fy_start + interval '12 months'`,
        [institutionId, month],
      )
    ).rows as (TaxRule & { fyStart: string; isDefault: boolean; monthsLeft: number })[];
    if (!rules.length) return null;
    return { component: component as { code: string; name: string }, rules, fyStart: rules[0].fyStart, monthsLeft: rules[0].monthsLeft };
  }

  /** Replaces the income tax line with this month's share of the year's tax. */
  private async withTax(
    tx: Tx,
    tax: NonNullable<Awaited<ReturnType<PayrollService['taxSetup']>>>,
    staffId: string,
    month: string,
    r: ReturnType<typeof computePayslip>,
    fullMonth: number,
  ) {
    const d = (
      await tx.query(
        `select regime, other_income::float8 as "otherIncome", previous_income::float8 as "previousIncome", previous_tds::float8 as "previousTds", items
           from pay.tax_declarations where staff_id = $1 and fy_start = $2`,
        [staffId, tax.fyStart],
      )
    ).rows[0] as Declaration | undefined;
    const rule = tax.rules.find((x) => x.regime === d?.regime) ?? tax.rules.find((x) => x.isDefault);
    if (!rule) return r;
    const code = tax.component.code.toUpperCase();
    const before = (
      await tx.query(
        `select coalesce(sum(p.gross), 0)::float8 as paid,
                coalesce(sum((select sum((l ->> 'amount')::numeric) from jsonb_array_elements(p.lines) l where upper(l ->> 'code') = $4 and l ->> 'kind' = 'deduction')), 0)::float8 as tds
           from pay.payslips p join pay.runs x on x.id = p.run_id and x.status = 'finalised'
          where p.staff_id = $1 and x.month >= $2::date and x.month < $3::date`,
        [staffId, tax.fyStart, month, code],
      )
    ).rows[0] as { paid: number; tds: number };
    const t = monthlyTds({
      rule,
      declaration: d && d.regime === rule.regime ? d : d ? { ...d, items: [] } : null,
      paidSoFar: before.paid,
      tdsSoFar: before.tds,
      thisMonth: r.gross,
      fullMonth,
      monthsLeft: tax.monthsLeft,
    });
    const line: PayLine = {
      code: tax.component.code,
      name: tax.component.name,
      kind: 'deduction',
      amount: t.amount,
      basis: `${rule.regime === 'new' ? 'New' : 'Old'} regime ${tax.fyStart.slice(0, 4)}-${String(Number(tax.fyStart.slice(2, 4)) + 1).padStart(2, '0')}: ${inr(t.year)} on ${inr(t.taxable)} taxable, ${inr(before.tds)} deducted so far, over ${tax.monthsLeft} month${tax.monthsLeft === 1 ? '' : 's'}`,
    };
    const lines = r.lines.filter((l) => !(l.kind === 'deduction' && l.code.toUpperCase() === code));
    if (t.amount > 0 || r.lines.length !== lines.length) lines.push(line);
    const deductions = lines.filter((l) => l.kind === 'deduction').reduce((x, l) => x + l.amount, 0);
    return { lines, gross: r.gross, deductions, net: r.gross - deductions };
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const r = await this.runRow(tx, access, id);
    const payslips = (
      await tx.query(
        `select p.id, p.staff_id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode", d.name as "departmentName",
                p.days_in_month as "daysInMonth", p.service_days::float8 as "serviceDays", p.lop_days::float8 as "lopDays", p.payable_days::float8 as "payableDays",
                p.gross::float8 as gross, p.deductions::float8 as deductions, p.net::float8 as net, p.lines
           from pay.payslips p join hrm.staff s on s.id = p.staff_id join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
          where p.run_id = $1 order by u.display_name`,
        [id],
      )
    ).rows as { id: string; name: string; employeeCode: string; payableDays: number; lopDays: number; gross: number; deductions: number; net: number; lines: PayLine[] }[];
    // Staff working that month without a salary structure are left out; the office sees who.
    const missing = (
      await tx.query(
        `select s.id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode" from hrm.staff s join iam.users u on u.id = s.user_id
          where s.institution_id = $1 and s.joined_on <= (date_trunc('month', $2::date) + interval '1 month - 1 day')::date and (s.relieved_on is null or s.relieved_on >= $2::date)
            and not exists (select 1 from pay.payslips p where p.run_id = $3 and p.staff_id = s.id)
          order by u.display_name`,
        [r.institutionId, `${r.month}-01`, id],
      )
    ).rows;
    const totals = payslips.reduce((t, p) => ({ gross: t.gross + p.gross, deductions: t.deductions + p.deductions, net: t.net + p.net }), { gross: 0, deductions: 0, net: 0 });
    return { ...r, payslips, missing, totals, canFinalise: access.has(FINALISE, { groupId: r.groupId, institutionId: r.institutionId }) };
  }

  private async runRow(tx: Tx, access: AccessContext, id: string) {
    const r = (
      await tx.query(
        `select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", i.name as "institutionName", to_char(r.month, 'YYYY-MM') as month,
                r.status, r.note, r.finalised_at as "finalisedAt", f.display_name as "finalisedBy"
           from pay.runs r join org.institutions i on i.id = r.institution_id left join iam.users f on f.id = r.finalised_by where r.id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw notFound('Payroll');
    if (!access.has(MANAGE, { groupId: r.groupId, institutionId: r.institutionId }) && !access.has(FINALISE, { groupId: r.groupId, institutionId: r.institutionId })) throw notFound('Payroll');
    access.assert(access.has(MANAGE, { groupId: r.groupId, institutionId: r.institutionId }) ? MANAGE : FINALISE, { groupId: r.groupId, institutionId: r.institutionId });
    return r as { id: string; version: number; groupId: string; institutionId: string; institutionName: string; month: string; status: string; note: string | null };
  }

  private async pdfOf(tx: Tx, payslipId: string) {
    const p = (
      await tx.query(
        `select to_char(r.month, 'FMMonth YYYY') as "monthName", to_char(r.month, 'YYYY-MM') as month, r.status, i.name as "institutionName",
                u.display_name as name, s.employee_code::text as "employeeCode", s.designation, d.name as "departmentName",
                p.days_in_month as "daysInMonth", p.payable_days::float8 as "payableDays", p.lop_days::float8 as "lopDays",
                p.gross::float8 as gross, p.deductions::float8 as deductions, p.net::float8 as net, p.lines
           from pay.payslips p join pay.runs r on r.id = p.run_id join org.institutions i on i.id = p.institution_id
           join hrm.staff s on s.id = p.staff_id join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
          where p.id = $1`,
        [payslipId],
      )
    ).rows[0];
    return { filename: `payslip-${p.employeeCode}-${p.month}.pdf`, content: payslipPdf(p) };
  }

  private async manage(tx: Tx, access: AccessContext, institutionId: string) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    const t = { groupId: rows[0].group_id as string, institutionId };
    access.assert(MANAGE, t);
    return t;
  }

  private async staff(tx: Tx, access: AccessContext, staffId: string) {
    const s = (
      await tx.query(
        `select s.id, s.institution_id as "institutionId", u.display_name as name, s.employee_code::text as "employeeCode", s.designation from hrm.staff s join iam.users u on u.id = s.user_id where s.id = $1`,
        [staffId],
      )
    ).rows[0];
    if (!s) throw notFound('Staff member');
    await this.manage(tx, access, s.institutionId);
    return s;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        try {
          return await fn(tx);
        } catch (e) {
          const code = (e as { code?: string }).code;
          const msg = (e as Error).message ?? '';
          const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
          if (code === '55000') throw new Problem(409, 'conflict', 'Conflict', nice);
          if (code === '22023') throw invalid(nice);
          if (code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'Another component has this code');
          if (code === 'P0002') throw notFound('Staff member');
          throw e;
        }
      },
      { reason },
    );
  }
}

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
