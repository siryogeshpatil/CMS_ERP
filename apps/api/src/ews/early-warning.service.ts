import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, forbidden, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const SWEEP_EVERY_MS = 60 * 60 * 1000;
const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

const num = z.number().finite();
export const ruleParams = {
  attendance_below: z.strictObject({ percent: num.min(1).max(100), days: num.int().min(1).max(366), minLectures: num.int().min(1).max(1000) }),
  marks_below: z.strictObject({ percent: num.min(1).max(100), days: num.int().min(1).max(366), minAssessments: num.int().min(1).max(100) }),
  fees_overdue: z.strictObject({ graceDays: num.int().min(0).max(366), minAmount: num.min(0).max(100000000) }),
  backlogs: z.strictObject({ count: num.int().min(1).max(100) }),
} as const;
const simple = ruleParams;
/** A combined rule flags a student only when every one of its two to four conditions holds. */
const condition = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('attendance_below'), params: simple.attendance_below }),
  z.strictObject({ kind: z.literal('marks_below'), params: simple.marks_below }),
  z.strictObject({ kind: z.literal('fees_overdue'), params: simple.fees_overdue }),
  z.strictObject({ kind: z.literal('backlogs'), params: simple.backlogs }),
]);
const allParams = { ...simple, combined: z.strictObject({ conditions: z.array(condition).min(2).max(4) }) } as const;
export const ruleCreate = z.strictObject({
  institutionId: uuid,
  name: z.string().trim().min(3).max(120),
  kind: z.enum(['attendance_below', 'marks_below', 'fees_overdue', 'backlogs', 'combined']),
  params: z.record(z.string(), z.unknown()),
  severity: z.enum(['low', 'medium', 'high']),
  active: z.boolean().default(true),
  /** Shown to the student with the flag, in the college's words; null keeps the rule's flags to staff. */
  studentMessage: z.string().trim().min(10).max(1000).nullable().default(null),
});
export const ruleUpdate = z.strictObject({
  name: z.string().trim().min(3).max(120).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  severity: z.enum(['low', 'medium', 'high']).optional(),
  active: z.boolean().optional(),
  /** Shown to the student with the flag, in the college's words; null keeps the rule's flags to staff. */
  studentMessage: z.string().trim().min(10).max(1000).nullable().optional(),
});
export const institutionQuery = z.object({ institutionId: uuid });
export const flagQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['live', 'open', 'in_progress', 'closed', 'cleared', 'all']).default('live'),
  mine: z.enum(['true', 'false']).optional(),
});
export const trendQuery = z
  .object({
    institutionId: uuid.optional(),
    weeks: z.coerce.number().int().min(4).max(52).default(12),
    mine: z.enum(['true', 'false']).optional(),
  })
  .refine((q) => q.institutionId || q.mine === 'true', { message: 'Choose an institution, or ask for your own mentees', path: ['institutionId'] });
export const interventionCreate = z.strictObject({
  kind: z.enum(['meeting', 'phone_call', 'parent_contact', 'counselling', 'remedial_class', 'other']),
  happenedOn: z.iso.date(),
  notes: z.string().trim().min(3).max(4000),
  followUpOn: z.iso.date().nullable().optional(),
});
export const flagClose = z.strictObject({ outcome: z.string().trim().min(3).max(2000) });
export const mentorQuery = z.object({ batchId: uuid });
export const mentorPut = z.strictObject({ enrolmentIds: z.array(uuid).min(1).max(500), mentorUserId: uuid });

type Row = Record<string, unknown>;
const VIEW = ['ews.flag.view', 'ews.flag.manage', 'ews.rule.manage'];

const RULE = `select r.id, r.institution_id as "institutionId", r.name, r.kind, r.params, r.severity, r.active, r.student_message as "studentMessage", r.last_run_at as "lastRunAt", r.version,
                     (select count(*)::int from ews.flags f where f.rule_id = r.id and f.status in ('open', 'in_progress')) as "liveFlags"
                from ews.rules r`;
const FLAG = `select f.id, f.group_id as "groupId", f.institution_id as "institutionId", p.department_id as "departmentId",
                     f.enrolment_id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) as "studentName",
                     b.code as "batchCode", r.id as "ruleId", r.name as "ruleName", r.kind, f.severity, f.first_value::float8 as "firstValue",
                     f.last_value::float8 as "lastValue", f.detail, f.status, f.raised_at as "raisedAt", f.checked_at as "checkedAt",
                     f.closed_at as "closedAt", cu.display_name as "closedBy", f.outcome, f.version,
                     m.mentor_user_id as "mentorUserId", mu.display_name as "mentorName",
                     (select count(*)::int from ews.interventions i where i.flag_id = f.id) as interventions
                from ews.flags f join ews.rules r on r.id = f.rule_id
                join stu.enrolments e on e.id = f.enrolment_id join stu.students s on s.id = e.student_id
                join acad.batches b on b.id = e.batch_id join acad.programme_versions v on v.id = e.programme_version_id
                join acad.programmes p on p.id = v.programme_id
                left join ews.mentors m on m.enrolment_id = f.enrolment_id left join iam.users mu on mu.id = m.mentor_user_id
                left join iam.users cu on cu.id = f.closed_by`;

/** DSH-02: early-warning rules, flags raised by them, mentors, and the interventions staff record. */
@Injectable()
export class EarlyWarningService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EarlyWarning');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`Early-warning check failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** The daily check of every institution's rules. */
  async sweep(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select ews.sweep() as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ rules

  listRules(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, institutionId, [...VIEW, 'ews.flag.own']);
      const { rows } = await tx.query(`${RULE} where r.institution_id = $1 order by r.active desc, r.name`, [institutionId]);
      return { data: rows, canManage: access.has('ews.rule.manage', t) };
    });
  }

  createRule(access: AccessContext, input: z.infer<typeof ruleCreate>) {
    return this.run(access, 'Rule', async (tx) => {
      const t = await this.institution(tx, access, input.institutionId, ['ews.rule.manage']);
      access.assert('ews.rule.manage', t);
      const params = this.params(input.kind, input.params);
      const { rows } = await tx.query(
        `insert into ews.rules (group_id, institution_id, name, kind, params, severity, active, student_message, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $9, $8, $8) returning id`,
        [t.groupId, input.institutionId, input.name, input.kind, JSON.stringify(params), input.severity, input.active, access.user.id, input.studentMessage],
      );
      return (await tx.query(`${RULE} where r.id = $1`, [rows[0].id])).rows[0];
    });
  }

  updateRule(access: AccessContext, id: string, version: number, input: z.infer<typeof ruleUpdate>) {
    return this.run(access, 'Rule', async (tx) => {
      const r = (await tx.query(`select r.group_id as "groupId", r.institution_id as "institutionId", r.kind from ews.rules r where r.id = $1`, [id])).rows[0];
      if (!r || !VIEW.some((p) => access.hasInInstitution(p, r.groupId, r.institutionId))) throw notFound('Rule');
      access.assert('ews.rule.manage', { groupId: r.groupId, institutionId: r.institutionId });
      const params = input.params ? JSON.stringify(this.params(r.kind, input.params)) : null;
      const u = await tx.query(
        `update ews.rules set name = coalesce($3, name), params = coalesce($4::jsonb, params), severity = coalesce($5::ews.severity, severity),
                active = coalesce($6, active), student_message = case when $8 then $9 else student_message end, updated_by = $7
          where id = $1 and version = $2`,
        [id, version, input.name ?? null, params, input.severity ?? null, input.active ?? null, access.user.id, input.studentMessage !== undefined, input.studentMessage ?? null],
      );
      if (!u.rowCount) throw precondition();
      return (await tx.query(`${RULE} where r.id = $1`, [id])).rows[0];
    });
  }

  /** Checks the institution's rules now: raises new flags, refreshes live ones and clears those that no longer hold. */
  runNow(access: AccessContext, institutionId: string) {
    return this.run(access, 'Institution', async (tx) => {
      const t = await this.institution(tx, access, institutionId, ['ews.rule.manage']);
      access.assert('ews.rule.manage', t);
      const raised = (await tx.query('select ews.evaluate($1) as n', [institutionId])).rows[0].n as number;
      const live = (await tx.query(`select count(*)::int as n from ews.flags where institution_id = $1 and status in ('open', 'in_progress')`, [institutionId])).rows[0].n;
      return { raised, live };
    });
  }

  // ------------------------------------------------------------ flags

  listFlags(access: AccessContext, q: z.infer<typeof flagQuery>) {
    return this.db.tx(access, async (tx) => {
      if (q.institutionId) await this.institution(tx, access, q.institutionId, [...VIEW, 'ews.flag.own']);
      const statuses = q.status === 'live' ? ['open', 'in_progress'] : q.status === 'all' ? ['open', 'in_progress', 'closed', 'cleared'] : [q.status];
      const { rows } = await tx.query(
        `${FLAG} where ($1::uuid is null or f.institution_id = $1) and f.status = any ($2::ews.flag_status[]) and ($3::uuid is null or m.mentor_user_id = $3)
          order by case f.severity when 'high' then 0 when 'medium' then 1 else 2 end, f.raised_at desc limit 1000`,
        [q.institutionId ?? null, statuses, q.mine === 'true' ? access.user.id : null],
      );
      return { data: rows.filter((f) => this.canSee(access, f)).map((f) => this.withRights(access, f)) };
    });
  }

  /**
   * Week by week, in the institution's time zone (weeks start on Monday, the last one ends today):
   * how many flags were live at the end of the week, by severity, and how many were raised, closed
   * by staff and cleared by themselves during it; and per rule, those raised in the period and live now.
   * Counts only flags the caller may see, worked out from each flag's dates.
   */
  trends(access: AccessContext, q: z.infer<typeof trendQuery>) {
    return this.db.tx(access, async (tx) => {
      if (q.institutionId) await this.institution(tx, access, q.institutionId, [...VIEW, 'ews.flag.own']);
      // Weeks follow the institution's calendar; a mentor's own view uses their mentees' institution.
      const tz =
        (
          await tx.query(
            `select o.timezone from org.institutions o
              where o.id = $1 or ($1::uuid is null and o.id in (select e.institution_id from ews.mentors m join stu.enrolments e on e.id = m.enrolment_id where m.mentor_user_id = $2))
              order by o.id limit 1`,
            [q.institutionId ?? null, access.user.id],
          )
        ).rows[0]?.timezone ?? 'Asia/Kolkata';
      const weeks = (
        await tx.query(
          `with t as (select (now() at time zone $1::text)::date as today)
           select to_char(w, 'YYYY-MM-DD') as "weekStart", to_char(least(w + 6, t.today), 'YYYY-MM-DD') as "weekEnd"
             from t cross join generate_series(date_trunc('week', t.today)::date - 7 * ($2 - 1), date_trunc('week', t.today)::date, interval '7 days') as g(w0)
             cross join lateral (select g.w0::date as w) x order by 1`,
          [tz, q.weeks],
        )
      ).rows as { weekStart: string; weekEnd: string }[];
      const from = weeks[0].weekStart;
      const flags = (
        await tx.query(
          `select f.id, f.group_id as "groupId", f.institution_id as "institutionId", p.department_id as "departmentId", m.mentor_user_id as "mentorUserId",
                  f.rule_id as "ruleId", r.name as "ruleName", f.severity, f.status,
                  to_char((f.raised_at at time zone o.timezone)::date, 'YYYY-MM-DD') as raised,
                  to_char((f.closed_at at time zone o.timezone)::date, 'YYYY-MM-DD') as closed
             from ews.flags f join ews.rules r on r.id = f.rule_id join org.institutions o on o.id = f.institution_id
             join stu.enrolments e on e.id = f.enrolment_id join acad.programme_versions v on v.id = e.programme_version_id
             join acad.programmes p on p.id = v.programme_id left join ews.mentors m on m.enrolment_id = f.enrolment_id
            where ($1::uuid is null or f.institution_id = $1) and (f.closed_at is null or (f.closed_at at time zone o.timezone)::date >= $2::date)
              and ($3::uuid is null or m.mentor_user_id = $3)`,
          [q.institutionId ?? null, from, q.mine === 'true' ? access.user.id : null],
        )
      ).rows.filter((f) => this.canSee(access, f)) as { ruleId: string; ruleName: string; severity: 'high' | 'medium' | 'low'; status: string; raised: string; closed: string | null }[];
      const liveAt = (f: (typeof flags)[number], day: string) => f.raised <= day && (f.closed === null || f.closed > day);
      const within = (d: string | null, w: { weekStart: string; weekEnd: string }) => d !== null && d >= w.weekStart && d <= w.weekEnd;
      const data = weeks.map((w) => {
        const live = flags.filter((f) => liveAt(f, w.weekEnd));
        return {
          ...w,
          live: live.length,
          high: live.filter((f) => f.severity === 'high').length,
          medium: live.filter((f) => f.severity === 'medium').length,
          low: live.filter((f) => f.severity === 'low').length,
          raised: flags.filter((f) => within(f.raised, w)).length,
          closed: flags.filter((f) => f.status === 'closed' && within(f.closed, w)).length,
          cleared: flags.filter((f) => f.status === 'cleared' && within(f.closed, w)).length,
        };
      });
      const rules = new Map<string, { ruleId: string; ruleName: string; raised: number; live: number }>();
      for (const f of flags) {
        const x = rules.get(f.ruleId) ?? { ruleId: f.ruleId, ruleName: f.ruleName, raised: 0, live: 0 };
        if (f.raised >= from) x.raised++;
        if (f.status === 'open' || f.status === 'in_progress') x.live++;
        rules.set(f.ruleId, x);
      }
      return { weeks: data, byRule: [...rules.values()].sort((a, b) => b.raised - a.raised || b.live - a.live || a.ruleName.localeCompare(b.ruleName)) };
    });
  }

  flag(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.flagDetail(tx, access, id));
  }

  private async flagDetail(tx: Tx, access: AccessContext, id: string) {
    {
      const f = await this.flagRow(tx, access, id);
      const interventions = (
        await tx.query(
          `select i.id, i.kind, i.happened_on::text as "happenedOn", i.notes, i.follow_up_on::text as "followUpOn", u.display_name as "by", i.created_at as "createdAt"
             from ews.interventions i join iam.users u on u.id = i.created_by where i.flag_id = $1 order by i.happened_on desc, i.created_at desc`,
          [id],
        )
      ).rows;
      // The student's other flags, for context.
      const history = (
        await tx.query(
          `select f.id, r.name as "ruleName", f.status, f.raised_at as "raisedAt", f.closed_at as "closedAt"
             from ews.flags f join ews.rules r on r.id = f.rule_id where f.enrolment_id = $1 and f.id <> $2 order by f.raised_at desc limit 20`,
          [f.enrolmentId, id],
        )
      ).rows;
      return { ...this.withRights(access, f), interventionList: interventions, history };
    }
  }

  addIntervention(access: AccessContext, id: string, input: z.infer<typeof interventionCreate>) {
    return this.run(access, 'Flag', async (tx) => {
      const f = await this.flagRow(tx, access, id);
      this.assertAct(access, f);
      await tx.query('insert into ews.interventions (flag_id, kind, happened_on, notes, follow_up_on) values ($1, $2, $3, $4, $5)', [
        id, input.kind, input.happenedOn, input.notes, input.followUpOn ?? null,
      ]);
      return this.flagDetail(tx, access, id);
    });
  }

  close(access: AccessContext, id: string, version: number, outcome: string) {
    return this.run(access, 'Flag', async (tx) => {
      const f = await this.flagRow(tx, access, id);
      this.assertAct(access, f);
      if (f.status === 'closed' || f.status === 'cleared') throw conflict(`This flag is already ${f.status}`);
      const u = await tx.query(`update ews.flags set status = 'closed', outcome = $3, updated_by = $4 where id = $1 and version = $2`, [id, version, outcome, access.user.id]);
      if (!u.rowCount) throw precondition();
      return (await tx.query(`${FLAG} where f.id = $1`, [id])).rows.map((r) => this.withRights(access, r))[0];
    });
  }

  // ------------------------------------------------------------ mentors

  staff(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId, ['ews.mentor.manage']);
      return { data: (await tx.query('select user_id as id, display_name as name from ews.staff($1)', [institutionId])).rows };
    });
  }

  mentees(access: AccessContext, batchId: string) {
    return this.db.tx(access, async (tx) => {
      const b = (
        await tx.query(
          `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId", b.code
             from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id where b.id = $1`,
          [batchId],
        )
      ).rows[0];
      if (!b || !['ews.mentor.manage', ...VIEW].some((p) => access.has(p, b))) throw notFound('Batch');
      const { rows } = await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name,
                d.code as "divisionCode", m.mentor_user_id as "mentorUserId", u.display_name as "mentorName", m.version,
                (select count(*)::int from ews.flags f where f.enrolment_id = e.id and f.status in ('open', 'in_progress')) as "liveFlags"
           from stu.enrolments e join stu.students s on s.id = e.student_id left join acad.divisions d on d.id = e.division_id
           left join ews.mentors m on m.enrolment_id = e.id left join iam.users u on u.id = m.mentor_user_id
          where e.batch_id = $1 and e.status in ('admitted', 'active') order by e.enrolment_no`,
        [batchId],
      );
      return { batchCode: b.code, canManage: access.has('ews.mentor.manage', b), data: rows };
    });
  }

  assignMentor(access: AccessContext, input: z.infer<typeof mentorPut>) {
    return this.run(access, 'Enrolment', async (tx) => {
      const { rows } = await tx.query(
        `select e.id, e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId"
           from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id
          where e.id = any ($1::uuid[])`,
        [input.enrolmentIds],
      );
      if (rows.length !== new Set(input.enrolmentIds).size) throw notFound('Enrolment');
      for (const r of rows) access.assert('ews.mentor.manage', r as Target);
      for (const r of rows) {
        await tx.query(
          `insert into ews.mentors (group_id, institution_id, enrolment_id, mentor_user_id, created_by, updated_by) values ($1, $2, $3, $4, $5, $5)
           on conflict (enrolment_id) do update set mentor_user_id = excluded.mentor_user_id, updated_by = excluded.updated_by
           where ews.mentors.mentor_user_id <> excluded.mentor_user_id`,
          [r.groupId, r.institutionId, r.id, input.mentorUserId, access.user.id],
        );
      }
      return { assigned: rows.length };
    });
  }

  removeMentor(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => {
      const r = (
        await tx.query(
          `select m.id, m.group_id as "groupId", m.institution_id as "institutionId", p.department_id as "departmentId"
             from ews.mentors m join stu.enrolments e on e.id = m.enrolment_id join acad.programme_versions v on v.id = e.programme_version_id
             join acad.programmes p on p.id = v.programme_id where m.enrolment_id = $1`,
          [enrolmentId],
        )
      ).rows[0];
      if (!r) throw notFound('Mentor');
      access.assert('ews.mentor.manage', r);
      await tx.query('delete from ews.mentors where id = $1', [r.id]);
    });
  }

  // ------------------------------------------------------------ helpers

  /** The student's own live flags, for rules the college shows to students. */
  mine(access: AccessContext, enrolmentId: string) {
    return this.run(access, 'Enrolment', async (tx) => ({ data: (await tx.query('select portal.my_flags($1) as x', [enrolmentId])).rows[0].x }));
  }

  private params(kind: keyof typeof allParams, raw: unknown) {
    const r = allParams[kind].safeParse(raw);
    if (!r.success) {
      throw new Problem(422, 'validation', 'Validation failed', 'The rule settings are invalid', r.error.issues.map((i) => ({ path: ['params', ...i.path].join('.'), message: i.message })));
    }
    return r.data;
  }

  private canSee(access: AccessContext, f: Row) {
    const t = targetOf(f);
    return VIEW.some((p) => access.has(p, t)) || (access.has('ews.flag.own') && f.mentorUserId === access.user.id);
  }

  private canAct(access: AccessContext, f: Row) {
    return access.has('ews.flag.manage', targetOf(f)) || (access.has('ews.flag.own') && f.mentorUserId === access.user.id);
  }

  private assertAct(access: AccessContext, f: Row) {
    if (!this.canAct(access, f)) throw forbidden('Only the student’s mentor or staff who handle early warnings can act on this flag');
  }

  private withRights(access: AccessContext, f: Row) {
    return { ...f, canAct: this.canAct(access, f) && (f.status === 'open' || f.status === 'in_progress') };
  }

  private async flagRow(tx: Tx, access: AccessContext, id: string) {
    const f = (await tx.query(`${FLAG} where f.id = $1`, [id])).rows[0];
    if (!f || !this.canSee(access, f)) throw notFound('Flag');
    return f;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string, perms: string[]): Promise<Target & { groupId: string }> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0] || !perms.some((p) => access.hasInInstitution(p, rows[0].group_id, institutionId))) throw notFound('Institution');
    return { groupId: rows[0].group_id, institutionId };
  }

  private run<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('flag') ? 'Flag' : what);
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}

function targetOf(r: Row): Target {
  return { groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string | null) ?? null };
}
