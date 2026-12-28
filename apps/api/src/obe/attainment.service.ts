import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);

export const settingsPut = z.strictObject({
  institutionId: uuid,
  targetPercent: z.number().gt(0).max(100),
  levels: z.array(z.strictObject({ level: z.number().int().min(1).max(5), minPercent: z.number().min(0).max(100) })).min(1).max(5),
  targetLevel: z.number().gt(0).max(5),
  poDirectWeight: z.number().min(0).max(100),
  // Weights of each assessment head in a CO's level, e.g. { internal: 40, external: 60 }; null pools all marks.
  headWeights: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/, 'A head is lower case letters, digits or _'), z.number().gt(0).max(100))
    .refine((w) => Object.keys(w).length >= 1 && Object.keys(w).length <= 10, 'Give from 1 to 10 heads')
    .nullable()
    .default(null),
  // Weight of direct CO attainment against course-end surveys (indirect); null keeps CO attainment direct only.
  coDirectWeight: z.number().min(0).max(100).nullable().default(null),
});
// fromQuestions: an online component counts by its questions' outcome tags instead of the coIds given.
export const mappingPut = z.strictObject({ coIds: z.array(uuid).max(50), fromQuestions: z.boolean().default(false) });
export const partsPut = z.strictObject({
  parts: z
    .array(z.strictObject({ label: z.string().trim().min(1).max(20), maxMarks: z.number().gt(0).max(1000), coIds: z.array(uuid).max(20) }))
    .max(100)
    .refine((ps) => new Set(ps.map((p) => p.label.toLowerCase())).size === ps.length, 'each question needs its own label'),
});
export const schemeQuery = z.object({ programmeVersionId: uuid.optional(), academicYearId: uuid.optional() });
export const programmeQuery = z.object({ programmeVersionId: uuid, academicYearId: uuid });
export const freezePost = z.strictObject({ programmeVersionId: uuid, academicYearId: uuid, reason: z.string().trim().min(3).max(500).optional() });
export const unfreezePost = z.strictObject({ reason: z.string().trim().min(3).max(500) });
export const programmeView = programmeQuery.extend({ live: z.enum(['true', 'false']).optional() });
export const indirectPut = z.strictObject({
  poId: uuid,
  academicYearId: uuid,
  level: z.number().min(0).max(5),
  source: z.string().trim().min(3).max(300),
});

export interface Rules {
  targetPercent: number;
  levels: { level: number; minPercent: number }[];
  targetLevel: number;
  poDirectWeight: number;
  headWeights?: Record<string, number> | null;
  coDirectWeight?: number | null;
}

/** The attainment level reached when `percent` of students attain: the highest level whose threshold is met, or 0. */
export function levelFor(rules: Rules, percent: number | null): number | null {
  if (percent === null) return null;
  let level = 0;
  for (const l of [...rules.levels].sort((a, b) => a.level - b.level)) if (percent >= l.minPercent) level = l.level;
  return level;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A CO's level from its levels per head, weighted by the institution's head weights among the heads that have a level. */
export function blendHeads(weights: Record<string, number>, levels: Record<string, number | null>): number | null {
  let weight = 0;
  let total = 0;
  for (const [head, w] of Object.entries(weights)) {
    const l = levels[head];
    if (l === null || l === undefined) continue;
    weight += w;
    total += w * l;
  }
  return weight ? round2(total / weight) : null;
}

/** Direct PO attainment: CO levels weighted by their CO-PO mapping strength. */
export function poDirect(links: { strength: number; level: number | null }[]): number | null {
  const counted = links.filter((l) => l.level !== null);
  const weight = counted.reduce((t, l) => t + l.strength, 0);
  return weight ? round2(counted.reduce((t, l) => t + l.strength * (l.level as number), 0) / weight) : null;
}

/** PO attainment from direct and indirect, by the institution's weights; direct alone while no indirect level is recorded. */
export function poFinal(rules: Rules, direct: number | null, indirect: number | null): number | null {
  if (direct === null) return null;
  if (indirect === null) return direct;
  return round2((rules.poDirectWeight * direct + (100 - rules.poDirectWeight) * indirect) / 100);
}

type Row = Record<string, unknown>;
const VIEW = ['obe.attainment.view', 'obe.mapping.manage', 'obe.settings.manage'];

/** QAC-03 and QAC-04: CO attainment from mapped assessments, and PO attainment through the CO-PO matrix. */
@Injectable()
export class AttainmentService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ rules

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = { groupId: await this.groupOf(tx, institutionId), institutionId };
      if (!VIEW.some((p) => access.hasInInstitution(p, t.groupId, institutionId))) throw notFound('Institution');
      return { institutionId, ...((await this.rulesRow(tx, institutionId)) ?? { version: null, targetPercent: null, levels: [], targetLevel: null, poDirectWeight: null, headWeights: null, coDirectWeight: null }) };
    });
  }

  putSettings(access: AccessContext, version: number | null, input: z.infer<typeof settingsPut>) {
    return this.run(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('obe.settings.manage', { groupId, institutionId: input.institutionId });
      const levels = JSON.stringify([...input.levels].sort((a, b) => a.level - b.level));
      const heads = input.headWeights ? JSON.stringify(input.headWeights) : null;
      const cur = await this.rulesRow(tx, input.institutionId);
      if (!cur) {
        await tx.query(
          `insert into obe.settings (group_id, institution_id, target_percent, levels, target_level, po_direct_weight, head_weights, co_direct_weight, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $8, $9, $7, $7)`,
          [groupId, input.institutionId, input.targetPercent, levels, input.targetLevel, input.poDirectWeight, access.user.id, heads, input.coDirectWeight],
        );
      } else {
        if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
        const r = await tx.query(
          `update obe.settings set target_percent = $3, levels = $4, target_level = $5, po_direct_weight = $6, head_weights = $8, co_direct_weight = $9, updated_by = $7
            where institution_id = $1 and version = $2`,
          [input.institutionId, version, input.targetPercent, levels, input.targetLevel, input.poDirectWeight, access.user.id, heads, input.coDirectWeight],
        );
        if (!r.rowCount) throw precondition();
      }
      return { institutionId: input.institutionId, ...(await this.rulesRow(tx, input.institutionId)) };
    });
  }

  // ------------------------------------------------------------ one subject (an assessment scheme)

  /** Approved assessment schemes (one per subject and year), with how many of their components are mapped. */
  listSchemes(access: AccessContext, q: z.infer<typeof schemeQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select s.id, s.status, s.group_id as "groupId", s.institution_id as "institutionId", pr.department_id as "departmentId",
                s.programme_version_id as "programmeVersionId", s.academic_year_id as "academicYearId",
                pr.code || ' ' || v.version_label as "programmeLabel", sub.code as "subjectCode", sub.name as "subjectName", y.label as "yearLabel",
                (select count(*)::int from exm.scheme_components c where c.scheme_id = s.id) as components,
                (select count(*)::int from exm.scheme_components c where c.scheme_id = s.id
                    and (exists (select 1 from obe.component_outcomes x where x.component_id = c.id)
                         or exists (select 1 from obe.question_tag_components g where g.component_id = c.id))) as "mappedComponents"
           from exm.schemes s join acad.programme_versions v on v.id = s.programme_version_id join acad.programmes pr on pr.id = v.programme_id
           join acad.subjects sub on sub.id = s.subject_id join acad.academic_years y on y.id = s.academic_year_id
          where s.status <> 'draft' and ($1::uuid is null or s.programme_version_id = $1) and ($2::uuid is null or s.academic_year_id = $2)
          order by y.start_date desc, "programmeLabel", sub.code limit 500`,
        [q.programmeVersionId ?? null, q.academicYearId ?? null],
      );
      return { data: rows.filter((r) => VIEW.some((p) => access.has(p, target(r)))) };
    });
  }

  scheme(access: AccessContext, schemeId: string) {
    return this.db.tx(access, (tx) => this.schemeDetail(tx, access, schemeId));
  }

  /** Replaces the course outcomes one component assesses, or makes an online component count by its questions' tags. */
  mapComponent(access: AccessContext, schemeId: string, componentId: string, coIds: string[], fromQuestions = false) {
    return this.run(access, async (tx) => {
      const s = await this.schemeRow(tx, access, schemeId);
      access.assert('obe.mapping.manage', target(s));
      const c = (await tx.query('select 1 from exm.scheme_components where id = $1 and scheme_id = $2', [componentId, schemeId])).rows[0];
      if (!c) throw notFound('Component');
      const want = fromQuestions ? [] : [...new Set(coIds)];
      // Mapped as a whole or by tags, the assessment is no longer split into questions.
      if (fromQuestions || want.length) await tx.query('delete from obe.component_parts where component_id = $1', [componentId]);
      if (fromQuestions) {
        await tx.query(
          `insert into obe.question_tag_components (group_id, institution_id, component_id, created_by) values ($1, $2, $3, $4)
           on conflict (component_id) do nothing`,
          [s.groupId, s.institutionId, componentId, access.user.id],
        );
      } else {
        await tx.query('delete from obe.question_tag_components where component_id = $1', [componentId]);
      }
      await tx.query('delete from obe.component_outcomes where component_id = $1 and co_id <> all ($2::uuid[])', [componentId, want]);
      for (const co of want) {
        await tx.query(
          `insert into obe.component_outcomes (group_id, institution_id, component_id, co_id, created_by)
           values ($1, $2, $3, $4, $5) on conflict (component_id, co_id) do nothing`,
          [s.groupId, s.institutionId, componentId, co, access.user.id],
        );
      }
      return this.schemeDetail(tx, access, schemeId);
    });
  }

  /**
   * Splits an assessment into its questions, each with its marks and the course outcomes it assesses,
   * for question-wise marks; an empty list puts it back to a whole assessment. Not once marks are entered by question.
   */
  setParts(access: AccessContext, schemeId: string, componentId: string, parts: z.infer<typeof partsPut>['parts']) {
    return this.run(access, async (tx) => {
      const s = await this.schemeRow(tx, access, schemeId);
      access.assert('obe.mapping.manage', target(s));
      const c = (await tx.query('select 1 from exm.scheme_components where id = $1 and scheme_id = $2', [componentId, schemeId])).rows[0];
      if (!c) throw notFound('Component');
      await tx.query('delete from obe.component_parts where component_id = $1', [componentId]);
      for (const [i, p] of parts.entries()) {
        await tx.query(
          `insert into obe.component_parts (group_id, institution_id, component_id, seq, label, max_marks, co_ids, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [s.groupId, s.institutionId, componentId, i + 1, p.label, p.maxMarks, [...new Set(p.coIds)], access.user.id],
        );
      }
      if (parts.length) {
        await tx.query('delete from obe.component_outcomes where component_id = $1', [componentId]);
        await tx.query('delete from obe.question_tag_components where component_id = $1', [componentId]);
      }
      return this.schemeDetail(tx, access, schemeId);
    });
  }

  // ------------------------------------------------------------ a programme in a year

  /** A programme's attainment in a year: the frozen snapshot if the year is frozen (unless live is asked for), else live. */
  programme(access: AccessContext, q: z.infer<typeof programmeView>) {
    return this.db.tx(access, async (tx) => {
      const live = await this.programmeLive(tx, access, q);
      const frozen = await this.freezeRow(tx, q.programmeVersionId, q.academicYearId);
      if (!frozen) return { ...live, frozen: null };
      const info = { id: frozen.id, version: frozen.version, at: frozen.frozenAt, by: frozen.frozenBy, reason: frozen.reason };
      return q.live === 'true' ? { ...live, frozen: info, live: true } : { ...frozen.snapshot, frozen: info, live: false };
    });
  }

  /** Freezes a programme's attainment for a year: keeps a snapshot and stops its mappings and indirect levels changing. */
  freeze(access: AccessContext, input: z.infer<typeof freezePost>) {
    return this.run(access, async (tx) => {
      const live = await this.programmeLive(tx, access, input);
      access.assert('obe.settings.manage', { groupId: live.groupId, institutionId: live.institutionId });
      if (!live.rules) throw new Problem(409, 'conflict', 'Conflict', 'Set the attainment rules before freezing attainment');
      if (await this.freezeRow(tx, input.programmeVersionId, input.academicYearId)) throw new Problem(409, 'conflict', 'Conflict', 'This year is already frozen');
      await tx.query(
        `insert into obe.attainment_freezes (group_id, institution_id, programme_version_id, academic_year_id, snapshot, reason, frozen_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [live.groupId, live.institutionId, input.programmeVersionId, input.academicYearId, JSON.stringify(live), input.reason ?? null, access.user.id],
      );
      const f = await this.freezeRow(tx, input.programmeVersionId, input.academicYearId);
      return { ...live, frozen: { id: f!.id, version: f!.version, at: f!.frozenAt, by: f!.frozenBy, reason: f!.reason }, live: false };
    });
  }

  unfreeze(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, async (tx) => {
      const f = (
        await tx.query(
          `select group_id as "groupId", institution_id as "institutionId", programme_version_id as "pv", academic_year_id as "year", unfrozen_at as "unfrozenAt"
             from obe.attainment_freezes where id = $1`,
          [id],
        )
      ).rows[0];
      if (!f || !VIEW.some((p) => access.hasInInstitution(p, f.groupId, f.institutionId))) throw notFound('Frozen attainment');
      access.assert('obe.settings.manage', { groupId: f.groupId, institutionId: f.institutionId });
      if (f.unfrozenAt) throw new Problem(409, 'conflict', 'Conflict', 'This year is no longer frozen');
      const r = await tx.query(
        `update obe.attainment_freezes set unfrozen_at = now(), unfrozen_by = $3, unfreeze_reason = $4, version = version + 1 where id = $1 and version = $2`,
        [id, version, access.user.id, reason],
      );
      if (!r.rowCount) throw precondition();
      return { ...(await this.programmeLive(tx, access, { programmeVersionId: f.pv, academicYearId: f.year })), frozen: null };
    });
  }

  /** Every freeze of a programme's attainment, newest first, with who froze and unfroze it and why. */
  freezes(access: AccessContext, q: z.infer<typeof programmeQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.programmeLive(tx, access, q, false);
      const { rows } = await tx.query(
        `select f.id, f.version, f.frozen_at as "frozenAt", fu.display_name as "frozenBy", f.reason,
                f.unfrozen_at as "unfrozenAt", uu.display_name as "unfrozenBy", f.unfreeze_reason as "unfreezeReason"
           from obe.attainment_freezes f left join iam.users fu on fu.id = f.frozen_by left join iam.users uu on uu.id = f.unfrozen_by
          where f.programme_version_id = $1 and f.academic_year_id = $2 order by f.frozen_at desc`,
        [q.programmeVersionId, q.academicYearId],
      );
      return { data: rows };
    });
  }

  private async freezeRow(tx: Tx, pv: string, year: string) {
    return (
      (
        await tx.query(
          `select f.id, f.version, f.snapshot, f.reason, f.frozen_at as "frozenAt", u.display_name as "frozenBy"
             from obe.attainment_freezes f left join iam.users u on u.id = f.frozen_by
            where f.programme_version_id = $1 and f.academic_year_id = $2 and f.unfrozen_at is null`,
          [pv, year],
        )
      ).rows[0] ?? null
    );
  }

  private async programmeLive(tx: Tx, access: AccessContext, q: z.infer<typeof programmeQuery>, compute = true) {
    {
      const pv = (
        await tx.query(
          `select v.id, v.group_id as "groupId", v.institution_id as "institutionId", p.department_id as "departmentId",
                  p.code || ' ' || v.version_label as "programmeLabel", p.name as "programmeName"
             from acad.programme_versions v join acad.programmes p on p.id = v.programme_id where v.id = $1`,
          [q.programmeVersionId],
        )
      ).rows[0];
      if (!pv || !VIEW.some((p) => access.has(p, target(pv)))) throw notFound('Programme version');
      const year = (await tx.query('select id, label from acad.academic_years where id = $1 and institution_id = $2', [q.academicYearId, pv.institutionId])).rows[0];
      if (!year) throw notFound('Academic year');
      const rules = compute ? await this.rulesRow(tx, pv.institutionId) : null;
      const schemes = (
        await tx.query(
          `select s.id, sub.code as "subjectCode", sub.name as "subjectName" from exm.schemes s join acad.subjects sub on sub.id = s.subject_id
            where s.programme_version_id = $1 and s.academic_year_id = $2 and s.status <> 'draft' order by sub.code`,
          [pv.id, year.id],
        )
      ).rows;
      const coLevel = new Map<string, number | null>();
      const subjects = [];
      for (const s of schemes) {
        const cos = rules ? await this.coRows(tx, s.id, rules) : [];
        for (const c of cos) coLevel.set(c.id as string, c.level as number | null);
        subjects.push({ schemeId: s.id, subjectCode: s.subjectCode, subjectName: s.subjectName, cos: cos.map((c) => ({ id: c.id, code: c.code, level: c.level })) });
      }
      const pos = (
        await tx.query(
          `select o.id, o.kind, o.code, o.statement, i.id as "indirectId", i.version as "indirectVersion", i.level::float8 as "indirectLevel", i.source as "indirectSource"
             from acad.programme_outcomes o left join obe.po_indirect i on i.po_id = o.id and i.academic_year_id = $2
            where o.programme_version_id = $1 order by o.kind, o.code`,
          [pv.id, year.id],
        )
      ).rows;
      const links = (
        await tx.query(
          `select m.po_id as "poId", m.co_id as "coId", m.strength from acad.co_po_mappings m where m.programme_version_id = $1`,
          [pv.id],
        )
      ).rows;
      return {
        programmeVersionId: pv.id,
        programmeLabel: pv.programmeLabel,
        programmeName: pv.programmeName,
        groupId: pv.groupId,
        institutionId: pv.institutionId,
        academicYearId: year.id,
        yearLabel: year.label,
        rules,
        subjects,
        outcomes: pos.map((o) => {
          const mine = links.filter((l) => l.poId === o.id && coLevel.has(l.coId)).map((l) => ({ strength: l.strength as number, level: coLevel.get(l.coId) ?? null }));
          const direct = poDirect(mine);
          const indirect = (o.indirectLevel as number | null) ?? null;
          const final = rules ? poFinal(rules, direct, indirect) : null;
          return {
            id: o.id, kind: o.kind, code: o.code, statement: o.statement, mappedCos: mine.length, direct,
            indirect: o.indirectId ? { id: o.indirectId, version: o.indirectVersion, level: indirect, source: o.indirectSource } : null,
            final, met: final === null || !rules ? null : final >= rules.targetLevel,
          };
        }),
      };
    }
  }

  putIndirect(access: AccessContext, input: z.infer<typeof indirectPut>) {
    return this.run(access, async (tx) => {
      const po = (
        await tx.query(
          `select o.group_id as "groupId", o.institution_id as "institutionId", p.department_id as "departmentId"
             from acad.programme_outcomes o join acad.programme_versions v on v.id = o.programme_version_id join acad.programmes p on p.id = v.programme_id
            where o.id = $1`,
          [input.poId],
        )
      ).rows[0];
      if (!po || !VIEW.some((p) => access.has(p, target(po)))) throw notFound('Programme outcome');
      access.assert('obe.settings.manage', target(po));
      const { rows } = await tx.query(
        `insert into obe.po_indirect (group_id, institution_id, po_id, academic_year_id, level, source, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7)
         on conflict (po_id, academic_year_id) do update set level = excluded.level, source = excluded.source, updated_by = excluded.updated_by
         returning id, version, level::float8 as level, source`,
        [po.groupId, po.institutionId, input.poId, input.academicYearId, input.level, input.source, access.user.id],
      );
      return rows[0];
    });
  }

  removeIndirect(access: AccessContext, id: string, version: number) {
    return this.run(access, async (tx) => {
      const row = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from obe.po_indirect where id = $1', [id])).rows[0];
      if (!row) throw notFound('Indirect attainment');
      access.assert('obe.settings.manage', target(row));
      const r = await tx.query('delete from obe.po_indirect where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  // ------------------------------------------------------------ helpers

  private async schemeRow(tx: Tx, access: AccessContext, id: string) {
    const s = (
      await tx.query(
        `select s.id, s.status, s.group_id as "groupId", s.institution_id as "institutionId", pr.department_id as "departmentId",
                s.programme_version_id as "programmeVersionId", pr.code || ' ' || v.version_label as "programmeLabel", sub.code as "subjectCode",
                sub.name as "subjectName", s.academic_year_id as "academicYearId", y.label as "yearLabel"
           from exm.schemes s join acad.programme_versions v on v.id = s.programme_version_id join acad.programmes pr on pr.id = v.programme_id
           join acad.subjects sub on sub.id = s.subject_id join acad.academic_years y on y.id = s.academic_year_id
          where s.id = $1`,
        [id],
      )
    ).rows[0];
    if (!s || !VIEW.some((p) => access.has(p, target(s)))) throw notFound('Assessment scheme');
    return s as Row;
  }

  private async schemeDetail(tx: Tx, access: AccessContext, id: string) {
    const s = await this.schemeRow(tx, access, id);
    const rules = await this.rulesRow(tx, s.institutionId as string);
    const components = (
      await tx.query(
        `select c.id, c.seq, c.name, c.max_marks::float8 as "maxMarks", t.name as "examTypeName", t.head, t.mode,
                exists (select 1 from obe.question_tag_components g where g.component_id = c.id) as "fromQuestions",
                coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'maxMarks', p.max_marks, 'coIds', p.co_ids) order by p.seq)
                            from obe.component_parts p where p.component_id = c.id), '[]') as parts,
                coalesce((select array_agg(x.co_id) from obe.component_outcomes x where x.component_id = c.id), '{}') as "coIds",
                (select count(*)::int from exm.mark_sheets sh where sh.component_id = c.id) as sheets,
                (select count(*)::int from exm.mark_sheets sh where sh.component_id = c.id and sh.status = 'approved') as "approvedSheets"
           from exm.scheme_components c join exm.exam_types t on t.id = c.exam_type_id where c.scheme_id = $1 order by c.seq`,
        [id],
      )
    ).rows;
    const courseOutcomes = (
      await tx.query(
        `select o.id, o.code, o.statement from acad.course_outcomes o join exm.schemes sc on sc.subject_id = o.subject_id and sc.programme_version_id = o.programme_version_id
          where sc.id = $1 order by o.code`,
        [id],
      )
    ).rows;
    return { ...s, rules, components, courseOutcomes, outcomes: rules ? await this.coRows(tx, id, rules) : null };
  }

  /**
   * Each CO's attainment in a scheme. With head weights, the level is worked out per head (internal,
   * external, ...) and blended by the weights; the pooled counts are still shown alongside.
   */
  /**
   * Each CO's attainment in a scheme: direct (from marks) and, where the institution weighs it,
   * indirect (from course-end survey ratings), blended into the level that counts.
   * Indirect attainment only adds to direct: a CO not assessed directly has no level.
   */
  private async coRows(tx: Tx, schemeId: string, rules: Rules) {
    const direct = await this.directRows(tx, schemeId, rules);
    const w = rules.coDirectWeight;
    if (w === null || w === undefined) return direct.map((r) => ({ ...r, directLevel: r.level, indirect: null }));
    const survey = new Map(
      (
        await tx.query(
          `select co_code as code, respondents, attained, average_percent::float8 as "averagePercent" from obe.co_survey($1, $2)`,
          [schemeId, rules.targetPercent],
        )
      ).rows.map((r) => [String(r.code).toUpperCase(), r]),
    );
    return direct.map((r) => {
      const x = survey.get(String(r.code).toUpperCase());
      const percent = x?.respondents ? round2((x.attained * 100) / x.respondents) : null;
      const indirect = { respondents: x?.respondents ?? 0, attained: x?.attained ?? 0, averagePercent: x?.averagePercent ?? null, percent, level: levelFor(rules, percent) };
      const level =
        r.level === null ? null : indirect.level === null ? r.level : round2((w * r.level + (100 - w) * indirect.level) / 100);
      return { ...r, directLevel: r.level, indirect, level, met: level === null ? null : level >= rules.targetLevel };
    });
  }

  private async directRows(tx: Tx, schemeId: string, rules: Rules) {
    const tally = async (head: string | null) => {
      const { rows } = await tx.query(
        `select o.id, o.code, o.statement, t.components, t.students, t.attained, t.average_percent::float8 as "averagePercent"
           from obe.co_tally($1, $2, $3) t join acad.course_outcomes o on o.id = t.co_id order by o.code`,
        [schemeId, rules.targetPercent, head],
      );
      return rows.map((r) => {
        const percent = r.students ? round2((r.attained * 100) / r.students) : null;
        return { ...r, percent, level: levelFor(rules, percent) };
      });
    };
    const pooled = await tally(null);
    const weights = rules.headWeights;
    if (!weights) return pooled.map((r) => ({ ...r, heads: null, met: r.level === null ? null : r.level >= rules.targetLevel }));
    // Heads in the order the scheme's components first use them, then any weighted head the scheme does not use.
    const used = (
      await tx.query(
        'select t.head from exm.scheme_components c join exm.exam_types t on t.id = c.exam_type_id where c.scheme_id = $1 group by t.head order by min(c.seq)',
        [schemeId],
      )
    ).rows.map((r) => r.head as string);
    const heads = [...used, ...Object.keys(weights).filter((h) => !used.includes(h)).sort()];
    const byHead = new Map<string, Map<string, Awaited<ReturnType<typeof tally>>[number]>>();
    for (const h of heads) byHead.set(h, new Map((await tally(h)).map((r) => [r.id as string, r])));
    return pooled.map((r) => {
      const per = heads.map((head) => {
        const x = byHead.get(head)?.get(r.id as string);
        return { head, weight: weights[head] ?? null, components: x?.components ?? 0, students: x?.students ?? 0, attained: x?.attained ?? 0, percent: x?.percent ?? null, level: x?.level ?? null };
      });
      const level = blendHeads(weights, Object.fromEntries(per.map((h) => [h.head, h.level])));
      return { ...r, heads: per, level, met: level === null ? null : level >= rules.targetLevel };
    });
  }

  private async rulesRow(tx: Tx, institutionId: string): Promise<(Rules & { version: number }) | null> {
    const { rows } = await tx.query(
      `select version, target_percent::float8 as "targetPercent", levels, target_level::float8 as "targetLevel", po_direct_weight::float8 as "poDirectWeight",
              head_weights as "headWeights", co_direct_weight::float8 as "coDirectWeight"
         from obe.settings where institution_id = $1`,
      [institutionId],
    );
    return rows[0] ?? null;
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}

function target(r: Row): Target {
  return { groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string | null) ?? null };
}
