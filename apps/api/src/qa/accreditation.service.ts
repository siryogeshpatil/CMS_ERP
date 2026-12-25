import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import type { Table } from '../rpt/export';
import type * as S from './accreditation.schemas';
import { SOURCES } from './sources';

type Row = Record<string, unknown>;
type Framework = { id: string; groupId: string; institutionId: string | null; unit: 'institution' | 'programme'; version: number };

const ALL = ['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const DATA_VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

const FRAMEWORK = `select f.id, f.group_id as "groupId", f.institution_id as "institutionId", i.name as "institutionName", f.code::text as code,
                          f.name, f.body, f.unit, f.description, f.version
                     from qa.frameworks f left join org.institutions i on i.id = f.institution_id`;
const VERSION = `select v.id, v.framework_id as "frameworkId", v.label, v.status, v.copied_from as "copiedFrom", v.published_at as "publishedAt",
                        v.version, (select count(*)::int from qa.criteria c where c.version_id = v.id) as criteria,
                        (select count(*)::int from qa.metrics m where m.version_id = v.id) as metrics
                   from qa.framework_versions v`;
const METRIC = `select m.id, m.criterion_id as "criterionId", m.code, m.title, m.kind, m.value_type as "valueType", m.unit,
                       m.weightage::float8 as weightage, m.description, m.seq, m.source, m.version
                  from qa.metrics m`;
const VALUE = `select mv.id, mv.metric_id as "metricId", mv.programme_id as "programmeId", mv.number_value::float8 as "numberValue",
                      mv.text_value as "textValue", mv.bool_value as "boolValue", mv.notes, mv.status, mv.finalised_at as "finalisedAt",
                      u.display_name as "finalisedBy", mv.updated_at as "updatedAt", mv.version
                 from qa.metric_values mv left join iam.users u on u.id = mv.finalised_by`;
const EVIDENCE = `select e.id, e.group_id as "groupId", e.institution_id as "institutionId", e.academic_year_id as "academicYearId",
                         y.label as "yearLabel", e.programme_id as "programmeId", p.code::text as "programmeCode", e.title, e.description,
                         e.url, e.file_id as "fileId", fo.original_name as "fileName", fo.size_bytes::int as "fileSize", e.version,
                         e.created_at as "createdAt",
                         coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'code', m.code, 'title', m.title) order by m.code)
                                     from qa.evidence_metrics em join qa.metrics m on m.id = em.metric_id where em.evidence_id = e.id), '[]') as metrics
                    from qa.evidence e join acad.academic_years y on y.id = e.academic_year_id
                    left join acad.programmes p on p.id = e.programme_id left join files.objects fo on fo.id = e.file_id`;

/**
 * QAC-01 and QAC-02: accreditation frameworks as versioned data (criteria, key indicators and
 * metrics), each institution's metric values per academic year, and evidence linked to metrics.
 */
@Injectable()
export class AccreditationService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ frameworks

  /** Frameworks the user can see; with an institution, only those that institution uses. */
  listFrameworks(access: AccessContext, q: z.infer<typeof S.frameworkQuery>) {
    return this.db.tx(access, async (tx) => {
      let groupId: string | null = null;
      if (q.institutionId) {
        groupId = await this.groupOf(tx, q.institutionId);
        if (!ALL.some((p) => access.hasInInstitution(p, groupId as string, q.institutionId as string))) throw notFound('Institution');
      }
      const { rows } = await tx.query(
        `${FRAMEWORK}
          where ($1::uuid is null or (f.group_id = $2 and (f.institution_id is null or f.institution_id = $1)))
          order by f.institution_id nulls first, f.code`,
        [q.institutionId ?? null, groupId],
      );
      const visible = rows.filter((f) => this.canSee(access, f as Framework));
      const versions = visible.length
        ? (await tx.query(`${VERSION} where v.framework_id = any ($1) order by v.created_at`, [visible.map((f) => f.id)])).rows
        : [];
      return {
        data: visible.map((f) => ({ ...f, canManage: this.canManage(access, f as Framework), versions: versions.filter((v) => v.frameworkId === f.id) })),
      };
    });
  }

  createFramework(access: AccessContext, input: z.infer<typeof S.frameworkCreate>) {
    return this.run(access, 'Framework', async (tx) => {
      if (input.institutionId) {
        const g = await this.groupOf(tx, input.institutionId);
        if (g !== input.groupId) throw notFound('Institution');
      }
      access.assert('qa.framework.manage', targetOf({ groupId: input.groupId, institutionId: input.institutionId ?? null }));
      const { rows } = await tx.query(
        `insert into qa.frameworks (group_id, institution_id, code, name, body, unit, description, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [input.groupId, input.institutionId ?? null, input.code, input.name, input.body, input.unit, input.description, access.user.id],
      );
      return this.frameworkDetail(tx, access, rows[0].id);
    });
  }

  framework(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.frameworkDetail(tx, access, id));
  }

  updateFramework(access: AccessContext, id: string, version: number, input: z.infer<typeof S.frameworkUpdate>) {
    return this.run(access, 'Framework', async (tx) => {
      const f = await this.managedFramework(tx, access, id);
      const cols: Record<string, string> = { name: 'name', body: 'body', unit: 'unit', description: 'description' };
      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      if (entries.length) {
        const sets = entries.map(([k], i) => `${cols[k]} = $${i + 3}`);
        const r = await tx.query(`update qa.frameworks set ${sets.join(', ')} where id = $1 and version = $2`, [f.id, version, ...entries.map(([, v]) => v)]);
        if (!r.rowCount) throw precondition();
      } else if (f.version !== version) throw precondition();
      return this.frameworkDetail(tx, access, id);
    });
  }

  // ------------------------------------------------------------ versions

  createVersion(access: AccessContext, frameworkId: string, input: z.infer<typeof S.versionCreate>) {
    return this.run(access, 'Framework', async (tx) => {
      await this.managedFramework(tx, access, frameworkId);
      let id: string;
      if (input.copyFrom) {
        const src = await tx.query('select framework_id from qa.framework_versions where id = $1', [input.copyFrom]);
        if (src.rows[0]?.framework_id !== frameworkId) throw unprocessable('Copy from a version of this framework', [{ path: 'copyFrom', message: 'not a version of this framework' }]);
        id = (await tx.query('select qa.copy_version($1, $2) as id', [input.copyFrom, input.label])).rows[0].id;
      } else {
        id = (await tx.query('insert into qa.framework_versions (framework_id, label) values ($1, $2) returning id', [frameworkId, input.label])).rows[0].id;
      }
      return this.versionDetail(tx, access, id);
    });
  }

  version(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.versionDetail(tx, access, id));
  }

  updateVersion(access: AccessContext, id: string, version: number, label: string) {
    return this.versionChange(access, id, version, 'label = $3', [label]);
  }

  publishVersion(access: AccessContext, id: string, version: number) {
    return this.versionChange(access, id, version, `status = 'published'`, []);
  }

  retireVersion(access: AccessContext, id: string, version: number) {
    return this.versionChange(access, id, version, `status = 'retired'`, []);
  }

  removeVersion(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Version', async (tx) => {
      await this.managedVersion(tx, access, id);
      const r = await tx.query('delete from qa.framework_versions where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  // ------------------------------------------------------------ criteria and metrics

  addCriterion(access: AccessContext, versionId: string, input: z.infer<typeof S.criterionCreate>) {
    return this.run(access, 'Version', async (tx) => {
      await this.managedVersion(tx, access, versionId);
      await tx.query('insert into qa.criteria (version_id, parent_id, code, title, seq) values ($1, $2, $3, $4, $5)', [
        versionId, input.parentId ?? null, input.code, input.title, input.seq,
      ]);
      return this.versionDetail(tx, access, versionId);
    });
  }

  updateCriterion(access: AccessContext, id: string, version: number, input: z.infer<typeof S.criterionUpdate>) {
    return this.run(access, 'Criterion', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'criteria', id, 'Criterion');
      await this.managedVersion(tx, access, versionId);
      const cols: Record<string, string> = { code: 'code', title: 'title', parentId: 'parent_id', seq: 'seq' };
      await this.patch(tx, 'qa.criteria', id, version, cols, input);
      return this.versionDetail(tx, access, versionId);
    });
  }

  removeCriterion(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Criterion', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'criteria', id, 'Criterion');
      await this.managedVersion(tx, access, versionId);
      const r = await tx.query('delete from qa.criteria where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  addMetric(access: AccessContext, criterionId: string, input: z.infer<typeof S.metricCreate>) {
    return this.run(access, 'Criterion', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'criteria', criterionId, 'Criterion');
      await this.managedVersion(tx, access, versionId);
      await tx.query(
        `insert into qa.metrics (criterion_id, code, title, kind, value_type, unit, weightage, description, seq)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [criterionId, input.code, input.title, input.kind, input.valueType, input.unit, input.weightage, input.description, input.seq],
      );
      return this.versionDetail(tx, access, versionId);
    });
  }

  updateMetric(access: AccessContext, id: string, version: number, input: z.infer<typeof S.metricUpdate>) {
    return this.run(access, 'Metric', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'metrics', id, 'Metric');
      await this.managedVersion(tx, access, versionId);
      const cols: Record<string, string> = {
        code: 'code', title: 'title', kind: 'kind', valueType: 'value_type', unit: 'unit', weightage: 'weightage', description: 'description', seq: 'seq',
      };
      await this.patch(tx, 'qa.metrics', id, version, cols, input);
      return this.versionDetail(tx, access, versionId);
    });
  }

  /** Links a metric to a data source, or unlinks it with null. Allowed on a published version too. */
  setSource(access: AccessContext, id: string, version: number, source: string | null) {
    return this.run(access, 'Metric', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'metrics', id, 'Metric');
      await this.managedVersion(tx, access, versionId);
      if (source) {
        const src = SOURCES.find((x) => x.key === source);
        if (!src) throw unprocessable('Unknown data source', [{ path: 'source', message: 'choose one of the listed data sources' }]);
        const m = (await tx.query('select value_type from qa.metrics where id = $1', [id])).rows[0];
        if (m.value_type !== src.valueType) {
          throw unprocessable('The source does not fit', [{ path: 'source', message: `this source gives a ${src.valueType === 'percent' ? 'percentage' : 'number'}, and the metric takes a ${m.value_type.replace('_', '/')}` }]);
        }
      }
      const r = await tx.query('update qa.metrics set source = $3, updated_by = app.current_user_id() where id = $1 and version = $2', [id, version, source]);
      if (!r.rowCount) throw precondition();
      return this.versionDetail(tx, access, versionId);
    });
  }

  /** Works out every linked metric for the institution and year, and records it as a draft value. Final values are left alone. */
  fill(access: AccessContext, q: z.infer<typeof S.workspaceQuery>) {
    return this.run(access, 'Metric', async (tx) => {
      const ctx = await this.dataContext(tx, access, q.institutionId, q.versionId, q.academicYearId, q.programmeId ?? null, ['qa.data.manage']);
      access.assert('qa.data.manage', ctx.target);
      const y = (await tx.query(`select to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e, label from acad.academic_years where id = $1`, [q.academicYearId])).rows[0];
      const metrics = (await tx.query('select id, code, source from qa.metrics where version_id = $1 and source is not null order by seq, code', [q.versionId])).rows;
      const out = { filled: [] as { code: string; value: number; detail: string }[], skipped: [] as { code: string; reason: string }[] };
      const today = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
      for (const m of metrics) {
        const src = SOURCES.find((x) => x.key === m.source);
        if (!src) {
          out.skipped.push({ code: m.code, reason: 'its data source is no longer offered' });
          continue;
        }
        const cur = (
          await tx.query(
            'select id, status from qa.metric_values where metric_id = $1 and institution_id = $2 and academic_year_id = $3 and programme_id is not distinct from $4',
            [m.id, q.institutionId, q.academicYearId, ctx.programmeId],
          )
        ).rows[0];
        if (cur?.status === 'final') {
          out.skipped.push({ code: m.code, reason: 'its value is final; reopen it to fill it again' });
          continue;
        }
        const r = (await tx.query('select value::float8 as value, detail from qa.source_value($1, $2, $3, $4, $5)', [q.institutionId, y.s, y.e, src.byProgramme ? ctx.programmeId : null, src.key])).rows[0];
        const value = Number(r?.value ?? 0);
        const notes = `Filled from data on ${today}: ${src.label}, ${y.label}${ctx.programmeId && src.byProgramme ? ', this programme' : ''}. ${r?.detail ?? ''}.`.slice(0, 2000);
        if (cur) {
          await tx.query('update qa.metric_values set number_value = $2, text_value = null, bool_value = null, notes = $3, updated_by = app.current_user_id() where id = $1', [cur.id, value, notes]);
        } else {
          await tx.query(
            `insert into qa.metric_values (group_id, institution_id, metric_id, academic_year_id, programme_id, number_value, notes, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
            [ctx.target.groupId, q.institutionId, m.id, q.academicYearId, ctx.programmeId, value, notes, access.user.id],
          );
        }
        out.filled.push({ code: m.code, value, detail: r?.detail ?? '' });
      }
      return out;
    });
  }

  /** The framework's data for an institution and year as a table, for Excel or PDF. */
  async exportTable(access: AccessContext, q: z.infer<typeof S.workspaceQuery>): Promise<Table> {
    const w = await this.workspace(access, q);
    const names = await this.db.tx(access, async (tx) => ({
      inst: (await tx.query('select name from org.institutions where id = $1', [q.institutionId])).rows[0]?.name as string,
      year: (await tx.query('select label from acad.academic_years where id = $1', [q.academicYearId])).rows[0]?.label as string,
      prog: q.programmeId ? ((await tx.query(`select code || ' ' || name as n from acad.programmes where id = $1`, [q.programmeId])).rows[0]?.n as string) : null,
    }));
    const crit = new Map((w.criteria as Row[]).map((c) => [c.id as string, c]));
    type M = Row & { criterionId: string; value: Row | null; evidence: Row[] };
    const ms = w.metrics as M[];
    const shown = (m: M) => {
      const v = m.value as Row | null;
      if (!v) return '';
      if (v.numberValue !== null && v.numberValue !== undefined) return `${v.numberValue}${m.valueType === 'percent' ? '%' : ''}${m.unit ? ` ${m.unit}` : ''}`;
      if (v.boolValue !== null && v.boolValue !== undefined) return v.boolValue ? 'Yes' : 'No';
      return (v.textValue as string) ?? '';
    };
    const stamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    await this.db.tx(access, (tx) =>
      tx.query(`select ops.log_event('qa.data_exported', 'qa.framework_versions', $1, $2::jsonb)`, [q.versionId, JSON.stringify({ institutionId: q.institutionId, academicYearId: q.academicYearId, programmeId: q.programmeId ?? null })]),
    );
    return {
      title: `${(w.framework as Row).name} ${w.version.label}: ${names.inst}${names.prog ? `, ${names.prog}` : ''}, ${names.year}`,
      subtitle: [
        `Ready: ${w.total.ready} of ${w.total.metrics} metrics have a final value and evidence. ${w.readiness.map((r) => `${r.code} ${r.ready}/${r.metrics}`).join(', ')}.`,
        `Generated ${stamp} IST by ${access.user.displayName}. Draft values are not yet checked by a verifier.`,
      ],
      columns: [
        { key: 'criterion', label: 'Criterion', type: 'text' },
        { key: 'code', label: 'Metric', type: 'text' },
        { key: 'title', label: 'Asks for', type: 'text' },
        { key: 'value', label: 'Value', type: 'text' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'evidence', label: 'Evidence', type: 'text' },
        { key: 'notes', label: 'Notes', type: 'text' },
      ],
      rows: ms.map((m) => {
        const c = crit.get(m.criterionId);
        const v = m.value as Row | null;
        return {
          criterion: c ? `${c.code} ${c.title}` : '',
          code: m.code,
          title: m.title,
          value: shown(m),
          status: v ? (v.status === 'final' ? 'Final' : 'Draft') : 'No value',
          evidence: (m.evidence as Row[]).map((e) => e.title).join('; '),
          notes: v?.notes ?? '',
        };
      }),
    };
  }

  removeMetric(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Metric', async (tx) => {
      const versionId = await this.versionOfChild(tx, 'metrics', id, 'Metric');
      await this.managedVersion(tx, access, versionId);
      const r = await tx.query('delete from qa.metrics where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  // ------------------------------------------------------------ data entry and readiness

  /**
   * One framework version for one institution and academic year (and programme, for programme-level
   * frameworks): every metric with its value and linked evidence, and readiness per criterion.
   */
  workspace(access: AccessContext, q: z.infer<typeof S.workspaceQuery>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.dataContext(tx, access, q.institutionId, q.versionId, q.academicYearId, q.programmeId ?? null, DATA_VIEW);
      const v = await this.versionDetail(tx, access, q.versionId);
      const values = (
        await tx.query(
          `${VALUE} where mv.institution_id = $1 and mv.academic_year_id = $2 and mv.programme_id is not distinct from $3
             and mv.metric_id in (select id from qa.metrics where version_id = $4)`,
          [q.institutionId, q.academicYearId, ctx.programmeId, q.versionId],
        )
      ).rows;
      const evidence = (
        await tx.query(
          `select em.metric_id as "metricId", e.id, e.title, e.url, fo.original_name as "fileName", e.programme_id as "programmeId"
             from qa.evidence_metrics em join qa.evidence e on e.id = em.evidence_id left join files.objects fo on fo.id = e.file_id
            where e.institution_id = $1 and e.academic_year_id = $2 and (e.programme_id is null or e.programme_id is not distinct from $3)
              and em.metric_id in (select id from qa.metrics where version_id = $4)
            order by e.title`,
          [q.institutionId, q.academicYearId, ctx.programmeId, q.versionId],
        )
      ).rows;
      const metrics = (v.metrics as Row[]).map((m) => ({
        criterionId: m.criterionId as string,
        ...m,
        value: values.find((x) => x.metricId === m.id) ?? null,
        evidence: evidence.filter((e) => e.metricId === m.id).map(({ metricId: _m, ...e }) => e),
      }));
      const criteria = v.criteria as Row[];
      const topOf = (criterionId: string) => {
        const c = criteria.find((x) => x.id === criterionId);
        return (c?.parentId as string | null) ?? criterionId;
      };
      const tally = (list: typeof metrics) => ({
        metrics: list.length,
        withValue: list.filter((m) => m.value).length,
        final: list.filter((m) => m.value?.status === 'final').length,
        withEvidence: list.filter((m) => m.evidence.length > 0).length,
        ready: list.filter((m) => m.value?.status === 'final' && m.evidence.length > 0).length,
      });
      const readiness = criteria
        .filter((c) => !c.parentId)
        .map((c) => ({ criterionId: c.id, code: c.code, title: c.title, ...tally(metrics.filter((m) => topOf(m.criterionId) === c.id)) }));
      return {
        framework: v.framework,
        version: { id: v.id, label: v.label, status: v.status },
        institutionId: q.institutionId,
        academicYearId: q.academicYearId,
        programmeId: ctx.programmeId,
        canManage: access.has('qa.data.manage', ctx.target),
        canVerify: access.has('qa.data.verify', ctx.target),
        criteria,
        metrics,
        readiness,
        total: tally(metrics),
      };
    });
  }

  /** Records (or, with If-Match, changes) a draft value for a metric. */
  putValue(access: AccessContext, version: number | null, input: z.infer<typeof S.valuePut>) {
    return this.run(access, 'Metric', async (tx) => {
      const m = (await tx.query('select version_id from qa.metrics where id = $1', [input.metricId])).rows[0];
      if (!m) throw notFound('Metric');
      const ctx = await this.dataContext(tx, access, input.institutionId, m.version_id, input.academicYearId, input.programmeId ?? null, ['qa.data.manage']);
      access.assert('qa.data.manage', ctx.target);
      const cols = {
        n: typeof input.value === 'number' ? input.value : null,
        t: typeof input.value === 'string' ? input.value.trim() : null,
        b: typeof input.value === 'boolean' ? input.value : null,
      };
      const cur = (
        await tx.query(
          'select id from qa.metric_values where metric_id = $1 and institution_id = $2 and academic_year_id = $3 and programme_id is not distinct from $4',
          [input.metricId, input.institutionId, input.academicYearId, ctx.programmeId],
        )
      ).rows[0];
      let id: string;
      if (!cur) {
        id = (
          await tx.query(
            `insert into qa.metric_values (group_id, institution_id, metric_id, academic_year_id, programme_id, number_value, text_value, bool_value, notes, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning id`,
            [ctx.target.groupId, input.institutionId, input.metricId, input.academicYearId, ctx.programmeId, cols.n, cols.t, cols.b, input.notes, access.user.id],
          )
        ).rows[0].id;
      } else {
        if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version of the value you are changing');
        const r = await tx.query(
          'update qa.metric_values set number_value = $3, text_value = $4, bool_value = $5, notes = $6 where id = $1 and version = $2',
          [cur.id, version, cols.n, cols.t, cols.b, input.notes],
        );
        if (!r.rowCount) throw precondition();
        id = cur.id;
      }
      return (await tx.query(`${VALUE} where mv.id = $1`, [id])).rows[0];
    });
  }

  finaliseValue(access: AccessContext, id: string, version: number) {
    return this.valueStatus(access, id, version, 'final');
  }

  reopenValue(access: AccessContext, id: string, version: number) {
    return this.valueStatus(access, id, version, 'draft');
  }

  // ------------------------------------------------------------ evidence

  listEvidence(access: AccessContext, q: z.infer<typeof S.evidenceQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      if (!DATA_VIEW.some((p) => access.hasInInstitution(p, groupId, q.institutionId))) throw notFound('Institution');
      const { rows } = await tx.query(
        `${EVIDENCE} where e.institution_id = $1 and ($2::uuid is null or e.academic_year_id = $2) order by y.start_date desc, e.title limit 1000`,
        [q.institutionId, q.academicYearId ?? null],
      );
      return { data: rows, canManage: access.has('qa.data.manage', { groupId, institutionId: q.institutionId }) };
    });
  }

  async upload(access: AccessContext, institutionId: string, content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found) throw unprocessable('Unknown file type', [{ path: 'file', message: 'this is not a PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    // Check the permission before the contents reach storage.
    await this.db.tx(access, async (tx) => access.assert('qa.data.manage', { groupId: await this.groupOf(tx, institutionId), institutionId }));
    const key = await this.store.put(content);
    try {
      return await this.run(access, 'Institution', async (tx) => {
        access.assert('qa.data.manage', { groupId: await this.groupOf(tx, institutionId), institutionId });
        const id = (
          await tx.query('select qa.add_file($1, $2, $3, $4, $5, $6, $7) as id', [institutionId, name, found.kind, found.mediaType, content.length, sha, key])
        ).rows[0].id as string;
        return { id, name, kind: found.kind, sizeBytes: content.length, sha256: sha };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  createEvidence(access: AccessContext, input: z.infer<typeof S.evidenceCreate>) {
    return this.run(access, 'Evidence', async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      const t = { groupId, institutionId: input.institutionId };
      if (!DATA_VIEW.some((p) => access.hasInInstitution(p, groupId, input.institutionId))) throw notFound('Institution');
      access.assert('qa.data.manage', t);
      const y = await tx.query('select 1 from acad.academic_years where id = $1 and institution_id = $2', [input.academicYearId, input.institutionId]);
      if (!y.rowCount) throw notFound('Academic year');
      if (input.programmeId) await this.programmeIn(tx, input.programmeId, input.institutionId);
      if (input.fileId) {
        const f = await tx.query('select 1 from files.objects where id = $1 and institution_id = $2 and uploaded_by = $3', [input.fileId, input.institutionId, access.user.id]);
        if (!f.rowCount) throw unprocessable('Upload the file first', [{ path: 'fileId', message: 'not a file you uploaded for this institution' }]);
        const used = await tx.query('select 1 from qa.evidence where file_id = $1', [input.fileId]);
        if (used.rowCount) throw conflict('That file is already attached to other evidence');
      }
      const id = (
        await tx.query(
          `insert into qa.evidence (group_id, institution_id, academic_year_id, programme_id, title, description, file_id, url, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) returning id`,
          [groupId, input.institutionId, input.academicYearId, input.programmeId ?? null, input.title, input.description, input.fileId ?? null, input.url ?? null, access.user.id],
        )
      ).rows[0].id as string;
      await this.link(tx, id, input.metricIds);
      return (await tx.query(`${EVIDENCE} where e.id = $1`, [id])).rows[0];
    });
  }

  setEvidenceMetrics(access: AccessContext, id: string, metricIds: string[]) {
    return this.run(access, 'Evidence', async (tx) => {
      await this.managedEvidence(tx, access, id);
      await tx.query('delete from qa.evidence_metrics where evidence_id = $1 and not (metric_id = any ($2::uuid[]))', [id, metricIds]);
      await this.link(tx, id, metricIds);
      await tx.query('update qa.evidence set updated_by = $2 where id = $1', [id, access.user.id]);
      return (await tx.query(`${EVIDENCE} where e.id = $1`, [id])).rows[0];
    });
  }

  removeEvidence(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Evidence', async (tx) => {
      await this.managedEvidence(tx, access, id);
      const r = await tx.query('delete from qa.evidence where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  evidenceFile(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const e = await this.evidenceRow(tx, access, id);
      if (!e.fileId) throw notFound('File');
      const { rows } = await tx.query('select storage_key as key, media_type as "mediaType", original_name as name from files.objects where id = $1', [e.fileId]);
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) } as { content: Buffer; mediaType: string; name: string };
    });
  }

  // ------------------------------------------------------------ helpers

  private canSee(access: AccessContext, f: Framework) {
    return ALL.some((p) => (f.institutionId ? access.hasInInstitution(p, f.groupId, f.institutionId) : access.hasInGroup(p, f.groupId)));
  }

  /** A shared framework is managed at group scope; an institution's own at that institution. */
  private canManage(access: AccessContext, f: Framework) {
    return access.has('qa.framework.manage', targetOf(f));
  }

  private async frameworkRow(tx: Tx, access: AccessContext, id: string): Promise<Framework & Row> {
    const f = (await tx.query(`${FRAMEWORK} where f.id = $1`, [id])).rows[0];
    if (!f || !this.canSee(access, f)) throw notFound('Framework');
    return f;
  }

  private async managedFramework(tx: Tx, access: AccessContext, id: string) {
    const f = await this.frameworkRow(tx, access, id);
    access.assert('qa.framework.manage', targetOf(f));
    return f;
  }

  private async frameworkDetail(tx: Tx, access: AccessContext, id: string) {
    const f = await this.frameworkRow(tx, access, id);
    const versions = (await tx.query(`${VERSION} where v.framework_id = $1 order by v.created_at`, [id])).rows;
    return { ...f, canManage: this.canManage(access, f), versions };
  }

  private async versionRow(tx: Tx, access: AccessContext, id: string) {
    const v = (await tx.query(`${VERSION} where v.id = $1`, [id])).rows[0];
    if (!v) throw notFound('Version');
    return { v, f: await this.frameworkRow(tx, access, v.frameworkId).catch(() => Promise.reject(notFound('Version'))) };
  }

  private async managedVersion(tx: Tx, access: AccessContext, id: string) {
    const { v, f } = await this.versionRow(tx, access, id);
    access.assert('qa.framework.manage', targetOf(f));
    return v;
  }

  private async versionDetail(tx: Tx, access: AccessContext, id: string) {
    const { v, f } = await this.versionRow(tx, access, id);
    const criteria = (
      await tx.query(
        `select c.id, c.parent_id as "parentId", c.code, c.title, c.seq, c.version from qa.criteria c where c.version_id = $1
          order by coalesce((select p.seq from qa.criteria p where p.id = c.parent_id), c.seq), coalesce(c.parent_id, c.id), c.parent_id nulls first, c.seq, c.code`,
        [id],
      )
    ).rows;
    const metrics = (await tx.query(`${METRIC} where m.version_id = $1 order by m.seq, m.code`, [id])).rows;
    const order = new Map(criteria.map((c, i) => [c.id, i]));
    metrics.sort((a, b) => (order.get(a.criterionId) ?? 0) - (order.get(b.criterionId) ?? 0));
    return { ...v, framework: { ...f, canManage: this.canManage(access, f) }, criteria, metrics };
  }

  private async versionChange(access: AccessContext, id: string, version: number, set: string, params: unknown[]) {
    return this.run(access, 'Version', async (tx) => {
      await this.managedVersion(tx, access, id);
      const r = await tx.query(`update qa.framework_versions set ${set} where id = $1 and version = $2`, [id, version, ...params]);
      if (!r.rowCount) throw precondition();
      return this.versionDetail(tx, access, id);
    });
  }

  private async versionOfChild(tx: Tx, table: 'criteria' | 'metrics', id: string, what: string): Promise<string> {
    const r = await tx.query(`select version_id from qa.${table} where id = $1`, [id]);
    if (!r.rows[0]) throw notFound(what);
    return r.rows[0].version_id;
  }

  private async patch(tx: Tx, table: string, id: string, version: number, cols: Record<string, string>, input: Row) {
    const entries = Object.entries(input).filter(([, v]) => v !== undefined);
    if (!entries.length) {
      const r = await tx.query(`select 1 from ${table} where id = $1 and version = $2`, [id, version]);
      if (!r.rowCount) throw precondition();
      return;
    }
    const sets = entries.map(([k], i) => `${cols[k]} = $${i + 3}`);
    const r = await tx.query(`update ${table} set ${sets.join(', ')} where id = $1 and version = $2`, [id, version, ...entries.map(([, v]) => v)]);
    if (!r.rowCount) throw precondition();
  }

  /** Checks the institution, version, year and programme fit together, and that the user may see the data. */
  private async dataContext(tx: Tx, access: AccessContext, institutionId: string, versionId: string, yearId: string, programmeId: string | null, perms: string[]) {
    const groupId = await this.groupOf(tx, institutionId);
    const target = { groupId, institutionId };
    if (!perms.some((p) => access.hasInInstitution(p, groupId, institutionId)) && !DATA_VIEW.some((p) => access.hasInInstitution(p, groupId, institutionId))) {
      throw notFound('Institution');
    }
    const { f } = await this.versionRow(tx, access, versionId);
    if (f.groupId !== groupId || (f.institutionId && f.institutionId !== institutionId)) throw notFound('Version');
    const y = await tx.query('select 1 from acad.academic_years where id = $1 and institution_id = $2', [yearId, institutionId]);
    if (!y.rowCount) throw notFound('Academic year');
    if (f.unit === 'programme') {
      if (!programmeId) throw unprocessable('Choose the programme', [{ path: 'programmeId', message: 'this framework records values per programme' }]);
      await this.programmeIn(tx, programmeId, institutionId);
    } else if (programmeId) {
      throw unprocessable('This framework records values for the whole institution', [{ path: 'programmeId', message: 'leave the programme out' }]);
    }
    return { target, programmeId: f.unit === 'programme' ? programmeId : null };
  }

  private async programmeIn(tx: Tx, programmeId: string, institutionId: string) {
    const p = await tx.query('select 1 from acad.programmes where id = $1 and institution_id = $2', [programmeId, institutionId]);
    if (!p.rowCount) throw notFound('Programme');
  }

  private async valueStatus(access: AccessContext, id: string, version: number, status: 'final' | 'draft') {
    return this.run(access, 'Value', async (tx) => {
      const v = (await tx.query('select group_id as "groupId", institution_id as "institutionId", status from qa.metric_values where id = $1', [id])).rows[0];
      if (!v || !DATA_VIEW.some((p) => access.hasInInstitution(p, v.groupId, v.institutionId))) throw notFound('Value');
      access.assert('qa.data.verify', { groupId: v.groupId, institutionId: v.institutionId });
      if (v.status === status) throw conflict(status === 'final' ? 'This value is already final' : 'This value is already a draft');
      const r = await tx.query('update qa.metric_values set status = $3 where id = $1 and version = $2', [id, version, status]);
      if (!r.rowCount) throw precondition();
      return (await tx.query(`${VALUE} where mv.id = $1`, [id])).rows[0];
    });
  }

  private async evidenceRow(tx: Tx, access: AccessContext, id: string) {
    const e = (await tx.query(`${EVIDENCE} where e.id = $1`, [id])).rows[0];
    if (!e || !DATA_VIEW.some((p) => access.hasInInstitution(p, e.groupId, e.institutionId))) throw notFound('Evidence');
    return e;
  }

  private async managedEvidence(tx: Tx, access: AccessContext, id: string) {
    const e = await this.evidenceRow(tx, access, id);
    access.assert('qa.data.manage', { groupId: e.groupId, institutionId: e.institutionId });
    return e;
  }

  private async link(tx: Tx, evidenceId: string, metricIds: string[]) {
    for (const m of [...new Set(metricIds)]) {
      await tx.query('insert into qa.evidence_metrics (evidence_id, metric_id, group_id, institution_id) select id, $2, group_id, institution_id from qa.evidence where id = $1 on conflict do nothing', [evidenceId, m]);
    }
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private run<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('metric') ? 'Metric' : msg.startsWith('institution') ? 'Institution' : what);
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}

function targetOf(f: { groupId: string; institutionId: string | null }): Target {
  return f.institutionId ? { groupId: f.groupId, institutionId: f.institutionId } : { groupId: f.groupId };
}
