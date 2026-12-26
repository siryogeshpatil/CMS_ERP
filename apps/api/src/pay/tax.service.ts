import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import type { declarationFields, taxRuleCreate, taxRuleUpdate } from './tax';

const MANAGE = 'pay.payroll.manage';
const RULE = `select id, version, institution_id as "institutionId", to_char(fy_start, 'YYYY-MM-DD') as "fyStart", regime, is_default as "isDefault",
                     standard_deduction::float8 as "standardDeduction", slabs, rebate_income::float8 as "rebateIncome", rebate_max::float8 as "rebateMax",
                     marginal_relief as "marginalRelief", cess_percent::float8 as "cessPercent", deductions, updated_at as "updatedAt"
                from pay.tax_rules`;

/** Income tax rules each college enters per financial year and regime, and staff declarations. */
@Injectable()
export class PayrollTaxService {
  constructor(private readonly db: DbService) {}

  rules(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      return { data: (await tx.query(`${RULE} where institution_id = $1 order by fy_start desc, regime`, [institutionId])).rows };
    });
  }

  createRule(access: AccessContext, input: z.infer<typeof taxRuleCreate>) {
    return this.run(access, async (tx) => {
      const t = await this.manage(tx, access, input.institutionId);
      if (input.isDefault) await tx.query('update pay.tax_rules set is_default = false where institution_id = $1 and fy_start = $2 and is_default', [input.institutionId, input.fyStart]);
      const id = (
        await tx.query(
          `insert into pay.tax_rules (group_id, institution_id, fy_start, regime, is_default, standard_deduction, slabs, rebate_income, rebate_max, marginal_relief, cess_percent, deductions, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning id`,
          [t.groupId, input.institutionId, input.fyStart, input.regime, input.isDefault, input.standardDeduction, JSON.stringify(input.slabs), input.rebateIncome,
            input.rebateMax, input.marginalRelief, input.cessPercent, JSON.stringify(input.deductions), access.user.id],
        )
      ).rows[0].id;
      return (await tx.query(`${RULE} where id = $1`, [id])).rows[0];
    });
  }

  updateRule(access: AccessContext, id: string, version: number, input: z.infer<typeof taxRuleUpdate>) {
    return this.run(access, async (tx) => {
      const cur = (await tx.query('select institution_id, fy_start, version from pay.tax_rules where id = $1', [id])).rows[0];
      if (!cur) throw notFound('Tax rules');
      await this.manage(tx, access, cur.institution_id);
      if (cur.version !== version) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      if (input.isDefault) await tx.query('update pay.tax_rules set is_default = false where institution_id = $1 and fy_start = $2 and is_default and id <> $3', [cur.institution_id, cur.fy_start, id]);
      await tx.query(
        `update pay.tax_rules set is_default = $2, standard_deduction = $3, slabs = $4, rebate_income = $5, rebate_max = $6, marginal_relief = $7, cess_percent = $8, deductions = $9
          where id = $1`,
        [id, input.isDefault, input.standardDeduction, JSON.stringify(input.slabs), input.rebateIncome, input.rebateMax, input.marginalRelief, input.cessPercent, JSON.stringify(input.deductions)],
      );
      return (await tx.query(`${RULE} where id = $1`, [id])).rows[0];
    });
  }

  /** Who has declared what for a year, for HR. */
  declarations(access: AccessContext, institutionId: string, fyStart: string) {
    return this.run(access, async (tx) => {
      await this.manage(tx, access, institutionId);
      const rows = (
        await tx.query(
          `select s.id as "staffId", u.display_name as name, s.employee_code::text as "employeeCode", d.regime, d.other_income::float8 as "otherIncome",
                  d.previous_income::float8 as "previousIncome", d.previous_tds::float8 as "previousTds", d.items, d.updated_at as "updatedAt"
             from hrm.staff s join iam.users u on u.id = s.user_id
             left join pay.tax_declarations d on d.staff_id = s.id and d.fy_start = $2
            where s.institution_id = $1 and s.status <> 'relieved' order by u.display_name`,
          [institutionId, fyStart],
        )
      ).rows;
      return { data: rows };
    });
  }

  mine(access: AccessContext) {
    return this.run(access, async (tx) => ({ data: (await tx.query('select pay.my_tax() as t')).rows[0].t }));
  }

  declare(access: AccessContext, staffId: string, version: number, input: z.infer<typeof declarationFields>) {
    return this.run(access, async (tx) => {
      const mine = ((await tx.query('select pay.my_tax() as t')).rows[0].t as { staffId: string; fyStart: string; rules: { regime: string; deductions: { code: string; cap: number | null }[] }[] }[]).find(
        (y) => y.staffId === staffId && y.fyStart === input.fyStart,
      );
      if (!mine) throw notFound('Tax year');
      const rule = mine.rules.find((r) => r.regime === input.regime);
      if (!rule) throw invalid('Your college has not set the rules for that regime and year');
      const items = input.items.filter((i) => i.amount > 0);
      for (const i of items) if (!rule.deductions.some((d) => d.code.toUpperCase() === i.code.toUpperCase())) throw invalid(`${i.code} cannot be claimed under this regime`);
      if (new Set(items.map((i) => i.code.toUpperCase())).size !== items.length) throw invalid('Each deduction appears once');
      const v = (
        await tx.query('select pay.declare_tax($1, $2, $3, $4, $5, $6, $7, $8::jsonb) as v', [
          staffId, input.fyStart, version, input.regime, input.otherIncome, input.previousIncome, input.previousTds, JSON.stringify(items),
        ])
      ).rows[0].v as number;
      return { staffId, fyStart: input.fyStart, version: v };
    });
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
        const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
        if (code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'There are already rules for this regime and year');
        if (code === '22023') throw invalid(nice);
        if (code === '40001') throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
        if (code === 'P0002') throw notFound('Staff member');
        throw e;
      }
    });
  }
}

const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
