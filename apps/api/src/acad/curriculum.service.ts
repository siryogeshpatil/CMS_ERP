import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, unprocessable } from '../common/problem';
import { CURRICULUM, PERIODS, PROGRAMME_VERSIONS, PROGRAMMES, SUBJECTS, preconditionFailed, targetOf, writable } from './acad.service';
import type * as S from './curriculum.schemas';

export const UNITS: TableDef = {
  table: 'acad.syllabus_units',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', subjectId: 'subject_id', seqNo: 'seq_no', title: 'title',
    plannedHours: 'planned_hours::float8',
  },
};
export const TOPICS: TableDef = {
  table: 'acad.topics',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', unitId: 'unit_id', seqNo: 'seq_no', title: 'title',
    plannedHours: 'planned_hours::float8',
  },
};
export const PROGRAMME_OUTCOMES: TableDef = {
  table: 'acad.programme_outcomes',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id', kind: 'kind',
    code: 'code', statement: 'statement',
  },
};
export const COURSE_OUTCOMES: TableDef = {
  table: 'acad.course_outcomes',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', programmeVersionId: 'programme_version_id',
    subjectId: 'subject_id', code: 'code', statement: 'statement', bloomLevel: 'bloom_level',
  },
};
export const YEARS: TableDef = {
  table: 'acad.academic_years',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', label: 'label', startDate: 'start_date', endDate: 'end_date',
    status: 'status',
  },
};
export const TERMS: TableDef = {
  table: 'acad.academic_terms',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', academicYearId: 'academic_year_id',
    programmeVersionId: 'programme_version_id', periodSeq: 'period_seq', label: 'label', startDate: 'start_date',
    endDate: 'end_date', status: 'status',
  },
};
export const EVENTS: TableDef = {
  table: 'acad.calendar_events',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', academicYearId: 'academic_year_id',
    programmeVersionId: 'programme_version_id', eventType: 'event_type', title: 'title', startDate: 'start_date',
    endDate: 'end_date', notes: 'notes', status: 'status',
  },
};

type Row = { id: string; version: number; [k: string]: unknown };

/** One checked row of the curriculum import (SB-v1): a subject in a period, with its syllabus units and course outcomes. */
export interface ImportedCurriculum {
  periodNo: number;
  subjectCode: string;
  /** Set on the first row of a subject that does not exist yet. */
  newSubject?: { name: string; subjectType: string; credits: number; ltpHours: Record<string, number>; departmentId: string | null };
  isElective: boolean;
  electiveGroup: string | null;
  creditsOverride: number | null;
  units: { title: string; plannedHours: number | null }[];
  outcomes: { code: string; statement: string; bloomLevel: string | null }[];
}

const PERIOD_WORD: Record<string, string> = {
  annual: 'Year', semester: 'Semester', trimester: 'Trimester', term: 'Term', module: 'Module', credit: 'Period', custom: 'Period',
};
type ListQuery = { limit: number; cursor?: string };

@Injectable()
export class CurriculumService {
  constructor(private readonly db: DbService) {}

  // -------------------------------------------------------------- syllabus

  syllabus(access: AccessContext, subjectId: string) {
    return this.db.tx(access, async (tx) => {
      const subject = await getRow<Row>(tx, SUBJECTS, subjectId, 'Subject');
      access.assert('acad.subject.view', targetOf(subject));
      const units = (
        await tx.query(
          `select id, version, seq_no as "seqNo", title, planned_hours::float8 as "plannedHours"
             from acad.syllabus_units where subject_id = $1 order by seq_no`,
          [subjectId],
        )
      ).rows;
      const topics = (
        await tx.query(
          `select t.id, t.version, t.unit_id as "unitId", t.seq_no as "seqNo", t.title, t.planned_hours::float8 as "plannedHours"
             from acad.topics t join acad.syllabus_units u on u.id = t.unit_id
            where u.subject_id = $1 order by u.seq_no, t.seq_no`,
          [subjectId],
        )
      ).rows;
      return {
        subject,
        units: units.map((u) => ({ ...u, topics: topics.filter((t) => t.unitId === u.id) })),
      };
    });
  }

  addUnit(access: AccessContext, subjectId: string, input: S.UnitCreate) {
    return this.db.tx(access, async (tx) => {
      const subject = await getRow<Row>(tx, SUBJECTS, subjectId, 'Subject');
      access.assert('acad.subject.manage', targetOf(subject));
      const u = await insertRow<Row>(
        tx, writable(UNITS),
        { ...input, groupId: subject.groupId, institutionId: subject.institutionId, subjectId },
        access.user.id,
      );
      return getRow<Row>(tx, UNITS, u.id, 'Unit');
    });
  }

  updateUnit(access: AccessContext, id: string, version: number, input: S.UnitUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const u = await getRow<Row>(tx, UNITS, id, 'Unit', true);
        await this.assertSubject(tx, access, u.subjectId as string, 'acad.subject.manage');
        await updateRow(tx, writable(UNITS), id, version, input, 'Unit');
        return getRow<Row>(tx, UNITS, id, 'Unit');
      },
      { reason },
    );
  }

  deleteUnit(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const u = await getRow<Row>(tx, UNITS, id, 'Unit', true);
        await this.assertSubject(tx, access, u.subjectId as string, 'acad.subject.manage');
        if (u.version !== version) throw preconditionFailed();
        await tx.query('delete from acad.syllabus_units where id = $1', [id]);
      },
      { reason },
    );
  }

  addTopic(access: AccessContext, unitId: string, input: S.TopicCreate) {
    return this.db.tx(access, async (tx) => {
      const u = await getRow<Row>(tx, UNITS, unitId, 'Unit');
      await this.assertSubject(tx, access, u.subjectId as string, 'acad.subject.manage');
      const t = await insertRow<Row>(
        tx, writable(TOPICS), { ...input, groupId: u.groupId, institutionId: u.institutionId, unitId }, access.user.id,
      );
      return getRow<Row>(tx, TOPICS, t.id, 'Topic');
    });
  }

  updateTopic(access: AccessContext, id: string, version: number, input: S.TopicUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const t = await getRow<Row>(tx, TOPICS, id, 'Topic', true);
        const u = await getRow<Row>(tx, UNITS, t.unitId as string, 'Unit');
        await this.assertSubject(tx, access, u.subjectId as string, 'acad.subject.manage');
        await updateRow(tx, writable(TOPICS), id, version, input, 'Topic');
        return getRow<Row>(tx, TOPICS, id, 'Topic');
      },
      { reason },
    );
  }

  deleteTopic(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const t = await getRow<Row>(tx, TOPICS, id, 'Topic', true);
        const u = await getRow<Row>(tx, UNITS, t.unitId as string, 'Unit');
        await this.assertSubject(tx, access, u.subjectId as string, 'acad.subject.manage');
        if (t.version !== version) throw preconditionFailed();
        await tx.query('delete from acad.topics where id = $1', [id]);
      },
      { reason },
    );
  }

  // -------------------------------------------------------------- outcomes

  outcomes(access: AccessContext, programmeVersionId: string) {
    return this.db.tx(access, async (tx) => {
      const { pv, prog } = await this.version(tx, programmeVersionId);
      access.assert('acad.programme.view', targetOf(prog));
      const pos = (
        await tx.query(
          `select id, version, kind, code, statement from acad.programme_outcomes
            where programme_version_id = $1 order by kind, code`,
          [programmeVersionId],
        )
      ).rows;
      const cos = (
        await tx.query(
          `select co.id, co.version, co.subject_id as "subjectId", s.code as "subjectCode", s.name as "subjectName",
                  co.code, co.statement, co.bloom_level as "bloomLevel"
             from acad.course_outcomes co join acad.subjects s on s.id = co.subject_id
            where co.programme_version_id = $1 order by s.code, co.code`,
          [programmeVersionId],
        )
      ).rows;
      const maps = (
        await tx.query(
          `select co_id as "coId", po_id as "poId", strength from acad.co_po_mappings where programme_version_id = $1`,
          [programmeVersionId],
        )
      ).rows;
      return { programmeVersion: { id: pv.id, status: pv.status, versionLabel: pv.versionLabel }, programmeOutcomes: pos, courseOutcomes: cos, mappings: maps };
    });
  }

  addProgrammeOutcome(access: AccessContext, programmeVersionId: string, input: S.ProgrammeOutcomeCreate) {
    return this.db.tx(access, async (tx) => {
      const { pv, prog } = await this.version(tx, programmeVersionId);
      access.assert('acad.outcome.manage', targetOf(prog));
      return insertRow<Row>(
        tx, PROGRAMME_OUTCOMES,
        { ...input, groupId: pv.groupId, institutionId: pv.institutionId, programmeVersionId },
        access.user.id,
      );
    });
  }

  updateProgrammeOutcome(access: AccessContext, id: string, version: number, input: S.ProgrammeOutcomeUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const po = await getRow<Row>(tx, PROGRAMME_OUTCOMES, id, 'Programme outcome', true);
        await this.assertVersion(tx, access, po.programmeVersionId as string, 'acad.outcome.manage');
        return updateRow<Row>(tx, PROGRAMME_OUTCOMES, id, version, input, 'Programme outcome');
      },
      { reason },
    );
  }

  deleteProgrammeOutcome(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const po = await getRow<Row>(tx, PROGRAMME_OUTCOMES, id, 'Programme outcome', true);
        await this.assertVersion(tx, access, po.programmeVersionId as string, 'acad.outcome.manage');
        if (po.version !== version) throw preconditionFailed();
        await tx.query('delete from acad.programme_outcomes where id = $1', [id]);
      },
      { reason },
    );
  }

  addCourseOutcome(access: AccessContext, programmeVersionId: string, input: S.CourseOutcomeCreate) {
    return this.db.tx(access, async (tx) => {
      const { pv, prog } = await this.version(tx, programmeVersionId);
      access.assert('acad.outcome.manage', targetOf(prog));
      const subject = await getRow<Row>(tx, SUBJECTS, input.subjectId, 'Subject').catch(() => {
        throw unprocessable('Subject does not exist or is not in your scope');
      });
      if (subject.institutionId !== pv.institutionId) throw unprocessable('The subject belongs to another institution');
      return insertRow<Row>(
        tx, COURSE_OUTCOMES,
        { ...input, groupId: pv.groupId, institutionId: pv.institutionId, programmeVersionId },
        access.user.id,
      );
    });
  }

  updateCourseOutcome(access: AccessContext, id: string, version: number, input: S.CourseOutcomeUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const co = await getRow<Row>(tx, COURSE_OUTCOMES, id, 'Course outcome', true);
        await this.assertVersion(tx, access, co.programmeVersionId as string, 'acad.outcome.manage');
        return updateRow<Row>(tx, COURSE_OUTCOMES, id, version, input, 'Course outcome');
      },
      { reason },
    );
  }

  deleteCourseOutcome(access: AccessContext, id: string, version: number, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const co = await getRow<Row>(tx, COURSE_OUTCOMES, id, 'Course outcome', true);
        await this.assertVersion(tx, access, co.programmeVersionId as string, 'acad.outcome.manage');
        if (co.version !== version) throw preconditionFailed();
        await tx.query('delete from acad.course_outcomes where id = $1', [id]);
      },
      { reason },
    );
  }

  /** Replaces the mapping of one course outcome. Rows are only touched where the strength changes. */
  replaceMappings(access: AccessContext, coId: string, input: S.MappingsReplace) {
    return this.db.tx(access, async (tx) => {
      const co = await getRow<Row>(tx, COURSE_OUTCOMES, coId, 'Course outcome', true);
      await this.assertVersion(tx, access, co.programmeVersionId as string, 'acad.outcome.manage');
      const wanted = new Map(input.mappings.filter((m) => m.strength > 0).map((m) => [m.poId, m.strength]));
      if (wanted.size) {
        const { rows } = await tx.query(
          'select id from acad.programme_outcomes where programme_version_id = $1 and id = any ($2::uuid[])',
          [co.programmeVersionId, [...wanted.keys()]],
        );
        if (rows.length !== wanted.size) throw unprocessable('Every mapped outcome must be a PO or PSO of the same programme version');
      }
      const current = new Map<string, { id: string; strength: number }>(
        (await tx.query('select id, po_id, strength from acad.co_po_mappings where co_id = $1', [coId])).rows.map((r) => [
          r.po_id,
          { id: r.id, strength: r.strength },
        ]),
      );
      for (const [poId, cur] of current) {
        if (!wanted.has(poId)) await tx.query('delete from acad.co_po_mappings where id = $1', [cur.id]);
        else if (wanted.get(poId) !== cur.strength) {
          await tx.query('update acad.co_po_mappings set strength = $2 where id = $1', [cur.id, wanted.get(poId)]);
        }
      }
      for (const [poId, strength] of wanted) {
        if (current.has(poId)) continue;
        await tx.query(
          `insert into acad.co_po_mappings (group_id, institution_id, programme_version_id, co_id, po_id, strength, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $7)`,
          [co.groupId, co.institutionId, co.programmeVersionId, coId, poId, strength, access.user.id],
        );
      }
      const { rows } = await tx.query('select po_id as "poId", strength from acad.co_po_mappings where co_id = $1', [coId]);
      return { coId, mappings: rows };
    });
  }

  // ------------------------------------------------------------- calendar

  listYears(access: AccessContext, q: { institutionId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, YEARS, f, q);
    });
  }

  getYear(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const y = await getRow<Row>(tx, YEARS, id, 'Academic year');
      access.assert('acad.calendar.view', targetOf(y));
      return y;
    });
  }

  createYear(access: AccessContext, input: S.YearCreate) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query('select group_id from org.institutions where id = $1', [input.institutionId]);
      if (!rows[0]) throw unprocessable('Institution does not exist or is not in your scope');
      access.assert('acad.calendar.manage', { groupId: rows[0].group_id, institutionId: input.institutionId });
      return insertRow<Row>(tx, YEARS, { ...input, groupId: rows[0].group_id }, access.user.id);
    });
  }

  updateYear(access: AccessContext, id: string, version: number, input: S.YearUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const y = await getRow<Row>(tx, YEARS, id, 'Academic year', true);
        access.assert('acad.calendar.manage', targetOf(y));
        const start = input.startDate ?? (y.startDate as string);
        const end = input.endDate ?? (y.endDate as string);
        if (end <= start) throw unprocessable('The end date must be after the start date');
        return updateRow<Row>(tx, YEARS, id, version, input, 'Academic year');
      },
      { reason },
    );
  }

  listTerms(access: AccessContext, q: { academicYearId?: string; programmeVersionId?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `academic_year_id = ${p}`, q.academicYearId);
      f.add((p) => `programme_version_id = ${p}`, q.programmeVersionId);
      return listRows<Row>(tx, TERMS, f, q);
    });
  }

  createTerm(access: AccessContext, input: S.TermCreate) {
    return this.db.tx(access, async (tx) => {
      const y = await this.year(tx, input.academicYearId);
      access.assert('acad.calendar.manage', targetOf(y));
      if (input.programmeVersionId) {
        const pv = await getRow<Row>(tx, PROGRAMME_VERSIONS, input.programmeVersionId, 'Programme version').catch(() => {
          throw unprocessable('Programme version does not exist or is not in your scope');
        });
        if (pv.institutionId !== y.institutionId) throw unprocessable('The programme version belongs to another institution');
        if (pv.status === 'retired') throw unprocessable('The programme version is retired');
      }
      return insertRow<Row>(tx, TERMS, { ...input, groupId: y.groupId, institutionId: y.institutionId }, access.user.id);
    });
  }

  updateTerm(access: AccessContext, id: string, version: number, input: S.TermUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const t = await getRow<Row>(tx, TERMS, id, 'Term', true);
        access.assert('acad.calendar.manage', targetOf(t));
        const start = input.startDate ?? (t.startDate as string);
        const end = input.endDate ?? (t.endDate as string);
        if (end <= start) throw unprocessable('The end date must be after the start date');
        return updateRow<Row>(tx, TERMS, id, version, input, 'Term');
      },
      { reason },
    );
  }

  listEvents(access: AccessContext, q: { academicYearId?: string; institutionId?: string; eventType?: string; from?: string; to?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `academic_year_id = ${p}`, q.academicYearId);
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `event_type = ${p}::acad.event_type`, q.eventType);
      f.add((p) => `end_date >= ${p}::date`, q.from);
      f.add((p) => `start_date <= ${p}::date`, q.to);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, EVENTS, f, q);
    });
  }

  createEvent(access: AccessContext, input: S.EventCreate) {
    return this.db.tx(access, async (tx) => {
      const y = await this.year(tx, input.academicYearId);
      access.assert('acad.calendar.manage', targetOf(y));
      if (input.programmeVersionId) {
        const pv = await getRow<Row>(tx, PROGRAMME_VERSIONS, input.programmeVersionId, 'Programme version').catch(() => {
          throw unprocessable('Programme version does not exist or is not in your scope');
        });
        if (pv.institutionId !== y.institutionId) throw unprocessable('The programme version belongs to another institution');
      }
      return insertRow<Row>(tx, EVENTS, { ...input, groupId: y.groupId, institutionId: y.institutionId }, access.user.id);
    });
  }

  updateEvent(access: AccessContext, id: string, version: number, input: S.EventUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const e = await getRow<Row>(tx, EVENTS, id, 'Calendar event', true);
        access.assert('acad.calendar.manage', targetOf(e));
        const start = input.startDate ?? (e.startDate as string);
        const end = input.endDate ?? (e.endDate as string);
        if (end < start) throw unprocessable('The end date must be on or after the start date');
        return updateRow<Row>(tx, EVENTS, id, version, input, 'Calendar event');
      },
      { reason },
    );
  }

  // ---------------------------------------------------------- import (SB-v1)

  /** What the curriculum template needs about a draft programme version, checked for the caller. */
  async importContext(tx: Tx, access: AccessContext, programmeVersionId: string) {
    const { pv, prog } = await this.version(tx, programmeVersionId);
    const target = targetOf(prog);
    access.assert('acad.programme.manage', target);
    const subjects = (
      await tx.query(
        `select s.id, s.code::text as code, s.name, s.subject_type::text as "subjectType", s.credits::float8 as credits, s.status::text as status,
                s.department_id as "departmentId", exists (select 1 from acad.syllabus_units u where u.subject_id = s.id) as "hasUnits"
           from acad.subjects s where s.institution_id = $1`,
        [prog.institutionId],
      )
    ).rows as { id: string; code: string; name: string; subjectType: string; credits: number; status: string; departmentId: string | null; hasUnits: boolean }[];
    const periods = (await tx.query('select id, seq_no as "seqNo", label from acad.programme_periods where programme_version_id = $1 order by seq_no', [programmeVersionId]))
      .rows as { id: string; seqNo: number; label: string }[];
    const placed = (
      await tx.query(
        `select p.seq_no as "seqNo", c.subject_id as "subjectId" from acad.curriculum_subjects c join acad.programme_periods p on p.id = c.programme_period_id
          where p.programme_version_id = $1`,
        [programmeVersionId],
      )
    ).rows.map((r) => `${r.seqNo}|${r.subjectId}`);
    const outcomes = (await tx.query('select subject_id || $2 || upper(code) as k from acad.course_outcomes where programme_version_id = $1', [programmeVersionId, '|'])).rows.map(
      (r) => r.k as string,
    );
    const departments = (await tx.query(`select id, code::text as code, name from org.departments where institution_id = $1 and status = 'active' order by code`, [prog.institutionId]))
      .rows as { id: string; code: string; name: string }[];
    return {
      target: target as { groupId: string; institutionId: string; departmentId?: string | null },
      programme: { code: String(prog.code), name: String(prog.name) },
      version: { label: String(pv.versionLabel), status: String(pv.status), periodCount: Number(pv.periodCount), periodWord: PERIOD_WORD[String(pv.structureType)] ?? 'Period' },
      subjects,
      periods,
      placed: new Set(placed),
      outcomes: new Set(outcomes),
      departments,
    };
  }

  /** Writes checked rows in one transaction: missing periods, new subjects, curriculum entries, syllabus units and course outcomes. */
  importCurriculum(access: AccessContext, programmeVersionId: string, rows: ImportedCurriculum[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, programmeVersionId);
      if (ctx.version.status !== 'draft') throw conflict(`The programme version is ${ctx.version.status}; only a draft can change`);
      const { groupId, institutionId } = ctx.target;
      const periods = new Map(ctx.periods.map((p) => [p.seqNo, p.id]));
      const subjects = new Map(ctx.subjects.map((x) => [x.code.toUpperCase(), x.id]));
      const ids: string[] = [];
      for (const r of rows) {
        let periodId = periods.get(r.periodNo);
        if (!periodId) {
          const p = await insertRow<Row>(tx, writable(PERIODS), { groupId, institutionId, programmeVersionId, seqNo: r.periodNo, label: `${ctx.version.periodWord} ${r.periodNo}` }, access.user.id);
          periodId = p.id;
          periods.set(r.periodNo, periodId);
        }
        let subjectId = subjects.get(r.subjectCode.toUpperCase());
        if (!subjectId) {
          if (!r.newSubject) throw unprocessable(`Subject ${r.subjectCode} does not exist`);
          access.assert('acad.subject.manage', { groupId, institutionId, departmentId: r.newSubject.departmentId });
          const sub = await insertRow<Row>(tx, writable(SUBJECTS), { groupId, institutionId, code: r.subjectCode, ...r.newSubject }, access.user.id);
          subjectId = sub.id;
          subjects.set(r.subjectCode.toUpperCase(), subjectId);
        }
        const c = await insertRow<Row>(
          tx,
          writable(CURRICULUM),
          { groupId, institutionId, programmePeriodId: periodId, subjectId, isElective: r.isElective, electiveGroup: r.electiveGroup, creditsOverride: r.creditsOverride },
          access.user.id,
        );
        let seq = 0;
        for (const u of r.units) {
          seq += 1;
          await insertRow<Row>(tx, writable(UNITS), { groupId, institutionId, subjectId, seqNo: seq, title: u.title, plannedHours: u.plannedHours }, access.user.id);
        }
        for (const o of r.outcomes) {
          await insertRow<Row>(tx, writable(COURSE_OUTCOMES), { groupId, institutionId, programmeVersionId, subjectId, ...o }, access.user.id);
        }
        ids.push(c.id);
      }
      await after(tx, ids);
      return ids;
    });
  }

  // --------------------------------------------------------------- helpers

  private async assertSubject(tx: Tx, access: AccessContext, subjectId: string, permission: string) {
    const s = await getRow<Row>(tx, SUBJECTS, subjectId, 'Subject');
    access.assert(permission, targetOf(s));
  }

  private async version(tx: Tx, id: string) {
    const pv = await getRow<Row>(tx, PROGRAMME_VERSIONS, id, 'Programme version');
    const prog = await getRow<Row>(tx, PROGRAMMES, pv.programmeId as string, 'Programme');
    return { pv, prog };
  }

  private async assertVersion(tx: Tx, access: AccessContext, id: string, permission: string) {
    const { prog } = await this.version(tx, id);
    access.assert(permission, targetOf(prog));
  }

  private async year(tx: Tx, id: string) {
    return getRow<Row>(tx, YEARS, id, 'Academic year').catch(() => {
      throw unprocessable('Academic year does not exist or is not in your scope');
    });
  }
}
