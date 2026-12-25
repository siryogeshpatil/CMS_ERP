import { Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { DbService } from '../common/db.service';

export interface Card {
  key: string;
  section: string;
  title: string;
  value: number;
  /** How to show the value. */
  format: 'count' | 'money';
  detail: string | null;
  href: string;
  tone: 'neutral' | 'good' | 'warn' | 'bad';
}

/** Where a set of permissions reaches, as SQL parameters: everywhere, or listed groups, institutions and departments. */
interface Reach {
  all: boolean;
  groups: string[];
  institutions: string[];
  departments: string[];
}

const LIVE_ENROLMENT = `e.status in ('admitted', 'active')`;
const DEPT_OF_BATCH = `(select p.department_id from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id
                         join acad.programmes p on p.id = v.programme_id where b.id = %s)`;

/**
 * DSH-01: the home dashboard. Every figure is read live from the database for the signed-in user,
 * only for what their permissions cover and only where they hold them (a head of department sees
 * their department, an institution administrator the institution). Row-level security applies
 * underneath as well.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly db: DbService) {}

  home(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const cards: Card[] = [];
      const add = (c: Card | null) => {
        if (c) cards.push(c);
      };
      const q = async (sql: string, params: unknown[]) => (await tx.query(sql, params)).rows[0] as Record<string, number | string | null>;
      const n = (v: unknown) => Number(v ?? 0);

      // ---------------------------------------------------------------- students
      let r = this.reach(access, ['stu.student.view', 'stu.student.manage']);
      if (r) {
        const row = await q(
          `select count(*) filter (where ${LIVE_ENROLMENT}) as live, count(*) filter (where e.status = 'admitted') as admitted
             from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id
            where ${this.where(r, 'e.group_id', 'e.institution_id', 'p.department_id', 1)}`,
          this.params(r),
        );
        add({ key: 'students', section: 'Students', title: 'Current students', value: n(row.live), format: 'count',
          detail: n(row.admitted) ? `${n(row.admitted)} admitted, not yet active` : null, href: '/students', tone: 'neutral' });
      }

      // ---------------------------------------------------------------- teaching today
      if (access.has('att.mark.own')) {
        const row = await q(
          `select count(*) filter (where l.status <> 'cancelled') as total, count(*) filter (where l.status = 'scheduled') as pending
             from tt.lectures l where l.faculty_user_id = $1 and l.lecture_date = app.today(l.institution_id)`,
          [access.user.id],
        );
        if (n(row.total)) {
          add({ key: 'my-lectures', section: 'Teaching', title: 'My lectures today', value: n(row.total), format: 'count',
            detail: n(row.pending) ? `${n(row.pending)} not yet completed` : 'All completed', href: '/lectures', tone: n(row.pending) ? 'warn' : 'good' });
        }
      }
      r = this.reach(access, ['tt.timetable.view']);
      if (r) {
        const row = await q(
          `select count(*) filter (where l.status <> 'cancelled') as held, count(*) filter (where l.status = 'completed') as done,
                  count(*) filter (where l.status = 'cancelled') as cancelled
             from tt.lectures l where l.lecture_date = app.today(l.institution_id) and ${this.where(r, 'l.group_id', 'l.institution_id', DEPT_OF_BATCH.replace('%s', 'l.batch_id'), 1)}`,
          this.params(r),
        );
        add({ key: 'lectures-today', section: 'Teaching', title: 'Lectures today', value: n(row.held), format: 'count',
          detail: `${n(row.done)} completed${n(row.cancelled) ? `, ${n(row.cancelled)} cancelled` : ''}`, href: '/lectures', tone: 'neutral' });
      }
      r = this.reach(access, ['att.correction.approve']);
      if (r) {
        const row = await q(
          `select count(*) as n from att.corrections c join tt.lectures l on l.id = c.lecture_id
            where c.status = 'pending' and ${this.where(r, 'c.group_id', 'c.institution_id', DEPT_OF_BATCH.replace('%s', 'l.batch_id'), 1)}`,
          this.params(r),
        );
        add({ key: 'corrections', section: 'Teaching', title: 'Attendance corrections to decide', value: n(row.n), format: 'count', detail: null,
          href: '/attendance-corrections', tone: n(row.n) ? 'warn' : 'good' });
      }

      // ---------------------------------------------------------------- exams
      for (const [perm, status, title] of [
        ['exm.marks.review', 'submitted', 'Mark sheets to review'],
        ['exm.marks.approve', 'reviewed', 'Mark sheets to approve'],
      ] as const) {
        r = this.reach(access, [perm]);
        if (!r) continue;
        const row = await q(
          `select count(*) as n from exm.mark_sheets s where s.status = '${status}'
              and ${this.where(r, 's.group_id', 's.institution_id', DEPT_OF_BATCH.replace('%s', 's.batch_id'), 1)}`,
          this.params(r),
        );
        add({ key: `sheets-${status}`, section: 'Exams', title, value: n(row.n), format: 'count', detail: null, href: '/marks', tone: n(row.n) ? 'warn' : 'good' });
      }

      // ---------------------------------------------------------------- early warning
      r = this.reach(access, ['ews.flag.view', 'ews.flag.manage']);
      if (r) {
        const row = await q(
          `select count(*) as live, count(*) filter (where f.severity = 'high') as high, count(*) filter (where f.status = 'open') as untouched
             from ews.flags f join stu.enrolments e on e.id = f.enrolment_id join acad.programme_versions v on v.id = e.programme_version_id
             join acad.programmes p on p.id = v.programme_id
            where f.status in ('open', 'in_progress') and ${this.where(r, 'f.group_id', 'f.institution_id', 'p.department_id', 1)}`,
          this.params(r),
        );
        add({ key: 'ews', section: 'Students', title: 'Students flagged', value: n(row.live), format: 'count',
          detail: n(row.live) ? `${n(row.high)} high severity, ${n(row.untouched)} with no intervention yet` : null, href: '/early-warning',
          tone: n(row.high) ? 'bad' : n(row.live) ? 'warn' : 'good' });
      }
      if (access.has('ews.flag.own')) {
        const row = await q(
          `select count(*) as n, count(distinct f.enrolment_id) as students from ews.flags f join ews.mentors m on m.enrolment_id = f.enrolment_id
            where m.mentor_user_id = $1 and f.status in ('open', 'in_progress')`,
          [access.user.id],
        );
        const mentees = await q('select count(*) as n from ews.mentors where mentor_user_id = $1', [access.user.id]);
        if (n(mentees.n)) {
          add({ key: 'ews-mine', section: 'Students', title: 'My mentees flagged', value: n(row.students), format: 'count',
            detail: `of ${n(mentees.n)} mentees`, href: '/early-warning', tone: n(row.n) ? 'warn' : 'good' });
        }
      }

      // ---------------------------------------------------------------- fees
      r = this.reach(access, ['fin.report.view']);
      if (r) {
        const where = this.where(r, 'x.group_id', 'x.institution_id', null, 1);
        const paid = await q(
          `select coalesce(sum(x.amount), 0) as amount, count(*) as receipts from fin.payments x
            where x.status = 'recorded' and x.paid_on >= date_trunc('month', app.today(x.institution_id))::date and ${where}`,
          this.params(r),
        );
        const due = await q(
          `select coalesce(sum(d.amount), 0) as amount, count(distinct x.enrolment_id) as students
             from fin.invoices x cross join lateral fin.overdue(x.id, app.today(x.institution_id)) d
            where x.status = 'issued' and d.amount > 0 and ${where}`,
          this.params(r),
        );
        add({ key: 'fees-month', section: 'Fees', title: 'Collected this month', value: n(paid.amount), format: 'money', detail: `${n(paid.receipts)} receipts`,
          href: '/fee-report', tone: 'neutral' });
        add({ key: 'fees-overdue', section: 'Fees', title: 'Overdue fees', value: n(due.amount), format: 'money',
          detail: n(due.students) ? `${n(due.students)} students` : null, href: '/fee-report', tone: n(due.amount) ? 'warn' : 'good' });
      }

      // ---------------------------------------------------------------- grievances, library, staff
      r = this.reach(access, ['grv.grievance.handle', 'grv.grievance.view']);
      if (r) {
        const row = await q(
          `select count(*) as n, count(*) filter (where x.due_at < now()) as late from grv.grievances x
            where x.status in ('open', 'in_progress') and ${this.where(r, 'x.group_id', 'x.institution_id', null, 1)}`,
          this.params(r),
        );
        add({ key: 'grievances', section: 'Students', title: 'Open grievances', value: n(row.n), format: 'count',
          detail: n(row.late) ? `${n(row.late)} past their deadline` : null, href: '/grievances', tone: n(row.late) ? 'bad' : n(row.n) ? 'warn' : 'good' });
      }
      r = this.reach(access, ['lib.circulation.manage', 'lib.report.view']);
      if (r) {
        const row = await q(
          `select count(*) filter (where x.status = 'on_loan') as out, count(*) filter (where x.status = 'on_loan' and x.due_on < app.today(x.institution_id)) as late
             from lib.loans x where ${this.where(r, 'x.group_id', 'x.institution_id', null, 1)}`,
          this.params(r),
        );
        add({ key: 'library', section: 'Library', title: 'Books on loan', value: n(row.out), format: 'count',
          detail: n(row.late) ? `${n(row.late)} overdue` : null, href: '/library-loans', tone: n(row.late) ? 'warn' : 'neutral' });
      }
      r = this.reach(access, ['hrm.leave.approve']);
      if (r) {
        const row = await q(
          `select count(*) as n from hrm.leave_requests x join hrm.staff s on s.id = x.staff_id
            where x.status = 'pending' and s.user_id <> $5 and ${this.where(r, 'x.group_id', 'x.institution_id', 's.department_id', 1)}`,
          [...this.params(r), access.user.id],
        );
        add({ key: 'leave', section: 'Staff', title: 'Leave requests to decide', value: n(row.n), format: 'count', detail: null,
          href: '/leave-requests', tone: n(row.n) ? 'warn' : 'good' });
      }

      return { asOf: new Date().toISOString(), cards };
    });
  }

  /** Where the user holds any of `perms`; null when nowhere. */
  private reach(access: AccessContext, perms: string[]): Reach | null {
    const r: Reach = { all: false, groups: [], institutions: [], departments: [] };
    for (const p of perms) {
      const s = access.scopeOf(p);
      r.all ||= s.all;
      r.groups.push(...s.groupIds);
      r.institutions.push(...s.institutionIds);
      r.departments.push(...s.departmentIds);
    }
    return r.all || r.groups.length || r.institutions.length || r.departments.length ? r : null;
  }

  private params(r: Reach): unknown[] {
    return [r.all, r.groups, r.institutions, r.departments];
  }

  /**
   * The reach as a SQL condition on the given columns; parameters start at $first. A figure with
   * no department column is not shown at department scope (its department parameter is unused).
   */
  private where(_r: Reach, group: string, institution: string, department: string | null, first: number) {
    const [a, g, i, d] = [first, first + 1, first + 2, first + 3].map((k) => `$${k}`);
    return `(${a}::boolean or ${group} = any (${g}::uuid[]) or ${institution} = any (${i}::uuid[])${department ? ` or ${department} = any (${d}::uuid[])` : ` or false and ${d}::uuid[] is null`})`;
  }
}
