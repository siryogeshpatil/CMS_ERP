import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import type { Table } from '../rpt/export';

const day = z.iso.date();
const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const auditQuery = z.object({ institutionId: uuid, academicYearId: uuid.optional() });
const fields = {
  academicYearId: uuid,
  departmentId: uuid.nullable(),
  kind: z.enum(['internal', 'external']),
  auditDate: day,
  auditors: z.string().trim().min(2).max(2000),
  scope: z.string().max(10000),
  findings: z.string().max(50000),
};
export const auditCreate = z.strictObject({
  institutionId: uuid,
  ...fields,
  departmentId: fields.departmentId.default(null),
  kind: fields.kind.default('internal'),
  scope: fields.scope.default(''),
  findings: fields.findings.default(''),
});
export const auditUpdate = z.strictObject(fields).partial();
export const recommendationCreate = z.strictObject({
  recommendation: z.string().trim().min(3).max(2000),
  responsible: z.string().trim().min(2).max(200),
  dueOn: day.nullable().default(null),
});
export const recommendationUpdate = z
  .strictObject({
    recommendation: z.string().trim().min(3).max(2000),
    responsible: z.string().trim().min(2).max(200),
    dueOn: day.nullable(),
    status: z.enum(['open', 'in_progress', 'complied', 'dropped']),
    /** What was done to comply, or why the recommendation was dropped; needed to close it. */
    compliance: z.string().trim().min(3).max(5000).nullable(),
  })
  .partial()
  .refine((a) => !(a.status === 'complied' || a.status === 'dropped') || a.compliance, {
    path: ['compliance'],
    message: 'say what was done to comply, or why the recommendation is dropped',
  });
export const complianceQuery = z.object({ institutionId: uuid, academicYearId: uuid, format: z.enum(['pdf', 'csv', 'xlsx']).optional() });

const AUDIT = `select a.id, a.version, a.group_id as "groupId", a.institution_id as "institutionId", a.academic_year_id as "academicYearId", y.label as "yearLabel",
                      a.department_id as "departmentId", d.name as "departmentName", a.kind, a.audit_date::text as "auditDate", a.auditors, a.scope,
                      a.findings, a.status, a.approved_at as "approvedAt", u.display_name as "approvedBy"
                 from qa.academic_audits a join acad.academic_years y on y.id = a.academic_year_id
                 left join org.departments d on d.id = a.department_id left join iam.users u on u.id = a.approved_by`;
const RECOMMENDATION = `select r.id, r.version, r.seq, r.recommendation, r.responsible, r.due_on::text as "dueOn", r.status, r.compliance,
                               r.closed_on::text as "closedOn", (r.status in ('open', 'in_progress') and r.due_on < current_date) as overdue
                          from qa.audit_recommendations r`;
const STATUS: Record<string, string> = { open: 'Open', in_progress: 'In progress', complied: 'Complied', dropped: 'Dropped' };
const COLUMNS: Record<string, string> = {
  academicYearId: 'academic_year_id', departmentId: 'department_id', kind: 'kind', auditDate: 'audit_date', auditors: 'auditors', scope: 'scope', findings: 'findings',
  recommendation: 'recommendation', responsible: 'responsible', dueOn: 'due_on', status: 'status', compliance: 'compliance', closedOn: 'closed_on',
};

/** Academic and administrative audits of departments: findings, recommendations and compliance with them. */
@Injectable()
export class AuditsService {
  constructor(private readonly db: DbService) {}

  list(access: AccessContext, q: z.infer<typeof auditQuery>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId);
      const { rows } = await tx.query(
        `select a.id, a.audit_date::text as "auditDate", y.label as "yearLabel", coalesce(d.name, 'Whole institution') as "unitName", a.kind, a.status,
                (select count(*)::int from qa.audit_recommendations r where r.audit_id = a.id) as recommendations,
                (select count(*)::int from qa.audit_recommendations r where r.audit_id = a.id and r.status in ('open', 'in_progress')) as pending,
                (select count(*)::int from qa.audit_recommendations r where r.audit_id = a.id and r.status in ('open', 'in_progress') and r.due_on < current_date) as overdue
           from qa.academic_audits a join acad.academic_years y on y.id = a.academic_year_id left join org.departments d on d.id = a.department_id
          where a.institution_id = $1 and ($2::uuid is null or a.academic_year_id = $2) order by a.audit_date desc, a.id desc limit 500`,
        [q.institutionId, q.academicYearId ?? null],
      );
      return { data: rows, canManage: access.hasInInstitution('qa.data.manage', t.groupId, q.institutionId) };
    });
  }

  create(access: AccessContext, input: z.infer<typeof auditCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      access.assert('qa.data.manage', t);
      const { rows } = await tx.query(
        `insert into qa.academic_audits (group_id, institution_id, academic_year_id, department_id, kind, audit_date, auditors, scope, findings, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
        [t.groupId, input.institutionId, input.academicYearId, input.departmentId, input.kind, input.auditDate, input.auditors, input.scope, input.findings, access.user.id],
      );
      return this.detail(tx, access, rows[0].id);
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof auditUpdate>) {
    return this.db.tx(access, async (tx) => {
      const a = await this.audit(tx, access, id);
      access.assert('qa.data.manage', a.target);
      await this.set(tx, 'qa.academic_audits', id, version, input);
      return this.detail(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const a = await this.audit(tx, access, id);
      access.assert('qa.data.manage', a.target);
      const r = await tx.query('delete from qa.academic_audits where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  /** Approving the report fixes the findings and recommendations. */
  approve(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const a = await this.audit(tx, access, id);
      access.assert('qa.data.verify', a.target);
      await this.set(tx, 'qa.academic_audits', id, version, { status: 'approved' });
      return this.detail(tx, access, id);
    });
  }

  addRecommendation(access: AccessContext, auditId: string, input: z.infer<typeof recommendationCreate>) {
    return this.db.tx(access, async (tx) => {
      const a = await this.audit(tx, access, auditId);
      access.assert('qa.data.manage', a.target);
      await tx.query(
        `insert into qa.audit_recommendations (group_id, institution_id, audit_id, seq, recommendation, responsible, due_on, created_by, updated_by)
         values ($1, $2, $3, (select coalesce(max(seq), 0) + 1 from qa.audit_recommendations where audit_id = $3), $4, $5, $6, $7, $7)`,
        [a.target.groupId, a.target.institutionId, auditId, input.recommendation, input.responsible, input.dueOn, access.user.id],
      );
      return this.detail(tx, access, auditId);
    });
  }

  updateRecommendation(access: AccessContext, id: string, version: number, input: z.infer<typeof recommendationUpdate>) {
    return this.db.tx(access, async (tx) => {
      const auditId = await this.auditOf(tx, id);
      const a = await this.audit(tx, access, auditId);
      access.assert('qa.data.manage', a.target);
      const values: Record<string, unknown> = { ...input };
      // Closing records the day; reopening clears it.
      if (input.status) values.closedOn = input.status === 'complied' || input.status === 'dropped' ? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null;
      await this.set(tx, 'qa.audit_recommendations', id, version, values);
      return this.detail(tx, access, auditId);
    });
  }

  removeRecommendation(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const auditId = await this.auditOf(tx, id);
      const a = await this.audit(tx, access, auditId);
      access.assert('qa.data.manage', a.target);
      const r = await tx.query('delete from qa.audit_recommendations where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
      return this.detail(tx, access, auditId);
    });
  }

  /** The compliance report of a year: every recommendation of its approved audits, and what came of it. */
  compliance(access: AccessContext, q: z.infer<typeof complianceQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, q.institutionId);
      const year = (await tx.query('select label from acad.academic_years where id = $1 and institution_id = $2', [q.academicYearId, q.institutionId])).rows[0];
      if (!year) throw notFound('Academic year');
      const { rows } = await tx.query(
        `select a.id as "auditId", a.audit_date::text as "auditDate", coalesce(d.name, 'Whole institution') as "unitName", a.kind,
                r.id, r.seq, r.recommendation, r.responsible, r.due_on::text as "dueOn", r.status, r.compliance, r.closed_on::text as "closedOn",
                (r.status in ('open', 'in_progress') and r.due_on < current_date) as overdue
           from qa.academic_audits a join qa.audit_recommendations r on r.audit_id = a.id left join org.departments d on d.id = a.department_id
          where a.institution_id = $1 and a.academic_year_id = $2 and a.status = 'approved'
          order by "unitName", a.audit_date, r.seq`,
        [q.institutionId, q.academicYearId],
      );
      const count = (s: string) => rows.filter((r) => r.status === s).length;
      return {
        yearLabel: year.label as string,
        data: rows,
        totals: { recommendations: rows.length, complied: count('complied'), inProgress: count('in_progress'), open: count('open'), dropped: count('dropped'), overdue: rows.filter((r) => r.overdue).length },
      };
    });
  }

  async complianceTable(access: AccessContext, q: z.infer<typeof complianceQuery>): Promise<Table> {
    const r = await this.compliance(access, q);
    const name = await this.db.tx(access, async (tx) => (await tx.query('select name from org.institutions where id = $1', [q.institutionId])).rows[0]?.name as string);
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const t = r.totals;
    const pct = t.recommendations ? Math.round((t.complied * 1000) / t.recommendations) / 10 : 0;
    return {
      title: `Academic audit compliance report: ${name}, ${r.yearLabel}`,
      subtitle: [
        `${t.recommendations} recommendations: ${t.complied} complied (${pct}%), ${t.inProgress} in progress, ${t.open} open (${t.overdue} overdue), ${t.dropped} dropped.`,
        `Generated ${stamp} IST by ${access.user.displayName}. Only approved audit reports are included.`,
      ],
      columns: [
        { key: 'unit', label: 'Department', type: 'text' },
        { key: 'audit', label: 'Audit', type: 'text' },
        { key: 'recommendation', label: 'Recommendation', type: 'text' },
        { key: 'responsible', label: 'Responsible', type: 'text' },
        { key: 'dueOn', label: 'Due', type: 'text' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'compliance', label: 'Compliance', type: 'text' },
      ],
      rows: r.data.map((x) => ({
        unit: x.unitName,
        audit: `${x.kind === 'external' ? 'External' : 'Internal'}, ${x.auditDate}`,
        recommendation: `${x.seq}. ${x.recommendation}`,
        responsible: x.responsible,
        dueOn: x.dueOn ?? '',
        status: `${STATUS[x.status as string]}${x.closedOn ? ` on ${x.closedOn}` : ''}${x.overdue ? ' (overdue)' : ''}`,
        compliance: x.compliance ?? '',
      })),
    };
  }

  private async set(tx: Tx, table: string, id: string, version: number, values: Record<string, unknown>) {
    const sets = Object.entries(values).filter(([, v]) => v !== undefined);
    if (!sets.length) return;
    const r = await tx.query(`update ${table} set ${sets.map(([k], i) => `${COLUMNS[k]} = $${i + 3}`).join(', ')} where id = $1 and version = $2`, [
      id, version, ...sets.map(([, v]) => v),
    ]);
    if (!r.rowCount) throw precondition();
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const a = await this.audit(tx, access, id);
    const recommendations = (await tx.query(`${RECOMMENDATION} where r.audit_id = $1 order by r.seq`, [id])).rows;
    return {
      ...a.row,
      recommendations,
      canManage: access.hasInInstitution('qa.data.manage', a.target.groupId, a.target.institutionId),
      canApprove: access.hasInInstitution('qa.data.verify', a.target.groupId, a.target.institutionId),
    };
  }

  private async audit(tx: Tx, access: AccessContext, id: string) {
    const row = (await tx.query(`${AUDIT} where a.id = $1`, [id])).rows[0];
    if (!row || !VIEW.some((p) => access.hasInInstitution(p, row.groupId, row.institutionId))) throw notFound('Audit');
    return { row, target: { groupId: row.groupId as string, institutionId: row.institutionId as string } };
  }

  private async auditOf(tx: Tx, id: string): Promise<string> {
    const r = (await tx.query('select audit_id from qa.audit_recommendations where id = $1', [id])).rows[0];
    if (!r) throw notFound('Recommendation');
    return r.audit_id;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string) {
    const r = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!r || !VIEW.some((p) => access.hasInInstitution(p, r.group_id, institutionId))) throw notFound('Institution');
    return { groupId: r.group_id as string, institutionId } satisfies Target;
  }
}
