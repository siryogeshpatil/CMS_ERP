import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import type * as S from './plans.schemas';
import { TimetableService } from './timetable.service';

type Row = { id: string; version: number; [k: string]: unknown };
const VIEW = ['tt.timetable.view', 'tt.plan.approve'];
const precondition = () => new Problem(412, 'precondition-failed', 'Precondition failed', 'The record has changed; reload it and try again');

/** Each entry with what the lecture records say about it. */
const ITEMS = `
  select i.id, i.version, i.seq, i.topic_id as "topicId", tp.title as "topicTitle", u.seq_no as "unitNo", u.title as "unitTitle",
         i.title, to_char(i.planned_on, 'YYYY-MM-DD') as "plannedOn", i.lectures, i.method, i.notes,
         c.taken::int as "lecturesTaken", to_char(c.first_on, 'YYYY-MM-DD') as "coveredOn", to_char(c.last_on, 'YYYY-MM-DD') as "lastOn"
    from tt.plan_items i
    join tt.teaching_plans p on p.id = i.plan_id
    left join acad.topics tp on tp.id = i.topic_id
    left join acad.syllabus_units u on u.id = tp.unit_id
    cross join lateral (
      select count(*) as taken, min(l.lecture_date) as first_on, max(l.lecture_date) as last_on from tt.lectures l
       where l.assignment_id = p.assignment_id and l.status = 'completed'
         and (l.plan_item_id = i.id or (l.plan_item_id is null and i.topic_id is not null and l.topic_id = i.topic_id))
    ) c
   where i.plan_id = $1
   order by i.seq`;

/** Progress per plan: entries due by the institution's today, covered, and behind. */
const PROGRESS = `
  select count(*)::int as entries,
         count(*) filter (where x.planned_on <= x.today)::int as due,
         count(*) filter (where x.covered)::int as covered,
         count(*) filter (where x.planned_on <= x.today and not x.covered)::int as behind,
         coalesce(sum(x.lectures), 0)::int as "lecturesPlanned"
    from (
      select i.planned_on, i.lectures, (now() at time zone inst.timezone)::date as today,
             exists (select 1 from tt.lectures l where l.assignment_id = p.assignment_id and l.status = 'completed'
                       and (l.plan_item_id = i.id or (l.plan_item_id is null and i.topic_id is not null and l.topic_id = i.topic_id))) as covered
        from tt.plan_items i join tt.teaching_plans p on p.id = i.plan_id join org.institutions inst on inst.id = p.institution_id
       where i.plan_id = $1
    ) x`;

@Injectable()
export class PlansService {
  constructor(
    private readonly db: DbService,
    private readonly tt: TimetableService,
  ) {}

  /** The plan of a teaching assignment (null when none is started), with its entries, progress and syllabus. */
  get(access: AccessContext, assignmentId: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.tt.assignmentView(tx, assignmentId);
      this.assertSees(access, a);
      return this.detail(tx, access, a);
    });
  }

  /** Starts the plan; only the teacher of the class. */
  create(access: AccessContext, assignmentId: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.tt.assignmentView(tx, assignmentId);
      this.assertOwns(access, a);
      if (a.status !== 'active') throw conflict('The teaching assignment is not active');
      const r = await tx.query(
        'insert into tt.teaching_plans (group_id, institution_id, assignment_id, created_by, updated_by) values ($1, $2, $3, $4, $4) on conflict (assignment_id) do nothing',
        [a.groupId, a.institutionId, a.id, access.user.id],
      );
      if (!r.rowCount) throw conflict('This class already has a teaching plan');
      return this.detail(tx, access, a);
    });
  }

  /**
   * Starts this class's plan from another class's plan of the same subject (usually last year's):
   * the entries, topics, lectures, methods and notes, with each date moved by the gap between the
   * two terms' first days and kept within this term. Only into a plan with no entries yet.
   */
  copyFrom(access: AccessContext, assignmentId: string, fromPlanId: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.tt.assignmentView(tx, assignmentId);
      this.assertOwns(access, a);
      if (a.status !== 'active') throw conflict('The teaching assignment is not active');
      const src = (
        await tx.query(
          `select p.id, sa.subject_id as "subjectId", sa.id as "assignmentId", t.start_date::text as "startDate"
             from tt.teaching_plans p join tt.teaching_assignments sa on sa.id = p.assignment_id join acad.academic_terms t on t.id = sa.term_id
            where p.id = $1 and p.institution_id = $2`,
          [fromPlanId, a.institutionId],
        )
      ).rows[0];
      if (!src) throw notFound('Teaching plan');
      if (src.subjectId !== a.subjectId) throw unprocessable('Copy a plan of the same subject', [{ path: 'fromPlanId', message: 'is a plan for another subject' }]);
      if (src.assignmentId === a.id) throw unprocessable('Choose another class’s plan', [{ path: 'fromPlanId', message: 'is this class’s own plan' }]);
      await tx.query(
        'insert into tt.teaching_plans (group_id, institution_id, assignment_id, created_by, updated_by) values ($1, $2, $3, $4, $4) on conflict (assignment_id) do nothing',
        [a.groupId, a.institutionId, a.id, access.user.id],
      );
      const target = (await tx.query('select id, status, (select count(*)::int from tt.plan_items i where i.plan_id = p.id) as n from tt.teaching_plans p where assignment_id = $1', [a.id])).rows[0];
      if (target.status !== 'draft' && target.status !== 'returned') throw conflict(`The plan is ${target.status}`);
      if (target.n > 0) throw conflict('This plan already has entries; copy into a plan that has none');
      await tx.query(
        `insert into tt.plan_items (group_id, institution_id, plan_id, seq, topic_id, title, planned_on, lectures, method, notes, created_by, updated_by)
         select $2, $3, $4, i.seq, i.topic_id, i.title,
                least(greatest(i.planned_on + (t.start_date - $5::date), t.start_date), t.end_date), i.lectures, i.method, i.notes, $6, $6
           from tt.plan_items i, acad.academic_terms t
          where i.plan_id = $1 and t.id = $7
          order by i.seq`,
        [src.id, a.groupId, a.institutionId, target.id, src.startDate, access.user.id, a.termId],
      );
      return this.detail(tx, access, a);
    });
  }

  addItem(access: AccessContext, planId: string, input: S.ItemCreate) {
    return this.db.tx(access, async (tx) => {
      const { a } = await this.ownPlan(tx, access, planId);
      const title = input.title ?? (input.topicId ? await this.topicTitle(tx, input.topicId) : undefined);
      if (!title) throw unprocessable('Say what will be taught', [{ path: 'title', message: 'give a title or choose a syllabus topic' }]);
      const next = (await tx.query('select count(*)::int + 1 as n from tt.plan_items where plan_id = $1', [planId])).rows[0].n as number;
      const seq = Math.min(input.seq ?? next, next);
      if (seq < next) await this.makeRoom(tx, planId, seq);
      await tx.query(
        `insert into tt.plan_items (group_id, institution_id, plan_id, seq, topic_id, title, planned_on, lectures, method, notes, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
        [a.groupId, a.institutionId, planId, seq, input.topicId ?? null, title, input.plannedOn, input.lectures, input.method, input.notes, access.user.id],
      );
      return this.detail(tx, access, a);
    });
  }

  updateItem(access: AccessContext, id: string, version: number, input: S.ItemUpdate) {
    return this.db.tx(access, async (tx) => {
      const planId = await this.planOfItem(tx, id);
      const { a } = await this.ownPlan(tx, access, planId);
      const cur = (await tx.query('select seq, version from tt.plan_items where id = $1', [id])).rows[0];
      if (cur.version !== version) throw precondition();
      if (input.seq !== undefined) {
        const count = (await tx.query('select count(*)::int as n from tt.plan_items where plan_id = $1', [planId])).rows[0].n as number;
        input = { ...input, seq: Math.min(input.seq, count) };
      }
      if (input.seq !== undefined && input.seq !== cur.seq) {
        if (input.seq < cur.seq) await this.shift(tx, planId, input.seq, cur.seq - 1, 1);
        else await this.shift(tx, planId, cur.seq + 1, input.seq, -1);
      }
      const cols: Record<string, string> = { topicId: 'topic_id', title: 'title', plannedOn: 'planned_on', lectures: 'lectures', method: 'method', notes: 'notes', seq: 'seq' };
      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      if (input.topicId && input.title === undefined) entries.push(['title', await this.topicTitle(tx, input.topicId)]);
      const sets = entries.map(([k], i) => `${cols[k]} = $${i + 2}`);
      await tx.query(`update tt.plan_items set ${[...sets, 'updated_by = app.current_user_id()'].join(', ')} where id = $1`, [id, ...entries.map(([, v]) => v)]);
      return this.detail(tx, access, a);
    });
  }

  removeItem(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const planId = await this.planOfItem(tx, id);
      const { a } = await this.ownPlan(tx, access, planId);
      const r = await tx.query('delete from tt.plan_items where id = $1 and version = $2 returning seq', [id, version]);
      if (!r.rowCount) throw precondition();
      await this.shift(tx, planId, r.rows[0].seq + 1, 500, -1);
      return this.detail(tx, access, a);
    });
  }

  submit(access: AccessContext, planId: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const { a } = await this.ownPlan(tx, access, planId, ['draft', 'returned']);
      await this.setStatus(tx, planId, version, 'submitted', null);
      return this.detail(tx, access, a);
    });
  }

  /** Back to a draft to change an approved plan; it needs approving again. */
  revise(access: AccessContext, planId: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const { a } = await this.ownPlan(tx, access, planId, ['approved']);
      await this.setStatus(tx, planId, version, 'draft', null);
      return this.detail(tx, access, a);
    });
  }

  decide(access: AccessContext, planId: string, version: number, to: 'approved' | 'returned', note: string | null) {
    return this.db.tx(access, async (tx) => {
      const { a, plan } = await this.plan(tx, planId);
      access.assert('tt.plan.approve', targetOf(a));
      if (a.facultyUserId === access.user.id) throw conflict('You cannot approve or return your own teaching plan');
      if (plan.status !== 'submitted') throw conflict(`The plan is ${plan.status}, not waiting for approval`);
      await this.setStatus(tx, planId, version, to, note);
      return this.detail(tx, access, a);
    });
  }

  /** Classes of a term with their plan's state and progress: the teacher's own, or those an approver looks after. */
  list(access: AccessContext, q: { institutionId: string; termId?: string; status?: string; mine?: string; behind?: string }) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select a.id as "assignmentId", t.label as "termLabel", a.term_id as "termId", b.code as "batchCode", d.code as "divisionCode",
                s.code as "subjectCode", s.name as "subjectName", a.kind, a.faculty_user_id as "facultyUserId", u.display_name as "facultyName",
                a.group_id as "groupId", a.institution_id as "institutionId", pr.department_id as "departmentId",
                p.id as "planId", coalesce(p.status::text, 'none') as status, p.submitted_at as "submittedAt", p.version as "planVersion"
           from tt.teaching_assignments a
           join acad.academic_terms t on t.id = a.term_id
           join acad.batches b on b.id = a.batch_id
           join acad.programme_versions v on v.id = b.programme_version_id
           join acad.programmes pr on pr.id = v.programme_id
           left join acad.divisions d on d.id = a.division_id
           join acad.subjects s on s.id = a.subject_id
           join iam.users u on u.id = a.faculty_user_id
           left join tt.teaching_plans p on p.assignment_id = a.id
          where a.institution_id = $1 and a.status = 'active' and ($2::uuid is null or a.term_id = $2) and ($3::text is null or coalesce(p.status::text, 'none') = $3)
            and ($4::uuid is null or a.faculty_user_id = $4)
          order by t.start_date desc, s.code, b.code, d.code nulls first, a.kind`,
        [q.institutionId, q.termId ?? null, q.status ?? null, q.mine === 'true' ? access.user.id : null],
      );
      const out = [];
      for (const r of rows.filter((r) => r.facultyUserId === access.user.id || VIEW.some((p) => access.has(p, targetOf(r))))) {
        const progress = r.planId ? (await tx.query(PROGRESS, [r.planId])).rows[0] : null;
        if (q.behind === 'true' && !(progress?.behind > 0)) continue;
        const { groupId: _g, institutionId: _i, departmentId: _d, ...rest } = r;
        out.push({ ...rest, progress, canApprove: r.status === 'submitted' && r.facultyUserId !== access.user.id && access.has('tt.plan.approve', targetOf(r)) });
      }
      return { data: out };
    });
  }

  // ------------------------------------------------------------ helpers

  private async detail(tx: Tx, access: AccessContext, a: Row) {
    const plan = (
      await tx.query(
        `select p.id, p.version, p.status, p.submitted_at as "submittedAt", p.decided_at as "decidedAt", du.display_name as "decidedBy", p.decision_note as "decisionNote"
           from tt.teaching_plans p left join iam.users du on du.id = p.decided_by where p.assignment_id = $1`,
        [a.id],
      )
    ).rows[0] ?? null;
    const term = (await tx.query(`select to_char(start_date, 'YYYY-MM-DD') as "startDate", to_char(end_date, 'YYYY-MM-DD') as "endDate" from acad.academic_terms where id = $1`, [a.termId])).rows[0];
    const syllabus = (
      await tx.query(
        `select u.id, u.seq_no as "seqNo", u.title, u.planned_hours::float8 as "plannedHours",
                coalesce(json_agg(json_build_object('id', t.id, 'seqNo', t.seq_no, 'title', t.title, 'plannedHours', t.planned_hours::float8) order by t.seq_no) filter (where t.id is not null), '[]') as topics
           from acad.syllabus_units u left join acad.topics t on t.unit_id = u.id where u.subject_id = $1 group by u.id order by u.seq_no`,
        [a.subjectId],
      )
    ).rows;
    const items = plan ? (await tx.query(ITEMS, [plan.id])).rows : [];
    const progress = plan ? (await tx.query(PROGRESS, [plan.id])).rows[0] : null;
    // Completed lectures not marked against any entry, so the teacher can see what is unaccounted for.
    const unplanned = plan
      ? (await tx.query(`select count(*)::int as n from tt.lectures l where l.assignment_id = $1 and l.status = 'completed' and l.plan_item_id is null
            and not exists (select 1 from tt.plan_items i where i.plan_id = $2 and i.topic_id is not null and i.topic_id = l.topic_id)`, [a.id, plan.id])).rows[0].n
      : 0;
    const own = a.facultyUserId === access.user.id;
    const canEdit = own && access.has('tt.plan.own', targetOf(a)) && (!plan || plan.status === 'draft' || plan.status === 'returned');
    // Other classes' plans of the subject this one could start from, newest term first.
    const copySources =
      canEdit && !items.length
        ? (
            await tx.query(
              `select p.id, t.label as term, to_char(t.start_date, 'YYYY-MM-DD') as "termStartDate", b.code::text as batch, u.display_name as teacher,
                      p.status, (select count(*)::int from tt.plan_items i where i.plan_id = p.id) as entries
                 from tt.teaching_plans p join tt.teaching_assignments sa on sa.id = p.assignment_id join acad.academic_terms t on t.id = sa.term_id
                 join acad.batches b on b.id = sa.batch_id left join iam.users u on u.id = sa.faculty_user_id
                where sa.subject_id = $1 and sa.institution_id = $2 and sa.id <> $3 and exists (select 1 from tt.plan_items i where i.plan_id = p.id)
                order by t.start_date desc, b.code limit 20`,
              [a.subjectId, a.institutionId, a.id],
            )
          ).rows
        : [];
    const { groupId: _g, departmentId: _d, ...assignment } = a;
    return {
      assignment: { ...assignment, termStartDate: term.startDate, termEndDate: term.endDate },
      plan,
      items,
      progress: progress ? { ...progress, unplannedLectures: unplanned } : null,
      syllabus,
      copySources,
      canEdit,
      canSubmit: own && !!plan && (plan.status === 'draft' || plan.status === 'returned') && items.length > 0,
      canRevise: own && plan?.status === 'approved',
      canApprove: !own && plan?.status === 'submitted' && access.has('tt.plan.approve', targetOf(a)),
    };
  }

  private assertSees(access: AccessContext, a: Row) {
    if (a.facultyUserId === access.user.id && access.has('tt.plan.own', targetOf(a))) return;
    if (VIEW.some((p) => access.has(p, targetOf(a)))) return;
    access.assert('tt.timetable.view', targetOf(a));
  }

  private assertOwns(access: AccessContext, a: Row) {
    access.assert('tt.plan.own', targetOf(a));
    if (a.facultyUserId !== access.user.id) throw new Problem(403, 'forbidden', 'You do not have permission for this action', 'Only the teacher of the class writes its teaching plan');
  }

  private async plan(tx: Tx, planId: string) {
    const plan = (await tx.query('select id, assignment_id as "assignmentId", status, version from tt.teaching_plans where id = $1', [planId])).rows[0];
    if (!plan) throw notFound('Teaching plan');
    return { plan, a: await this.tt.assignmentView(tx, plan.assignmentId) };
  }

  private async ownPlan(tx: Tx, access: AccessContext, planId: string, statuses = ['draft', 'returned']) {
    const p = await this.plan(tx, planId);
    this.assertOwns(access, p.a);
    if (!statuses.includes(p.plan.status)) {
      throw conflict(p.plan.status === 'approved' ? 'The plan is approved; revise it to make changes' : `The plan is ${p.plan.status}`);
    }
    return p;
  }

  private async planOfItem(tx: Tx, id: string): Promise<string> {
    const r = (await tx.query('select plan_id from tt.plan_items where id = $1', [id])).rows[0];
    if (!r) throw notFound('Plan entry');
    return r.plan_id;
  }

  private async topicTitle(tx: Tx, topicId: string): Promise<string> {
    const r = (await tx.query('select title from acad.topics where id = $1', [topicId])).rows[0];
    if (!r) throw unprocessable('Unknown topic', [{ path: 'topicId', message: 'not a topic of this subject' }]);
    return r.title;
  }

  /** Moves the entries from `from` to `to` (inclusive) by one place; the unique key on seq is checked at commit. */
  private async shift(tx: Tx, planId: string, from: number, to: number, by: 1 | -1) {
    await tx.query('update tt.plan_items set seq = seq + $4 where plan_id = $1 and seq between $2 and $3', [planId, from, to, by]);
  }

  private async makeRoom(tx: Tx, planId: string, at: number) {
    await this.shift(tx, planId, at, 499, 1);
  }

  private async setStatus(tx: Tx, planId: string, version: number, status: string, note: string | null) {
    const r = await tx.query(
      `update tt.teaching_plans set status = $3::tt.plan_status, decision_note = case when $3 in ('approved', 'returned') then $4 else decision_note end, updated_by = app.current_user_id()
        where id = $1 and version = $2`,
      [planId, version, status, note],
    );
    if (!r.rowCount) throw precondition();
  }
}
