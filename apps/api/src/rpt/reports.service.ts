import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { type FilterKey, GROUPED, REPORTS, type ReportDef } from './catalogue';
import { buildCharts } from './charts';
import { type Table, toCsv, toPdf, toXlsx } from './export';
import { loadIndicFonts } from './pdf-text';

/** At most this many rows in one run or export; the result says when there were more. */
export const MAX_ROWS = 10000;

export const runQuery = z.object({
  format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  institutionId: uuid.optional(),
  campusId: uuid.optional(),
  departmentId: uuid.optional(),
  programmeId: uuid.optional(),
  academicYearId: uuid.optional(),
  period: z.coerce.number().int().min(1).max(40).optional(),
  batchId: uuid.optional(),
});
export type RunQuery = z.infer<typeof runQuery>;

const COLUMN: Record<Exclude<FilterKey, 'date'>, string> = {
  institutionId: '_inst',
  campusId: '_campus',
  departmentId: '_dept',
  programmeId: '_programme',
  academicYearId: '_year',
  period: '_period',
  batchId: '_batch',
};

const MEDIA = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;

export interface FileOut {
  content: Buffer;
  mediaType: string;
  filename: string;
  /** For scheduled runs: what the file holds. */
  title?: string;
  summary?: string[];
  rows?: number;
}

/**
 * RPT-01: every report filters by date, institution, campus, department, programme, academic year,
 * period and batch (those that apply to it) and exports to Excel, CSV and PDF. Rows are limited
 * to where the user holds one of the report's permissions, down to the department.
 */
/** Where the user holds any of the permissions: everywhere, or these groups, institutions, campuses and departments. */
function reachOf(access: AccessContext, perms: string[]) {
  const reach = {
    all: false,
    groups: [] as string[],
    institutions: [] as string[],
    campuses: [] as string[],
    departments: [] as string[],
  };
  for (const perm of perms) {
    const s = access.scopeOf(perm);
    reach.all ||= s.all;
    reach.groups.push(...s.groupIds);
    reach.institutions.push(...s.institutionIds);
    reach.campuses.push(...s.campusIds);
    reach.departments.push(...s.departmentIds);
  }
  return reach;
}

@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService) {}

  catalogue(access: AccessContext) {
    return {
      data: REPORTS.filter((r) => r.permissions.some((p) => access.has(p))).map(({ sql: _s, charts: _c, ...r }) => ({ ...r, charts: (_c ?? []).map((c) => ({ key: c.key, title: c.title })) })),
      maxRows: MAX_ROWS,
    };
  }

  /**
   * Choices for the filter boxes: the institutions, campuses, departments, programmes, academic
   * years and batches inside the user's reach for the reports they can run.
   */
  async options(access: AccessContext) {
    const perms = [...new Set(REPORTS.flatMap((r) => r.permissions))].filter((x) => access.has(x));
    if (!perms.length) throw notFound('Report');
    const r = reachOf(access, perms);
    return this.db.tx(access, async (tx) => {
      const params = [r.all, r.groups, r.institutions, r.campuses, r.departments];
      // Institutions where the user reaches all of it, or a campus or department of it.
      const inst = `(select i.id from org.institutions i where $1::boolean or i.group_id = any ($2::uuid[]) or i.id = any ($3::uuid[])
                     union select c.institution_id from org.campuses c where c.id = any ($4::uuid[])
                     union select d.institution_id from org.departments d where d.id = any ($5::uuid[]))`;
      const q = async (sql: string) => (await tx.query(sql, params)).rows;
      const [institutions, campuses, departments, programmes, academicYears, batches] = await Promise.all([
        q(`select id, name from org.institutions where id in ${inst} order by name`),
        q(`select id, institution_id as "institutionId", name from org.campuses where institution_id in ${inst} order by name`),
        q(`select id, institution_id as "institutionId", campus_id as "campusId", name from org.departments where institution_id in ${inst} order by name`),
        q(
          `select id, institution_id as "institutionId", department_id as "departmentId", code::text || ' · ' || name as name from acad.programmes where institution_id in ${inst} order by code`,
        ),
        q(`select id, institution_id as "institutionId", label as name from acad.academic_years where institution_id in ${inst} order by start_date desc`),
        q(
          `select id, institution_id as "institutionId", code::text || ' · ' || name as name from acad.batches where institution_id in ${inst} and status = 'active' order by code`,
        ),
      ]);
      return {
        institutions,
        campuses,
        departments,
        programmes,
        academicYears,
        batches,
      };
    });
  }

  /** The report, if the user may run it with these filters; throws 404 or 422 otherwise. */
  check(access: AccessContext, key: string, q: RunQuery) {
    const def = REPORTS.find((r) => r.key === key);
    if (!def || !def.permissions.some((p) => access.has(p))) throw notFound('Report');
    const unsupported = (Object.keys(COLUMN) as (keyof typeof COLUMN)[]).filter((k) => q[k] !== undefined && !def.filters.includes(k));
    if ((q.from || q.to) && !def.filters.includes('date')) unsupported.push('date' as never);
    if (unsupported.length) {
      throw new Problem(422, 'validation', 'Validation failed', `This report cannot be filtered by ${unsupported.join(', ')}`);
    }
    if (q.from && q.to && q.from > q.to) throw new Problem(422, 'validation', 'Validation failed', 'The start date is after the end date');
    return def;
  }

  async run(access: AccessContext, key: string, q: RunQuery, opts: { scheduled?: string } = {}) {
    const def = this.check(access, key, q);

    return this.db.tx(access, async (tx) => {
      const { sql, params } = this.build(access, def, q);
      const rows = (await tx.query(sql, params)).rows as Record<string, unknown>[];
      const truncated = rows.length > MAX_ROWS;
      const data = rows.slice(0, MAX_ROWS);
      const filters = await this.describe(tx, def, q);
      await tx.query(`select ops.log_event('rpt.report_run', 'rpt.reports', null, $1::jsonb)`, [
        JSON.stringify({
          report: def.key,
          format: q.format,
          rows: data.length,
          ...(opts.scheduled ? { scheduled: opts.scheduled } : {}),
          filters: Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'format')),
        }),
      ]);
      const result = {
        key: def.key,
        title: def.title,
        columns: def.columns,
        filters,
        rows: data,
        total: data.length,
        truncated,
        charts: buildCharts(def.charts, def.columns, data),
      };
      if (q.format === 'json') return result;
      const stamp = new Date().toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      const table: Table = {
        title: def.title,
        subtitle: [
          filters.length ? filters.map((f) => `${f.label}: ${f.value}`).join('; ') : 'No filters',
          `${data.length} row${data.length === 1 ? '' : 's'}${truncated ? ` (only the first ${MAX_ROWS.toLocaleString('en-IN')}; narrow the filters)` : ''}. Generated ${stamp} IST ${opts.scheduled ? 'on a schedule for' : 'by'} ${access.user.displayName}.`,
        ],
        columns: def.columns,
        rows: data,
        charts: result.charts,
      };
      if (q.format === 'pdf') await loadIndicFonts();
      const content = q.format === 'csv' ? toCsv(table) : q.format === 'xlsx' ? toXlsx(table) : toPdf(table);
      const date = new Date().toISOString().slice(0, 10);
      return {
        content,
        mediaType: MEDIA[q.format],
        filename: `${def.key}-${date}.${q.format}`,
        title: def.title,
        summary: table.subtitle,
        rows: data.length,
      } satisfies FileOut;
    });
  }

  /** The report's query with the filters and the user's reach applied. */
  private build(access: AccessContext, def: ReportDef, q: RunQuery) {
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where: string[] = [];
    // Reach: everywhere, or the groups, institutions and departments where one of the permissions is held.
    const reach = reachOf(access, def.permissions);
    where.push(
      `(${p(reach.all)}::boolean or _group = any (${p(reach.groups)}::uuid[]) or _inst = any (${p(reach.institutions)}::uuid[])
        or _campus = any (${p(reach.campuses)}::uuid[]) or _dept = any (${p(reach.departments)}::uuid[]))`,
    );
    if (q.from) where.push(`_date >= ${p(q.from)}::date`);
    if (q.to) where.push(`_date <= ${p(q.to)}::date`);
    for (const [k, col] of Object.entries(COLUMN) as [keyof typeof COLUMN, string][]) {
      if (q[k] !== undefined) where.push(`${col} = ${p(q[k])}${k === 'period' ? '::int' : '::uuid'}`);
    }
    const filtered = `select * from (${def.sql}) base where ${where.join(' and ')}`;
    const outCols = def.columns.map((c) => `"${c.key}"`).join(', ');
    const grouped = GROUPED[def.key];
    const sql = grouped
      ? `select ${grouped.by.filter((b) => !b.startsWith('_')).join(', ')}, ${grouped.select} from (${filtered}) f
          group by ${grouped.by.join(', ')} order by ${def.orderBy} limit ${MAX_ROWS + 1}`
      : `select ${outCols} from (${filtered}) f order by ${def.orderBy} limit ${MAX_ROWS + 1}`;
    return { sql, params };
  }

  /** The filters used, with names rather than ids, for the report heading. */
  private async describe(tx: Tx, def: ReportDef, q: RunQuery) {
    const out: { key: string; label: string; value: string }[] = [];
    const name = async (sql: string, id: string) => ((await tx.query(sql, [id])).rows[0]?.n as string | undefined) ?? 'not found';
    if (q.from || q.to)
      out.push({
        key: 'date',
        label: def.dateLabel ?? 'Date',
        value: `${q.from ?? 'start'} to ${q.to ?? 'today'}`,
      });
    if (q.institutionId)
      out.push({
        key: 'institutionId',
        label: 'Institution',
        value: await name('select name as n from org.institutions where id = $1', q.institutionId),
      });
    if (q.campusId)
      out.push({
        key: 'campusId',
        label: 'Campus',
        value: await name('select name as n from org.campuses where id = $1', q.campusId),
      });
    if (q.departmentId)
      out.push({
        key: 'departmentId',
        label: 'Department',
        value: await name('select name as n from org.departments where id = $1', q.departmentId),
      });
    if (q.programmeId)
      out.push({
        key: 'programmeId',
        label: 'Programme',
        value: await name(`select code || ' ' || name as n from acad.programmes where id = $1`, q.programmeId),
      });
    if (q.academicYearId)
      out.push({
        key: 'academicYearId',
        label: 'Academic year',
        value: await name('select label as n from acad.academic_years where id = $1', q.academicYearId),
      });
    if (q.period !== undefined) out.push({ key: 'period', label: 'Period', value: String(q.period) });
    if (q.batchId)
      out.push({
        key: 'batchId',
        label: 'Batch',
        value: await name('select code::text as n from acad.batches where id = $1', q.batchId),
      });
    return out;
  }
}
