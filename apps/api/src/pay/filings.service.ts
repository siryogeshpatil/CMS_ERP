import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { decryptField, encryptField } from '../auth/crypto';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { type Table, toCsv, toXlsx } from '../rpt/export';
import type { PayLine } from './payroll.service';

const MANAGE = 'pay.payroll.manage';
const FINALISE = 'pay.payroll.finalise';
const codeList = z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/)).max(10);
const optCode = z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/).nullable();
const pct = z.number().positive().max(100).multipleOf(0.01).nullable();

export const statutoryFields = z
  .strictObject({
    institutionId: uuid,
    pfEstablishmentCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9/]{5,30}$/, 'Letters, digits and / as EPFO gave it').nullable(),
    pfWageCodes: codeList.default([]),
    pfEmployeeCode: optCode,
    pfEmployerPercent: pct,
    epsPercent: pct,
    pfWageCeiling: z.number().positive().max(10000000).multipleOf(0.01).nullable(),
    pfEmployerOnCeiling: z.boolean().default(false),
    esiEmployerCode: z.string().trim().regex(/^[0-9]{17}$/, 'The 17-digit code ESIC gave the college').nullable(),
    esiWageCodes: codeList.default([]),
    esiEmployeeCode: optCode,
    tan: z.string().trim().toUpperCase().regex(/^[A-Z]{4}[0-9]{5}[A-Z]$/, 'A TAN such as PNEA12345B').nullable(),
    tdsCode: optCode,
  })
  .superRefine((s, ctx) => {
    if (s.epsPercent && s.pfEmployerPercent && s.epsPercent > s.pfEmployerPercent)
      ctx.addIssue({ code: 'custom', path: ['epsPercent'], message: 'The pension share is part of the employer share, so it cannot be more' });
  });

export const accountFields = z.strictObject({
  uan: z.string().trim().regex(/^[0-9]{12}$/, 'The 12-digit UAN').nullable(),
  esiIp: z.string().trim().regex(/^[0-9]{10}$/, 'The 10-digit ESI insurance number').nullable(),
  // Left out: keep the PAN on file (it is shown masked, so it is not sent back). null: remove it.
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'A PAN such as ABCDE1234F').nullable().optional(),
  // Left out: keep the account on file. null: remove it.
  bank: z
    .strictObject({
      holder: z.string().trim().min(2).max(100),
      number: z.string().trim().regex(/^[0-9]{6,18}$/, 'The account number: 6 to 18 digits'),
      ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'An IFSC such as SBIN0001234'),
    })
    .nullable()
    .optional(),
});

export const filingKinds = ['pf', 'esi', 'tds', 'bank'] as const;
export type FilingKind = (typeof filingKinds)[number];
export const filingQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('csv') });

interface Statutory {
  pfEstablishmentCode: string | null;
  pfWageCodes: string[];
  pfEmployeeCode: string | null;
  pfEmployerPercent: number | null;
  epsPercent: number | null;
  pfWageCeiling: number | null;
  pfEmployerOnCeiling: boolean;
  esiEmployerCode: string | null;
  esiWageCodes: string[];
  esiEmployeeCode: string | null;
  tan: string | null;
  tdsCode: string | null;
}
interface Slip {
  staffId: string;
  name: string;
  employeeCode: string;
  payableDays: number;
  lopDays: number;
  gross: number;
  net: number;
  lines: PayLine[];
  uan: string | null;
  esiIp: string | null;
  pan: string | null;
  holder: string | null;
  bankEnc: string | null;
  ifsc: string | null;
}
interface Missing {
  name: string;
  employeeCode: string;
  what: string;
}

const STATUTORY = `select version, pf_establishment_code as "pfEstablishmentCode", pf_wage_codes as "pfWageCodes", pf_employee_code::text as "pfEmployeeCode",
                          pf_employer_percent::float8 as "pfEmployerPercent", eps_percent::float8 as "epsPercent", pf_wage_ceiling::float8 as "pfWageCeiling",
                          pf_employer_on_ceiling as "pfEmployerOnCeiling", esi_employer_code as "esiEmployerCode", esi_wage_codes as "esiWageCodes",
                          esi_employee_code::text as "esiEmployeeCode", tan, tds_code::text as "tdsCode", updated_at as "updatedAt"
                     from pay.statutory`;
const EMPTY: Statutory = {
  pfEstablishmentCode: null,
  pfWageCodes: [],
  pfEmployeeCode: null,
  pfEmployerPercent: null,
  epsPercent: null,
  pfWageCeiling: null,
  pfEmployerOnCeiling: false,
  esiEmployerCode: null,
  esiWageCodes: [],
  esiEmployeeCode: null,
  tan: null,
  tdsCode: null,
};
const same = (a: string, b: string | null) => !!b && a.toLowerCase() === b.toLowerCase();
const sumOf = (lines: PayLine[], codes: string[]) => lines.filter((l) => l.kind === 'earning' && codes.some((c) => same(l.code, c))).reduce((t, l) => t + l.amount, 0);
const lineOf = (lines: PayLine[], code: string | null) => lines.find((l) => l.kind === 'deduction' && same(l.code, code))?.amount ?? 0;
const rupees = (n: number) => Math.round(n);
const maskPan = (p: string | null) => (p ? `${p.slice(0, 2)}XXX${p.slice(5, 9)}X` : null);

/**
 * PF, ESI and TDS files and the bank salary file from a finalised payroll. The college says which
 * of its components are PF and ESI wages and which deductions are the employee's contributions;
 * the amounts come from the issued payslips, so the files agree with what staff were paid.
 */
@Injectable()
export class PayrollFilingsService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------ settings

  statutory(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      const row = (await tx.query(`${STATUTORY} where institution_id = $1`, [institutionId])).rows[0];
      const components = (
        await tx.query(`select code::text as code, name, kind from pay.components where institution_id = $1 and active order by case kind when 'earning' then 0 else 1 end, seq, code`, [institutionId])
      ).rows;
      return { ...(row ?? { ...EMPTY, version: 0, updatedAt: null }), components };
    });
  }

  saveStatutory(access: AccessContext, version: number, input: z.infer<typeof statutoryFields>) {
    return this.run(access, async (tx) => {
      const t = await this.manage(tx, access, input.institutionId);
      const comps = (await tx.query(`select code::text as code, kind from pay.components where institution_id = $1`, [input.institutionId])).rows as { code: string; kind: string }[];
      const check = (codes: string[], kind: string, field: string) => {
        for (const c of codes) if (!comps.some((x) => same(x.code, c) && x.kind === kind)) throw invalid(`${field}: ${c} is not one of this college's ${kind}s`);
      };
      check(input.pfWageCodes, 'earning', 'PF wages');
      check(input.esiWageCodes, 'earning', 'ESI wages');
      check(input.pfEmployeeCode ? [input.pfEmployeeCode] : [], 'deduction', "Employee's PF");
      check(input.esiEmployeeCode ? [input.esiEmployeeCode] : [], 'deduction', "Employee's ESI");
      check(input.tdsCode ? [input.tdsCode] : [], 'deduction', 'Income tax');
      const vals = [
        input.institutionId,
        t.groupId,
        input.pfEstablishmentCode,
        input.pfWageCodes,
        input.pfEmployeeCode,
        input.pfEmployerPercent,
        input.epsPercent,
        input.pfWageCeiling,
        input.pfEmployerOnCeiling,
        input.esiEmployerCode,
        input.esiWageCodes,
        input.esiEmployeeCode,
        input.tan,
        input.tdsCode,
      ];
      const cur = (await tx.query('select version from pay.statutory where institution_id = $1 for update', [input.institutionId])).rows[0];
      if ((cur?.version ?? 0) !== version) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      if (!cur)
        await tx.query(
          `insert into pay.statutory (institution_id, group_id, pf_establishment_code, pf_wage_codes, pf_employee_code, pf_employer_percent, eps_percent, pf_wage_ceiling,
                                      pf_employer_on_ceiling, esi_employer_code, esi_wage_codes, esi_employee_code, tan, tds_code)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          vals,
        );
      else
        await tx.query(
          `update pay.statutory set pf_establishment_code = $3, pf_wage_codes = $4, pf_employee_code = $5, pf_employer_percent = $6, eps_percent = $7,
                  pf_wage_ceiling = $8, pf_employer_on_ceiling = $9, esi_employer_code = $10, esi_wage_codes = $11, esi_employee_code = $12, tan = $13, tds_code = $14
            where institution_id = $1 and group_id = $2`,
          vals,
        );
      return (await tx.query(`${STATUTORY} where institution_id = $1`, [input.institutionId])).rows[0];
    });
  }

  accounts(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      const rows = (
        await tx.query(
          `select s.id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode", s.designation, s.status,
                  coalesce(a.version, 0) as version, a.uan, a.esi_ip as "esiIp", a.pan, a.account_holder as "accountHolder",
                  a.bank_account_last4 as "accountLast4", a.ifsc
             from hrm.staff s join iam.users u on u.id = s.user_id left join pay.staff_accounts a on a.staff_id = s.id
            where s.institution_id = $1 and s.status <> 'relieved' order by u.display_name`,
          [institutionId],
        )
      ).rows;
      return { data: rows.map((r) => ({ ...r, pan: maskPan(r.pan) })) };
    });
  }

  saveAccount(access: AccessContext, staffId: string, version: number, input: z.infer<typeof accountFields>) {
    return this.run(access, async (tx) => {
      const s = (await tx.query('select institution_id from hrm.staff where id = $1', [staffId])).rows[0];
      if (!s) throw notFound('Staff member');
      await this.manage(tx, access, s.institution_id);
      const cur = (await tx.query('select version, pan from pay.staff_accounts where staff_id = $1 for update', [staffId])).rows[0];
      if ((cur?.version ?? 0) !== version) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      input = { ...input, pan: input.pan === undefined ? (cur?.pan ?? null) : input.pan };
      const bank =
        input.bank === undefined
          ? undefined
          : input.bank === null
            ? { holder: null, enc: null, last4: null, ifsc: null }
            : { holder: input.bank.holder, enc: encryptField(input.bank.number, this.config.FIELD_ENCRYPTION_KEY), last4: input.bank.number.slice(-4), ifsc: input.bank.ifsc };
      if (!cur) {
        await tx.query(
          `insert into pay.staff_accounts (staff_id, group_id, institution_id, uan, esi_ip, pan, account_holder, bank_account_enc, bank_account_last4, ifsc)
           select $1, group_id, institution_id, $2, $3, $4, $5, $6, $7, $8 from hrm.staff where id = $1`,
          [staffId, input.uan, input.esiIp, input.pan, bank?.holder ?? null, bank?.enc ?? null, bank?.last4 ?? null, bank?.ifsc ?? null],
        );
      } else if (bank) {
        await tx.query(
          `update pay.staff_accounts set uan = $2, esi_ip = $3, pan = $4, account_holder = $5, bank_account_enc = $6, bank_account_last4 = $7, ifsc = $8 where staff_id = $1`,
          [staffId, input.uan, input.esiIp, input.pan, bank.holder, bank.enc, bank.last4, bank.ifsc],
        );
      } else {
        await tx.query('update pay.staff_accounts set uan = $2, esi_ip = $3, pan = $4 where staff_id = $1', [staffId, input.uan, input.esiIp, input.pan]);
      }
      const r = (
        await tx.query(
          `select version, uan, esi_ip as "esiIp", pan, account_holder as "accountHolder", bank_account_last4 as "accountLast4", ifsc from pay.staff_accounts where staff_id = $1`,
          [staffId],
        )
      ).rows[0];
      return { staffId, ...r, pan: maskPan(r.pan) };
    });
  }

  // ------------------------------------------------------------ filings

  /** What each file would hold, and what is missing before it can be made. */
  summary(access: AccessContext, runId: string) {
    return this.run(access, async (tx) => {
      const { run, st, slips } = await this.load(tx, access, runId);
      const out = Object.fromEntries(
        filingKinds.map((k) => {
          const f = this.build(k, run, st, slips);
          return [k, { ready: run.status === 'finalised' && !f.problems.length && f.rows.length > 0, people: f.rows.length, total: f.total, problems: f.problems, missing: f.missing }];
        }),
      );
      return {
        runId,
        month: run.month,
        status: run.status,
        canDownloadBank: access.has(FINALISE, { groupId: run.groupId, institutionId: run.institutionId }),
        ...out,
      };
    });
  }

  download(access: AccessContext, runId: string, kind: FilingKind, format: 'csv' | 'xlsx') {
    return this.run(access, async (tx) => {
      const { run, st, slips } = await this.load(tx, access, runId);
      if (kind === 'bank') access.assert(FINALISE, { groupId: run.groupId, institutionId: run.institutionId });
      if (run.status !== 'finalised') throw new Problem(409, 'conflict', 'Conflict', 'Files are made only from a finalised payroll');
      const f = this.build(kind, run, st, slips, true);
      if (f.problems.length) throw new Problem(409, 'conflict', 'Conflict', f.problems.join('; '));
      if (f.missing.length) throw new Problem(409, 'conflict', 'Conflict', `Details missing for ${f.missing.map((m) => `${m.name} (${m.what})`).join(', ')}`);
      if (!f.rows.length) throw new Problem(409, 'conflict', 'Conflict', 'Nobody in this payroll is in this file');
      await tx.query(`select ops.log_event('pay.filing_downloaded', 'pay.runs', $1, $2::jsonb)`, [runId, JSON.stringify({ kind, format, people: f.rows.length, total: f.total })]);
      if (kind === 'pf') {
        // EPFO ECR 2.0: one member a line, fields separated by #~#, amounts in whole rupees.
        const text = f.rows.map((r) => f.columns.map((c) => String(r[c.key] ?? '')).join('#~#')).join('\n');
        return { filename: `pf-ecr-${run.month}.txt`, content: Buffer.from(`${text}\n`, 'utf8') };
      }
      const table: Table = { title: f.title, subtitle: [run.institutionName, run.month], columns: f.columns, rows: f.rows };
      return { filename: `${kind}-${run.month}.${format}`, content: format === 'csv' ? toCsv(table) : toXlsx(table) };
    });
  }

  private build(kind: FilingKind, run: { month: string }, st: Statutory, slips: Slip[], withAccounts = false) {
    const problems: string[] = [];
    const missing: Missing[] = [];
    const rows: Record<string, unknown>[] = [];
    let total = 0;
    const lack = (s: Slip, what: string) => missing.push({ name: s.name, employeeCode: s.employeeCode, what });
    if (kind === 'pf') {
      if (!st.pfEstablishmentCode) problems.push('Enter the PF establishment code');
      if (!st.pfWageCodes.length) problems.push('Choose the earnings that make up PF wages');
      if (!st.pfEmployeeCode) problems.push("Choose the deduction that is the employee's PF");
      if (!st.pfEmployerPercent || !st.epsPercent || !st.pfWageCeiling) problems.push("Enter the employer's share, the pension share and the wage ceiling");
      if (!problems.length) {
        for (const s of slips) {
          const ee = lineOf(s.lines, st.pfEmployeeCode);
          if (ee <= 0) continue;
          if (!s.uan) lack(s, 'UAN');
          const epf = rupees(sumOf(s.lines, st.pfWageCodes));
          const capped = Math.min(epf, st.pfWageCeiling as number);
          const eps = rupees((capped * (st.epsPercent as number)) / 100);
          const er = rupees(((st.pfEmployerOnCeiling ? capped : epf) * (st.pfEmployerPercent as number)) / 100);
          rows.push({ uan: s.uan, name: s.name, gross: rupees(s.gross), epf, eps: rupees(capped), edli: rupees(capped), ee: rupees(ee), epsShare: eps, diff: Math.max(0, er - eps), ncp: Math.round(s.lopDays), refund: 0 });
          total += rupees(ee) + er;
        }
      }
      return {
        problems,
        missing,
        rows,
        total,
        title: 'PF electronic challan-cum-return',
        columns: [
          { key: 'uan', label: 'UAN', type: 'text' as const },
          { key: 'name', label: 'Member name', type: 'text' as const },
          { key: 'gross', label: 'Gross wages', type: 'number' as const },
          { key: 'epf', label: 'EPF wages', type: 'number' as const },
          { key: 'eps', label: 'EPS wages', type: 'number' as const },
          { key: 'edli', label: 'EDLI wages', type: 'number' as const },
          { key: 'ee', label: 'EPF contribution remitted', type: 'number' as const },
          { key: 'epsShare', label: 'EPS contribution remitted', type: 'number' as const },
          { key: 'diff', label: 'EPF EPS difference remitted', type: 'number' as const },
          { key: 'ncp', label: 'NCP days', type: 'number' as const },
          { key: 'refund', label: 'Refund of advances', type: 'number' as const },
        ],
      };
    }
    if (kind === 'esi') {
      if (!st.esiEmployerCode) problems.push('Enter the ESI employer code');
      if (!st.esiWageCodes.length) problems.push('Choose the earnings that make up ESI wages');
      if (!st.esiEmployeeCode) problems.push("Choose the deduction that is the employee's ESI");
      if (!problems.length) {
        for (const s of slips) {
          const ee = lineOf(s.lines, st.esiEmployeeCode);
          if (ee <= 0) continue;
          if (!s.esiIp) lack(s, 'ESI number');
          const days = Math.round(s.payableDays);
          rows.push({ ip: s.esiIp, name: s.name, days, wages: rupees(sumOf(s.lines, st.esiWageCodes)), reason: days > 0 ? '' : '0', lastDay: '' });
          total += ee;
        }
      }
      return {
        problems,
        missing,
        rows,
        total,
        title: 'ESI monthly contribution',
        columns: [
          { key: 'ip', label: 'IP Number', type: 'text' as const },
          { key: 'name', label: 'IP Name', type: 'text' as const },
          { key: 'days', label: 'No of Days for which wages paid/payable during the month', type: 'number' as const },
          { key: 'wages', label: 'Total Monthly Wages', type: 'number' as const },
          { key: 'reason', label: 'Reason Code for Zero workings days', type: 'text' as const },
          { key: 'lastDay', label: 'Last Working Day', type: 'text' as const },
        ],
      };
    }
    if (kind === 'tds') {
      if (!st.tan) problems.push("Enter the college's TAN");
      if (!st.tdsCode) problems.push('Choose the deduction that is income tax');
      if (!problems.length) {
        for (const s of slips) {
          const tds = lineOf(s.lines, st.tdsCode);
          if (tds <= 0) continue;
          if (!s.pan) lack(s, 'PAN');
          rows.push({ employeeCode: s.employeeCode, name: s.name, pan: s.pan, month: run.month, gross: s.gross, tds });
          total += tds;
        }
      }
      return {
        problems,
        missing,
        rows,
        total,
        title: `Tax deducted from salary (for Form 24Q), TAN ${st.tan ?? ''}`,
        columns: [
          { key: 'employeeCode', label: 'Employee code', type: 'text' as const },
          { key: 'name', label: 'Name', type: 'text' as const },
          { key: 'pan', label: 'PAN', type: 'text' as const },
          { key: 'month', label: 'Month', type: 'text' as const },
          { key: 'gross', label: 'Salary paid', type: 'money' as const },
          { key: 'tds', label: 'Tax deducted', type: 'money' as const },
        ],
      };
    }
    for (const s of slips) {
      if (s.net <= 0) continue;
      if (!s.bankEnc) lack(s, 'bank account');
      rows.push({
        holder: s.holder,
        account: withAccounts && s.bankEnc ? decryptField(s.bankEnc, this.config.FIELD_ENCRYPTION_KEY) : null,
        ifsc: s.ifsc,
        amount: s.net,
        narration: `Salary ${run.month}`,
        employeeCode: s.employeeCode,
      });
      total += s.net;
    }
    return {
      problems,
      missing,
      rows,
      total,
      title: 'Salary transfers',
      columns: [
        { key: 'holder', label: 'Beneficiary name', type: 'text' as const },
        { key: 'account', label: 'Account number', type: 'text' as const },
        { key: 'ifsc', label: 'IFSC', type: 'text' as const },
        { key: 'amount', label: 'Amount', type: 'money' as const },
        { key: 'narration', label: 'Narration', type: 'text' as const },
        { key: 'employeeCode', label: 'Employee code', type: 'text' as const },
      ],
    };
  }

  private async load(tx: Tx, access: AccessContext, runId: string) {
    const run = (
      await tx.query(
        `select r.id, r.group_id as "groupId", r.institution_id as "institutionId", i.name as "institutionName", to_char(r.month, 'YYYY-MM') as month, r.status
           from pay.runs r join org.institutions i on i.id = r.institution_id where r.id = $1`,
        [runId],
      )
    ).rows[0] as { id: string; groupId: string; institutionId: string; institutionName: string; month: string; status: string } | undefined;
    if (!run) throw notFound('Payroll');
    const t = { groupId: run.groupId, institutionId: run.institutionId };
    if (!access.has(MANAGE, t) && !access.has(FINALISE, t)) throw notFound('Payroll');
    const st = ((await tx.query(`${STATUTORY} where institution_id = $1`, [run.institutionId])).rows[0] as Statutory | undefined) ?? EMPTY;
    const slips = (
      await tx.query(
        `select p.staff_id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode", p.payable_days::float8 as "payableDays",
                p.lop_days::float8 as "lopDays", p.gross::float8 as gross, p.net::float8 as net, p.lines,
                a.uan, a.esi_ip as "esiIp", a.pan, a.account_holder as holder, a.bank_account_enc as "bankEnc", a.ifsc
           from pay.payslips p join hrm.staff s on s.id = p.staff_id join iam.users u on u.id = s.user_id left join pay.staff_accounts a on a.staff_id = p.staff_id
          where p.run_id = $1 order by u.display_name`,
        [runId],
      )
    ).rows as Slip[];
    return { run, st, slips };
  }

  private async manage(tx: Tx, access: AccessContext, institutionId: string) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    const t = { groupId: rows[0].group_id as string, institutionId };
    access.assert(MANAGE, t);
    return t;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === '23514') throw invalid('One of the details is not in the right form');
        if (code === 'P0002') throw notFound('Staff member');
        if (code === '55000') throw new Problem(409, 'conflict', 'Conflict', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
