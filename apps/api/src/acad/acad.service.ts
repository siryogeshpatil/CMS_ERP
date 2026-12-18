import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, Problem, unprocessable } from '../common/problem';
import { AUTHORITIES } from '../org/org.service';
import type * as S from './acad.schemas';
import { gradeFor, RULES_TEMPLATE, rulesV1, type RulesV1 } from './rules';

export const CATEGORIES: TableDef = {
  table: 'acad.programme_categories',
  fields: { groupId: 'group_id', code: 'code', name: 'name', status: 'status' },
};
export const REGULATIONS: TableDef = {
  table: 'acad.regulations',
  fields: {
    groupId: 'group_id', authorityId: 'authority_id', code: 'code', name: 'name', description: 'description', status: 'status',
  },
};
export const REGULATION_VERSIONS: TableDef = {
  table: 'acad.regulation_versions',
  fields: {
    groupId: 'group_id', regulationId: 'regulation_id', versionNo: 'version_no', effectiveFrom: 'effective_from',
    status: 'status', rules: 'rules', ordinanceRef: 'ordinance_ref', notes: 'notes',
    publishedAt: 'published_at', publishedBy: 'published_by',
  },
  jsonFields: ['rules'],
};
export const PROGRAMMES: TableDef = {
  table: 'acad.programmes',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', departmentId: 'department_id', categoryId: 'category_id',
    authorityId: 'authority_id', code: 'code', name: 'name', status: 'status',
  },
};
export const PROGRAMME_VERSIONS: TableDef = {
  table: 'acad.programme_versions',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeId: 'programme_id',
    regulationVersionId: 'regulation_version_id', versionLabel: 'version_label', structureType: 'structure_type',
    periodCount: 'period_count', durationValue: 'duration_value::float8', durationUnit: 'duration_unit',
    minCredits: 'min_credits::float8', appliesFromBatch: 'applies_from_batch', appliesToBatch: 'applies_to_batch',
    status: 'status', publishedAt: 'published_at', publishedBy: 'published_by',
  },
};
export const PERIODS: TableDef = {
  table: 'acad.programme_periods',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id', seqNo: 'seq_no',
    label: 'label', creditsRequired: 'credits_required::float8',
  },
};
export const SUBJECTS: TableDef = {
  table: 'acad.subjects',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', departmentId: 'department_id', code: 'code', name: 'name',
    subjectType: 'subject_type', credits: 'credits::float8', ltpHours: 'ltp_hours', status: 'status',
  },
  jsonFields: ['ltpHours'],
};
export const CURRICULUM: TableDef = {
  table: 'acad.curriculum_subjects',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmePeriodId: 'programme_period_id', subjectId: 'subject_id',
    isElective: 'is_elective', electiveGroup: 'elective_group', creditsOverride: 'credits_override::float8',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };

/** Numeric columns are read as float8 for JSON; writes must target the real column name. */
export function writable(def: TableDef): TableDef {
  return { ...def, fields: Object.fromEntries(Object.entries(def.fields).map(([k, v]) => [k, v.replace(/::.*$/, '')])) };
}

@Injectable()
export class AcadService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ categories

  listCategories(access: AccessContext, q: { groupId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, CATEGORIES, f, q);
    });
  }

  createCategory(access: AccessContext, input: S.CategoryCreate) {
    return this.db.tx(access, async (tx) => {
      access.assert('acad.programme.manage', { groupId: input.groupId });
      return insertRow<Row>(tx, CATEGORIES, input, access.user.id);
    });
  }

  updateCategory(access: AccessContext, id: string, version: number, input: S.CategoryUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, CATEGORIES, id, 'Programme category', true);
        access.assert('acad.programme.manage', { groupId: row.groupId as string });
        return updateRow<Row>(tx, CATEGORIES, id, version, input, 'Programme category');
      },
      { reason },
    );
  }

  // ----------------------------------------------------------- regulations

  listRegulations(access: AccessContext, q: { groupId?: string; authorityId?: string; status?: string; q?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `group_id = ${p}`, q.groupId);
      f.add((p) => `authority_id = ${p}`, q.authorityId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `(name ilike '%' || ${p} || '%' or code ilike ${p} || '%')`, q.q);
      return listRows<Row>(tx, REGULATIONS, f, q);
    });
  }

  getRegulation(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, REGULATIONS, id, 'Regulation');
      access.assertInGroup('acad.regulation.view', row.groupId as string);
      return row;
    });
  }

  createRegulation(access: AccessContext, input: S.RegulationCreate) {
    return this.db.tx(access, async (tx) => {
      access.assert('acad.regulation.manage', { groupId: input.groupId });
      await this.visible(tx, AUTHORITIES, input.authorityId, 'University or awarding body');
      return insertRow<Row>(tx, REGULATIONS, input, access.user.id);
    });
  }

  updateRegulation(access: AccessContext, id: string, version: number, input: S.RegulationUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, REGULATIONS, id, 'Regulation', true);
        access.assert('acad.regulation.manage', { groupId: row.groupId as string });
        return updateRow<Row>(tx, REGULATIONS, id, version, input, 'Regulation');
      },
      { reason },
    );
  }

  // --------------------------------------------------- regulation versions

  listRegulationVersions(access: AccessContext, q: { regulationId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `regulation_id = ${p}`, q.regulationId);
      f.add((p) => `status = ${p}::acad.version_status`, q.status);
      return listRows<Row>(tx, REGULATION_VERSIONS, f, q);
    });
  }

  getRegulationVersion(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, REGULATION_VERSIONS, id, 'Regulation version');
      access.assertInGroup('acad.regulation.view', row.groupId as string);
      return row;
    });
  }

  /** A new draft gets the next version number. Rules come from the request, an earlier version, or the template. */
  createRegulationVersion(access: AccessContext, input: S.RegulationVersionCreate) {
    return this.db.tx(access, async (tx) => {
      const reg = await getRow<Row>(tx, REGULATIONS, input.regulationId, 'Regulation', true);
      access.assert('acad.regulation.manage', { groupId: reg.groupId as string });
      if (reg.status !== 'active') throw conflict('This regulation is inactive');
      let rules: unknown = input.rules;
      if (!rules && input.copyFromVersionId) {
        const src = await getRow<Row>(tx, REGULATION_VERSIONS, input.copyFromVersionId, 'Regulation version');
        if (src.regulationId !== reg.id) throw unprocessable('copyFromVersionId must be a version of the same regulation');
        rules = src.rules;
      }
      const valid = checkRules(rules ?? RULES_TEMPLATE);
      const { rows } = await tx.query(
        'select coalesce(max(version_no), 0) + 1 as n from acad.regulation_versions where regulation_id = $1',
        [reg.id],
      );
      return insertRow<Row>(
        tx,
        REGULATION_VERSIONS,
        {
          groupId: reg.groupId, regulationId: reg.id, versionNo: rows[0].n, effectiveFrom: input.effectiveFrom,
          rules: valid, ordinanceRef: input.ordinanceRef, notes: input.notes,
        },
        access.user.id,
      );
    });
  }

  updateRegulationVersion(access: AccessContext, id: string, version: number, input: S.RegulationVersionUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, REGULATION_VERSIONS, id, 'Regulation version', true);
        access.assert('acad.regulation.manage', { groupId: row.groupId as string });
        if (row.status !== 'draft') throw conflict(`This version is ${row.status} and can no longer be changed; create a new version`);
        const values = { ...input, rules: input.rules === undefined ? undefined : checkRules(input.rules) };
        return updateRow<Row>(tx, REGULATION_VERSIONS, id, version, values, 'Regulation version');
      },
      { reason },
    );
  }

  setRegulationVersionStatus(access: AccessContext, id: string, version: number, to: 'published' | 'retired', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, REGULATION_VERSIONS, id, 'Regulation version', true);
        access.assert('acad.regulation.publish', { groupId: row.groupId as string });
        if (to === 'published') {
          if (row.status !== 'draft') throw conflict(`This version is already ${row.status}`);
          checkRules(row.rules); // the schema may have tightened since the draft was saved
        } else if (row.status !== 'published') {
          throw conflict('Only a published version can be retired');
        }
        return updateRow<Row>(tx, REGULATION_VERSIONS, id, version, { status: to }, 'Regulation version');
      },
      { reason },
    );
  }

  /**
   * Rule preview (PRG-06): applies a version's passing, grading and attendance rules to
   * sample scores, so a draft can be checked before it is published. Nothing is stored.
   */
  previewRules(access: AccessContext, id: string, input: S.RulePreview) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, REGULATION_VERSIONS, id, 'Regulation version');
      access.assertInGroup('acad.regulation.view', row.groupId as string);
      const rules = checkRules(row.rules);
      return { data: input.samples.map((s) => previewSample(rules, s)) };
    });
  }

  // ------------------------------------------------------------ programmes

  listProgrammes(access: AccessContext, q: { institutionId?: string; departmentId?: string; categoryId?: string; status?: string; q?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `department_id = ${p}`, q.departmentId);
      f.add((p) => `category_id = ${p}`, q.categoryId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `(name ilike '%' || ${p} || '%' or code ilike ${p} || '%')`, q.q);
      return listRows<Row>(tx, PROGRAMMES, f, q);
    });
  }

  getProgramme(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, PROGRAMMES, id, 'Programme');
      access.assert('acad.programme.view', targetOf(row));
      return row;
    });
  }

  createProgramme(access: AccessContext, input: S.ProgrammeCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institutionTarget(tx, input.institutionId);
      access.assert('acad.programme.manage', { ...inst, departmentId: input.departmentId ?? null });
      const cat = await this.visible(tx, CATEGORIES, input.categoryId, 'Programme category');
      if (cat.groupId !== inst.groupId) throw unprocessable('The category belongs to another group');
      if (cat.status !== 'active') throw unprocessable('The category is inactive');
      if (input.authorityId) await this.visible(tx, AUTHORITIES, input.authorityId, 'University or awarding body');
      return insertRow<Row>(tx, PROGRAMMES, { ...input, groupId: inst.groupId }, access.user.id);
    });
  }

  updateProgramme(access: AccessContext, id: string, version: number, input: S.ProgrammeUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, PROGRAMMES, id, 'Programme', true);
        access.assert('acad.programme.manage', targetOf(row));
        if (input.authorityId) await this.visible(tx, AUTHORITIES, input.authorityId, 'University or awarding body');
        return updateRow<Row>(tx, PROGRAMMES, id, version, input, 'Programme');
      },
      { reason },
    );
  }

  // ---------------------------------------------------- programme versions

  listProgrammeVersions(access: AccessContext, q: { programmeId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `programme_id = ${p}`, q.programmeId);
      f.add((p) => `status = ${p}::acad.version_status`, q.status);
      return listRows<Row>(tx, PROGRAMME_VERSIONS, f, q);
    });
  }

  getProgrammeVersion(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const { row, prog } = await this.programmeVersionWithParent(tx, id);
      access.assert('acad.programme.view', targetOf(prog));
      return row;
    });
  }

  createProgrammeVersion(access: AccessContext, input: S.ProgrammeVersionCreate) {
    return this.db.tx(access, async (tx) => {
      const prog = await getRow<Row>(tx, PROGRAMMES, input.programmeId, 'Programme');
      access.assert('acad.programme.manage', targetOf(prog));
      if (prog.status !== 'active') throw conflict('This programme is inactive');
      await this.checkRegulationFor(tx, prog, input.regulationVersionId, input.structureType);
      const { periodLabel, ...values } = input;
      const pv = await insertRow<Row>(
        tx,
        writable(PROGRAMME_VERSIONS),
        { ...values, groupId: prog.groupId, institutionId: prog.institutionId },
        access.user.id,
      );
      if (periodLabel) {
        for (let n = 1; n <= input.periodCount; n++) {
          await insertRow(
            tx,
            writable(PERIODS),
            { groupId: prog.groupId, institutionId: prog.institutionId, programmeVersionId: pv.id, seqNo: n, label: `${periodLabel} ${n}` },
            access.user.id,
          );
        }
      }
      return getRow<Row>(tx, PROGRAMME_VERSIONS, pv.id as string, 'Programme version');
    });
  }

  updateProgrammeVersion(access: AccessContext, id: string, version: number, input: S.ProgrammeVersionUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const { row, prog } = await this.programmeVersionWithParent(tx, id, true);
        access.assert('acad.programme.manage', targetOf(prog));
        if (row.status !== 'draft') throw conflict(`This version is ${row.status} and can no longer be changed; create a new version`);
        const from = input.appliesFromBatch ?? (row.appliesFromBatch as number);
        const to = input.appliesToBatch === undefined ? (row.appliesToBatch as number | null) : input.appliesToBatch;
        if (to != null && to < from) throw unprocessable('appliesToBatch must be the same as or after appliesFromBatch');
        if (input.regulationVersionId || input.structureType) {
          await this.checkRegulationFor(
            tx, prog,
            input.regulationVersionId ?? (row.regulationVersionId as string),
            input.structureType ?? (row.structureType as string),
          );
        }
        return updateRow<Row>(tx, writable(PROGRAMME_VERSIONS), id, version, input, 'Programme version').then(() =>
          getRow<Row>(tx, PROGRAMME_VERSIONS, id, 'Programme version'),
        );
      },
      { reason },
    );
  }

  setProgrammeVersionStatus(access: AccessContext, id: string, version: number, to: 'published' | 'retired', reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const { row, prog } = await this.programmeVersionWithParent(tx, id, true);
        access.assert('acad.programme.publish', targetOf(prog));
        if (to === 'published' && row.status !== 'draft') throw conflict(`This version is already ${row.status}`);
        if (to === 'retired' && row.status !== 'published') throw conflict('Only a published version can be retired');
        await updateRow<Row>(tx, writable(PROGRAMME_VERSIONS), id, version, { status: to }, 'Programme version');
        return getRow<Row>(tx, PROGRAMME_VERSIONS, id, 'Programme version');
      },
      { reason },
    );
  }

  /** Periods in order, each with its subjects, plus credit totals. */
  structure(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const { row, prog } = await this.programmeVersionWithParent(tx, id);
      access.assert('acad.programme.view', targetOf(prog));
      const periods = (
        await tx.query(
          `select id, version, seq_no as "seqNo", label, credits_required::float8 as "creditsRequired"
             from acad.programme_periods where programme_version_id = $1 order by seq_no`,
          [id],
        )
      ).rows;
      const subjects = (
        await tx.query(
          `select c.id, c.version, c.programme_period_id as "periodId", c.subject_id as "subjectId",
                  c.is_elective as "isElective", c.elective_group as "electiveGroup",
                  c.credits_override::float8 as "creditsOverride",
                  s.code, s.name, s.subject_type as "subjectType", s.credits::float8 as credits,
                  coalesce(c.credits_override, s.credits)::float8 as "effectiveCredits"
             from acad.curriculum_subjects c
             join acad.programme_periods p on p.id = c.programme_period_id
             join acad.subjects s on s.id = c.subject_id
            where p.programme_version_id = $1
            order by p.seq_no, c.is_elective, s.code`,
          [id],
        )
      ).rows;
      const out = periods.map((p) => {
        const list = subjects.filter((s) => s.periodId === p.id);
        const coreCredits = list.filter((s) => !s.isElective).reduce((t, s) => t + Number(s.effectiveCredits), 0);
        return { ...p, subjects: list, coreCredits };
      });
      return { programmeVersion: row, programme: prog, periods: out };
    });
  }

  // ---------------------------------------------------------------- periods

  addPeriod(access: AccessContext, programmeVersionId: string, input: S.PeriodCreate) {
    return this.db.tx(access, async (tx) => {
      const { row, prog } = await this.programmeVersionWithParent(tx, programmeVersionId);
      access.assert('acad.programme.manage', targetOf(prog));
      if (input.seqNo > (row.periodCount as number)) {
        throw unprocessable(`This version has ${row.periodCount} periods; seqNo must be 1 to ${row.periodCount}`);
      }
      const p = await insertRow<Row>(
        tx,
        writable(PERIODS),
        { ...input, groupId: row.groupId, institutionId: row.institutionId, programmeVersionId },
        access.user.id,
      );
      return getRow<Row>(tx, PERIODS, p.id as string, 'Period');
    });
  }

  updatePeriod(access: AccessContext, id: string, version: number, input: S.PeriodUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const p = await getRow<Row>(tx, PERIODS, id, 'Period', true);
        const { prog } = await this.programmeVersionWithParent(tx, p.programmeVersionId as string);
        access.assert('acad.programme.manage', targetOf(prog));
        await updateRow<Row>(tx, writable(PERIODS), id, version, input, 'Period');
        return getRow<Row>(tx, PERIODS, id, 'Period');
      },
      { reason },
    );
  }

  deletePeriod(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const p = await getRow<Row>(tx, PERIODS, id, 'Period', true);
        const { prog } = await this.programmeVersionWithParent(tx, p.programmeVersionId as string);
        access.assert('acad.programme.manage', targetOf(prog));
        if (p.version !== version) throw preconditionFailed();
        const used = await tx.query('select 1 from acad.curriculum_subjects where programme_period_id = $1 limit 1', [id]);
        if (used.rowCount) throw conflict('Remove the subjects from this period first');
        await tx.query('delete from acad.programme_periods where id = $1', [id]);
      },
      { reason },
    );
  }

  // ------------------------------------------------------------- curriculum

  addCurriculumSubject(access: AccessContext, periodId: string, input: S.CurriculumCreate) {
    return this.db.tx(access, async (tx) => {
      const p = await getRow<Row>(tx, PERIODS, periodId, 'Period');
      const { prog } = await this.programmeVersionWithParent(tx, p.programmeVersionId as string);
      access.assert('acad.programme.manage', targetOf(prog));
      const subject = await this.visible(tx, SUBJECTS, input.subjectId, 'Subject');
      if (subject.institutionId !== p.institutionId) throw unprocessable('The subject belongs to another institution');
      if (subject.status !== 'active') throw unprocessable('The subject is inactive');
      const c = await insertRow<Row>(
        tx,
        writable(CURRICULUM),
        { ...input, groupId: p.groupId, institutionId: p.institutionId, programmePeriodId: periodId },
        access.user.id,
      );
      return getRow<Row>(tx, CURRICULUM, c.id as string, 'Curriculum entry');
    });
  }

  removeCurriculumSubject(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const c = await getRow<Row>(tx, CURRICULUM, id, 'Curriculum entry', true);
        const p = await getRow<Row>(tx, PERIODS, c.programmePeriodId as string, 'Period');
        const { prog } = await this.programmeVersionWithParent(tx, p.programmeVersionId as string);
        access.assert('acad.programme.manage', targetOf(prog));
        if (c.version !== version) throw preconditionFailed();
        await tx.query('delete from acad.curriculum_subjects where id = $1', [id]);
      },
      { reason },
    );
  }

  // --------------------------------------------------------------- subjects

  listSubjects(access: AccessContext, q: { institutionId?: string; departmentId?: string; subjectType?: string; status?: string; q?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `department_id = ${p}`, q.departmentId);
      f.add((p) => `subject_type = ${p}::acad.subject_type`, q.subjectType);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      f.add((p) => `(name ilike '%' || ${p} || '%' or code ilike ${p} || '%')`, q.q);
      return listRows<Row>(tx, SUBJECTS, f, q);
    });
  }

  getSubject(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const row = await getRow<Row>(tx, SUBJECTS, id, 'Subject');
      access.assert('acad.subject.view', targetOf(row));
      return row;
    });
  }

  createSubject(access: AccessContext, input: S.SubjectCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institutionTarget(tx, input.institutionId);
      access.assert('acad.subject.manage', { ...inst, departmentId: input.departmentId ?? null });
      const s = await insertRow<Row>(tx, writable(SUBJECTS), { ...input, groupId: inst.groupId }, access.user.id);
      return getRow<Row>(tx, SUBJECTS, s.id as string, 'Subject');
    });
  }

  updateSubject(access: AccessContext, id: string, version: number, input: S.SubjectUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const row = await getRow<Row>(tx, SUBJECTS, id, 'Subject', true);
        access.assert('acad.subject.manage', targetOf(row));
        if (input.departmentId) access.assert('acad.subject.manage', { ...targetOf(row), departmentId: input.departmentId });
        await updateRow<Row>(tx, writable(SUBJECTS), id, version, input, 'Subject');
        return getRow<Row>(tx, SUBJECTS, id, 'Subject');
      },
      { reason },
    );
  }

  // ---------------------------------------------------------------- helpers

  private async visible(tx: Tx, def: TableDef, id: string, what: string): Promise<Row> {
    try {
      return await getRow<Row>(tx, def, id, what);
    } catch {
      throw unprocessable(`${what} does not exist or is not in your scope`);
    }
  }

  private async institutionTarget(tx: Tx, institutionId: string): Promise<Target & { groupId: string }> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw unprocessable('Institution does not exist or is not in your scope');
    return { groupId: rows[0].group_id, institutionId };
  }

  private async programmeVersionWithParent(tx: Tx, id: string, lock = false) {
    const row = await getRow<Row>(tx, PROGRAMME_VERSIONS, id, 'Programme version', lock);
    const prog = await getRow<Row>(tx, PROGRAMMES, row.programmeId as string, 'Programme');
    return { row, prog };
  }

  /** The regulation version must be in the programme's group, not retired, and allow the structure type. */
  private async checkRegulationFor(tx: Tx, prog: Row, regulationVersionId: string, structureType: string) {
    const rv = await this.visible(tx, REGULATION_VERSIONS, regulationVersionId, 'Regulation version');
    if (rv.groupId !== prog.groupId) throw unprocessable('The regulation version belongs to another group');
    if (rv.status === 'retired') throw unprocessable('The regulation version is retired; choose a current one');
    const allowed = (rv.rules as RulesV1).structure?.allowed ?? [];
    if (!allowed.includes(structureType as RulesV1['structure']['allowed'][number])) {
      throw new Problem(422, 'validation', 'Validation failed', 'The regulation does not allow this structure', [
        { path: 'structureType', message: `allowed by the regulation: ${allowed.join(', ')}` },
      ]);
    }
  }
}

export function targetOf(row: Row, extra: Target = {}): Target {
  return {
    groupId: row.groupId as string,
    institutionId: (row.institutionId as string) ?? null,
    departmentId: (row.departmentId as string) ?? null,
    ...extra,
  };
}

export function preconditionFailed() {
  return new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
}

function checkRules(input: unknown): RulesV1 {
  const r = rulesV1.safeParse(input);
  if (!r.success) {
    throw new Problem(
      422,
      'validation',
      'Validation failed',
      'The regulation rules are invalid',
      r.error.issues.map((i) => ({ path: ['rules', ...i.path].join('.'), message: i.message })),
    );
  }
  return r.data;
}

/** Rounds half-up for display in the preview. Stored results will use exact decimals (results module). */
function round(x: number, d = 2): number {
  const f = 10 ** d;
  return Math.round((x + Number.EPSILON) * f) / f;
}

function previewSample(rules: RulesV1, s: S.RulePreview['samples'][number]) {
  const heads = Object.entries(s.heads).map(([head, v]) => {
    if (v.obtained > v.max) throw unprocessable(`${s.label}: ${head} marks exceed the maximum`);
    const percent = round((v.obtained / v.max) * 100);
    const minimum = rules.passing.perHead[head];
    return { head, percent, minimum: minimum ?? null, passed: minimum === undefined ? true : percent >= minimum };
  });
  const unknown = heads.filter((h) => h.minimum === null).map((h) => h.head);
  const obtained = Object.values(s.heads).reduce((t, v) => t + v.obtained, 0);
  const max = Object.values(s.heads).reduce((t, v) => t + v.max, 0);
  const aggregatePercent = round((obtained / max) * 100);
  const passedHeads = heads.every((h) => h.passed);
  const passedAggregate = aggregatePercent >= rules.passing.aggregate;
  const passed = passedHeads && passedAggregate;
  const failBand = rules.gradeScale.bands[rules.gradeScale.bands.length - 1];
  const { grade, points } = passed ? gradeFor(rules, aggregatePercent) : { grade: failBand.grade, points: failBand.points };
  let attendance: { percent: number; status: 'eligible' | 'needs_condonation' | 'not_eligible' } | null = null;
  if (s.attendancePercent !== undefined) {
    const a = rules.attendance;
    attendance = {
      percent: s.attendancePercent,
      status:
        s.attendancePercent >= a.minimumPercent
          ? 'eligible'
          : s.attendancePercent >= a.minimumPercent - a.condonationPercent
            ? 'needs_condonation'
            : 'not_eligible',
    };
  }
  return {
    label: s.label,
    heads,
    aggregatePercent,
    passed,
    grade,
    points,
    attendance,
    warnings: unknown.length ? [`No passing minimum is set for: ${unknown.join(', ')}`] : [],
  };
}

