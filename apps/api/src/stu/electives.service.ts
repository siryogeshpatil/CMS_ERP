import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const seats = z.record(uuid, z.number().int().min(0).max(5000));
const minimums = z.record(uuid, z.number().int().min(1).max(5000));
export const prerequisitesPut = z.strictObject({ requires: z.array(uuid).max(20) });
export const windowCreate = z
  .strictObject({
    batchId: uuid,
    periodSeq: z.number().int().min(1).max(40),
    opensOn: isoDate,
    closesOn: isoDate,
    choicesPerGroup: z.number().int().min(1).max(10).default(1),
    seats: seats.default({}),
    minimums: minimums.default({}),
  })
  .refine((w) => w.closesOn >= w.opensOn, { path: ['closesOn'], message: 'must be on or after the opening date' });
export const windowUpdate = z.strictObject({
  opensOn: isoDate.optional(),
  closesOn: isoDate.optional(),
  choicesPerGroup: z.number().int().min(1).max(10).optional(),
  seats: seats.optional(),
  minimums: minimums.optional(),
});
export const subjectWithdrawPost = z.strictObject({ subjectId: uuid, reason: z.string().trim().min(5).max(500) });
export const windowListQuery = z.object({ batchId: uuid.optional(), institutionId: uuid.optional() });
export const officeRegisterPost = z.strictObject({ enrolmentId: uuid, subjectId: uuid, waiverReason: z.string().trim().min(3).max(500).optional() });
export const myRegisterPost = z.strictObject({ windowId: uuid, subjectId: uuid });

const WINDOW = `w.id, w.version, w.batch_id as "batchId", b.code as "batchCode", b.name as "batchName", w.period_seq as "periodSeq", pp.label as "periodLabel",
  w.opens_on as "opensOn", w.closes_on as "closesOn", w.choices_per_group as "choicesPerGroup", w.seats, w.minimums, w.institution_id as "institutionId"`;
const WINDOW_FROM = `stu.elective_windows w join acad.batches b on b.id = w.batch_id
  join acad.programme_periods pp on pp.programme_version_id = b.programme_version_id and pp.seq_no = w.period_seq`;

/** Elective subjects: prerequisites, registration windows, and who takes which elective. */
@Injectable()
export class ElectivesService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ prerequisites

  prerequisites(access: AccessContext, subjectId: string) {
    return this.db.tx(access, async (tx) => {
      const s = await this.subject(tx, subjectId);
      access.assert('acad.subject.view', s.target);
      return this.prerequisitesOf(tx, subjectId);
    });
  }

  putPrerequisites(access: AccessContext, subjectId: string, input: z.infer<typeof prerequisitesPut>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.subject(tx, subjectId);
      access.assert('acad.subject.manage', s.target);
      const wanted = [...new Set(input.requires)];
      const now = (await tx.query('select requires_subject_id as id from acad.subject_prerequisites where subject_id = $1', [subjectId])).rows.map((r) => r.id as string);
      const gone = now.filter((x) => !wanted.includes(x));
      if (gone.length) await tx.query('delete from acad.subject_prerequisites where subject_id = $1 and requires_subject_id = any($2::uuid[])', [subjectId, gone]);
      for (const r of wanted.filter((x) => !now.includes(x))) {
        await tx.query(
          `insert into acad.subject_prerequisites (group_id, institution_id, subject_id, requires_subject_id, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $5)`,
          [s.target.groupId, s.target.institutionId, subjectId, r, access.user.id],
        );
      }
      return this.prerequisitesOf(tx, subjectId);
    });
  }

  // ------------------------------------------------------------ windows

  listWindows(access: AccessContext, q: z.infer<typeof windowListQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select ${WINDOW}, b.group_id as "groupId", p.department_id as "departmentId",
                (select count(distinct r.enrolment_id)::int from stu.subject_registrations r where r.window_id = w.id and r.status = 'registered') as registered
           from ${WINDOW_FROM} join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
          where ($1::uuid is null or w.batch_id = $1) and ($2::uuid is null or w.institution_id = $2)
          order by w.opens_on desc, b.code, w.period_seq`,
        [q.batchId ?? null, q.institutionId ?? null],
      );
      const visible = rows.filter((r) => access.has('stu.student.view', targetOf(r)));
      return { data: visible.map(({ groupId: _g, departmentId: _d, ...r }) => r) };
    });
  }

  createWindow(access: AccessContext, input: z.infer<typeof windowCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.batchTarget(tx, input.batchId);
      access.assert('stu.enrolment.manage', t);
      const { rows } = await tx.query(
        `insert into stu.elective_windows (group_id, institution_id, batch_id, period_seq, opens_on, closes_on, choices_per_group, seats, minimums, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $10, $9, $9) returning id`,
        [t.groupId, t.institutionId, input.batchId, input.periodSeq, input.opensOn, input.closesOn, input.choicesPerGroup, JSON.stringify(input.seats), access.user.id, JSON.stringify(input.minimums)],
      );
      return this.windowIn(tx, access, rows[0].id);
    });
  }

  updateWindow(access: AccessContext, id: string, version: number, input: z.infer<typeof windowUpdate>) {
    return this.db.tx(access, async (tx) => {
      const w = await this.windowIn(tx, access, id);
      access.assert('stu.enrolment.manage', w.target);
      const next = { opensOn: input.opensOn ?? w.opensOn, closesOn: input.closesOn ?? w.closesOn };
      if (next.closesOn < next.opensOn) throw new Problem(422, 'validation', 'Validation failed', 'Check the dates', [{ path: 'closesOn', message: 'must be on or after the opening date' }]);
      const u = await tx.query(
        `update stu.elective_windows set opens_on = $3, closes_on = $4, choices_per_group = coalesce($5, choices_per_group), seats = coalesce($6::jsonb, seats),
                minimums = coalesce($7::jsonb, minimums), updated_by = app.current_user_id() where id = $1 and version = $2`,
        [id, version, next.opensOn, next.closesOn, input.choicesPerGroup ?? null, input.seats ? JSON.stringify(input.seats) : null, input.minimums ? JSON.stringify(input.minimums) : null],
      );
      if (!u.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return this.windowIn(tx, access, id);
    });
  }

  getWindow(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.windowIn(tx, access, id));
  }

  registerStudent(access: AccessContext, windowId: string, input: z.infer<typeof officeRegisterPost>) {
    return this.db.tx(access, async (tx) => {
      const w = await this.windowIn(tx, access, windowId);
      access.assert('stu.enrolment.manage', w.target);
      await tx.query(
        `insert into stu.subject_registrations (group_id, institution_id, window_id, enrolment_id, subject_id, elective_group, source, waiver_reason, created_by, updated_by)
         values ($1, $2, $3, $4, $5, '', 'office', $6, $7, $7)`,
        [w.target.groupId, w.target.institutionId, windowId, input.enrolmentId, input.subjectId, input.waiverReason ?? null, access.user.id],
      );
      return this.windowIn(tx, access, windowId);
    });
  }

  /** Withdraws a subject too few students chose; those who chose it are told to choose again. */
  withdrawSubject(access: AccessContext, windowId: string, input: z.infer<typeof subjectWithdrawPost>) {
    return this.db.tx(access, async (tx) => {
      const w = await this.windowIn(tx, access, windowId);
      access.assert('stu.enrolment.manage', w.target);
      if (!w.subjects.some((x: { subjectId: string }) => x.subjectId === input.subjectId)) throw notFound('Subject');
      await tx.query('select stu.withdraw_elective($1, $2, $3)', [windowId, input.subjectId, input.reason]);
      return this.windowIn(tx, access, windowId);
    });
  }

  /** Offers a withdrawn subject again; students choose it afresh. */
  reofferSubject(access: AccessContext, windowId: string, subjectId: string) {
    return this.db.tx(access, async (tx) => {
      const w = await this.windowIn(tx, access, windowId);
      access.assert('stu.enrolment.manage', w.target);
      const r = await tx.query('delete from stu.elective_withdrawals where window_id = $1 and subject_id = $2', [windowId, subjectId]);
      if (!r.rowCount) throw notFound('Withdrawn subject');
      return this.windowIn(tx, access, windowId);
    });
  }

  withdraw(access: AccessContext, registrationId: string) {
    return this.db.tx(access, async (tx) => {
      const r = (await tx.query('select window_id from stu.subject_registrations where id = $1', [registrationId])).rows[0];
      if (!r) throw notFound('Registration');
      const w = await this.windowIn(tx, access, r.window_id);
      access.assert('stu.enrolment.manage', w.target);
      await tx.query(`update stu.subject_registrations set status = 'withdrawn', updated_by = app.current_user_id() where id = $1`, [registrationId]);
      return this.windowIn(tx, access, r.window_id);
    });
  }

  // ------------------------------------------------------------ the student

  mine(access: AccessContext, enrolmentId: string) {
    return this.portal(access, async (tx) => ({ data: (await tx.query('select portal.my_electives($1) as x', [enrolmentId])).rows[0].x }));
  }

  registerMine(access: AccessContext, enrolmentId: string, input: z.infer<typeof myRegisterPost>) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.register_elective($1, $2, $3)', [enrolmentId, input.windowId, input.subjectId]);
      return { data: (await tx.query('select portal.my_electives($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  dropMine(access: AccessContext, enrolmentId: string, registrationId: string) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.drop_elective($1, $2)', [enrolmentId, registrationId]);
      return { data: (await tx.query('select portal.my_electives($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  joinWaitlist(access: AccessContext, enrolmentId: string, input: z.infer<typeof myRegisterPost>) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.join_waitlist($1, $2, $3)', [enrolmentId, input.windowId, input.subjectId]);
      return { data: (await tx.query('select portal.my_electives($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  leaveWaitlist(access: AccessContext, enrolmentId: string, waitlistId: string) {
    return this.portal(access, async (tx) => {
      await tx.query('select portal.leave_waitlist($1, $2)', [enrolmentId, waitlistId]);
      return { data: (await tx.query('select portal.my_electives($1) as x', [enrolmentId])).rows[0].x };
    });
  }

  // ------------------------------------------------------------ helpers

  /** A window with its subjects (seats taken) and each student of the batch with their choices. */
  private async windowIn(tx: Tx, access: AccessContext, id: string) {
    const w = (
      await tx.query(
        `select ${WINDOW}, b.group_id as "groupId", p.department_id as "departmentId", b.programme_version_id as "programmeVersionId", pp.id as "periodId"
           from ${WINDOW_FROM} join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
          where w.id = $1`,
        [id],
      )
    ).rows[0];
    if (!w || !access.has('stu.student.view', targetOf(w))) throw notFound('Elective window');
    const target = targetOf(w);
    const subjects = (
      await tx.query(
        `select sub.id as "subjectId", sub.code::text as code, sub.name, coalesce(cs.elective_group, '') as "group",
                coalesce(cs.credits_override, sub.credits)::float8 as credits,
                (select count(*)::int from stu.subject_registrations r where r.window_id = $1 and r.subject_id = sub.id and r.status = 'registered') as registered,
                (select count(*)::int from stu.elective_waitlist q where q.window_id = $1 and q.subject_id = sub.id and q.status = 'waiting') as waiting,
                (select jsonb_build_object('reason', x.reason, 'students', x.students, 'at', x.created_at, 'by', u.display_name)
                   from stu.elective_withdrawals x left join iam.users u on u.id = x.created_by where x.window_id = $1 and x.subject_id = sub.id) as withdrawn,
                coalesce((select array_agg(rs.code::text order by rs.code) from acad.subject_prerequisites x join acad.subjects rs on rs.id = x.requires_subject_id
                           where x.subject_id = sub.id), '{}') as prerequisites
           from acad.curriculum_subjects cs join acad.subjects sub on sub.id = cs.subject_id
          where cs.programme_period_id = $2 and cs.is_elective order by 4, 2`,
        [id, w.periodId],
      )
    ).rows.map((s) => ({
      ...s,
      seats: (w.seats as Record<string, number>)[s.subjectId] ?? null,
      minimum: (w.minimums as Record<string, number>)[s.subjectId] ?? null,
    }));
    const students = (
      await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no::text as "enrolmentNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name,
                coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'subjectId', r.subject_id, 'group', r.elective_group, 'source', r.source,
                                                              'waiverReason', r.waiver_reason, 'registeredAt', r.created_at) order by r.created_at)
                            from stu.subject_registrations r where r.window_id = $1 and r.enrolment_id = e.id and r.status = 'registered'), '[]') as choices
           from stu.enrolments e join stu.students s on s.id = e.student_id
          where e.batch_id = $2 and e.status in ('admitted', 'active') order by e.enrolment_no`,
        [id, w.batchId],
      )
    ).rows;
    const groups = [...new Set(subjects.map((s) => s.group as string))];
    const per = w.choicesPerGroup as number;
    const complete = (choices: { group: string }[]) => groups.every((g) => choices.filter((c) => c.group === g).length >= per);
    const { groupId: _g, departmentId: _d, programmeVersionId: _p, periodId: _pp, ...rest } = w;
    return {
      ...rest,
      target,
      subjects,
      groups,
      students: students.map((s) => ({ ...s, complete: complete(s.choices) })),
      incomplete: students.filter((s) => !complete(s.choices)).length,
    };
  }

  private async prerequisitesOf(tx: Tx, subjectId: string) {
    const { rows } = await tx.query(
      `select s.id, s.code::text as code, s.name from acad.subject_prerequisites p join acad.subjects s on s.id = p.requires_subject_id
        where p.subject_id = $1 order by s.code`,
      [subjectId],
    );
    return { data: rows };
  }

  private async subject(tx: Tx, id: string): Promise<{ target: Target }> {
    const { rows } = await tx.query(`select group_id as "groupId", institution_id as "institutionId", department_id as "departmentId" from acad.subjects where id = $1`, [id]);
    if (!rows[0]) throw notFound('Subject');
    return { target: targetOf(rows[0]) };
  }

  private async batchTarget(tx: Tx, id: string): Promise<Target> {
    const { rows } = await tx.query(
      `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id where b.id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Batch');
    return targetOf(rows[0]);
  }

  private portal<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('waitlist') ? 'Waitlist entry' : msg.startsWith('window') ? 'Elective window' : 'Registration');
        throw e;
      }
    });
  }
}
