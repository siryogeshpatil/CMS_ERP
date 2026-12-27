import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { hashPassword, newToken, sha256 } from '../auth/crypto';
import { AccountMail } from '../ntf/account-mail.service';
import { type AttendanceRules, add, classify, percent, standing, type Tally, ZERO } from '../att/calc';
import { getRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, unprocessable } from '../common/problem';
import { STUDENTS } from '../stu/students.service';

type Row = { id: string; version: number; [k: string]: unknown };

/**
 * SPT-01 (first part). Staff give a student portal access; the student then reads only their
 * own records, through the portal.* database functions (their session has no org data in its
 * row-level security context).
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly db: DbService,
    private readonly mail: AccountMail,
  ) {}

  // ------------------------------------------------------------ staff side

  accessStatus(access: AccessContext, studentId: string) {
    return this.db.tx(access, async (tx) => {
      const { student } = await this.studentFor(tx, access, studentId, ['stu.portal.manage', 'stu.student.view']);
      return this.statusIn(tx, student);
    });
  }

  /** Links (or creates) the student's account and grants the student role with the 'self' scope. */
  async grant(access: AccessContext, studentId: string) {
    const token = newToken();
    const out = await this.db.tx(access, async (tx) => {
      const { student, target } = await this.studentFor(tx, access, studentId, ['stu.portal.manage']);
      const email = student.email as string | null;
      if (!email) throw unprocessable('No email address', [{ path: 'email', message: "add the student's email address first; the sign-in link is sent there" }]);
      let userId = student.userId as string | null;
      let created = false;
      if (!userId) {
        const found = (await tx.query('select id from iam.users where email = $1', [email.toLowerCase()])).rows[0];
        if (found) {
          const other = (await tx.query('select 1 from stu.students where user_id = $1 and id <> $2', [found.id, studentId])).rows[0];
          if (other) throw conflict('This email address already belongs to another student\'s account');
          userId = found.id as string;
        } else {
          const name = [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ');
          userId = (
            await tx.query(
              `insert into iam.users (email, display_name, password_hash, person_type, person_id, created_by, updated_by)
               values ($1, $2, $3, 'student', $4, $5, $5) returning id`,
              [email.toLowerCase(), name, await hashPassword(newToken()), studentId, access.user.id],
            )
          ).rows[0].id as string;
          created = true;
        }
        await tx.query('update stu.students set user_id = $1 where id = $2', [userId, studentId]);
      }
      const active = await tx.query(
        `select 1 from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
          where a.user_id = $1 and r.code = 'student' and a.scope_type = 'self' and a.group_id = $2 and a.revoked_at is null`,
        [userId, target.groupId],
      );
      if (active.rows[0]) throw conflict('This student already has portal access');
      await tx.query(
        `insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id, created_by, updated_by)
         select $1, r.id, 'self', $2, $3, $4, $4 from iam.roles r where r.code = 'student' and r.group_id is null`,
        [userId, target.groupId, target.institutionId, access.user.id],
      );
      // A new account, or one never signed in to, sets its password from the emailed link.
      const { rows: seen } = await tx.query('select last_login_at from iam.users where id = $1', [userId]);
      const invite = created || !seen[0].last_login_at;
      if (invite) {
        await tx.query(
          `insert into iam.one_time_tokens (user_id, purpose, token_hash, expires_at) values ($1, 'password_reset', $2, now() + interval '72 hours')`,
          [userId, sha256(token)],
        );
      }
      return { userId, email, invite, status: await this.statusIn(tx, (await getRow<Row>(tx, STUDENTS_U, studentId, 'Student')) as Row) };
    });
    if (out.invite) await this.mail.send(out.userId, out.email, 'account_invite', token);
    return out.status;
  }

  /** Revokes the student's portal access granted in the caller's scope, and signs them out. */
  revoke(access: AccessContext, studentId: string, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const { student, targets } = await this.studentFor(tx, access, studentId, ['stu.portal.manage']);
        if (!reason) throw unprocessable('Reason required', [{ path: 'reason', message: 'say why access is being removed; it is recorded' }]);
        if (!student.userId) throw conflict('This student has no portal access');
        const institutions = targets.filter((t) => access.has('stu.portal.manage', t)).map((t) => t.institutionId);
        const { rowCount } = await tx.query(
          `update iam.user_role_assignments a set revoked_at = now()
             from iam.roles r
            where r.id = a.role_id and r.code = 'student' and a.scope_type = 'self' and a.user_id = $1
              and a.revoked_at is null and a.institution_id = any ($2::uuid[])`,
          [student.userId, institutions],
        );
        if (!rowCount) throw conflict('This student has no portal access you can remove');
        // Sign them out unless they still hold some other role (a staff member who also studies).
        const other = await tx.query('select 1 from iam.user_role_assignments where user_id = $1 and revoked_at is null limit 1', [student.userId]);
        if (!other.rows[0]) await tx.query('update iam.sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [student.userId]);
        return this.statusIn(tx, student);
      },
      { reason },
    );
  }

  private async statusIn(tx: Tx, student: Row) {
    const base = { studentId: student.id, email: (student.email as string | null) ?? null, userId: (student.userId as string | null) ?? null };
    if (!student.userId) return { ...base, status: 'none' as const, grantedAt: null, revokedAt: null, lastSignIn: null };
    const { rows } = await tx.query(
      `select a.created_at, a.revoked_at from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
        where a.user_id = $1 and r.code = 'student' and a.scope_type = 'self' and a.group_id = $2
        order by a.revoked_at is null desc, a.created_at desc limit 1`,
      [student.userId, student.groupId],
    );
    const seen = (await tx.query('select last_login_at from iam.users where id = $1', [student.userId])).rows[0]?.last_login_at ?? null;
    const a = rows[0];
    const status = !a ? 'none' : a.revoked_at ? 'revoked' : seen ? 'active' : 'invited';
    return { ...base, status, grantedAt: a?.created_at ?? null, revokedAt: a?.revoked_at ?? null, lastSignIn: seen };
  }

  /** The student, and the scopes they sit in (origin institution and each enrolment), checked against `permissions`. */
  private async studentFor(tx: Tx, access: AccessContext, id: string, permissions: string[]) {
    const student = await getRow<Row>(tx, STUDENTS_U, id, 'Student');
    const { rows } = await tx.query(
      `select e.group_id as "groupId", e.institution_id as "institutionId", p.department_id as "departmentId"
         from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id
        where e.student_id = $1`,
      [id],
    );
    const targets: (Target & { groupId: string; institutionId: string })[] = [
      { groupId: student.groupId as string, institutionId: student.originInstitutionId as string },
      ...rows,
    ];
    const target = targets.find((t) => permissions.some((p) => access.has(p, t)));
    if (!target) {
      access.assert(permissions[0], targets[0]);
      throw notFound('Student');
    }
    access.assert(permissions.find((p) => access.has(p, target))!, target);
    return { student, target, targets };
  }

  // ------------------------------------------------------------ the student's own records

  myEnrolments(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select enrolment_id as "enrolmentId", student_id as "studentId", institution_id as "institutionId", institution_name as "institutionName",
                enrolment_no as "enrolmentNo", status, admitted_on as "admittedOn", programme_label as "programmeLabel", period_count as "periodCount",
                batch_code as "batchCode", division_code as "divisionCode", first_name as "firstName", middle_name as "middleName",
                last_name as "lastName", email, mobile, date_of_birth as "dateOfBirth"
           from portal.my_enrolments()`,
      );
      return { data: rows };
    });
  }

  /** `on` defaults to today where the student's institution is. */
  myTimetable(access: AccessContext, enrolmentId: string, on: string | null) {
    return this.mine(access, async (tx) => {
      const { rows } = await tx.query(
        `select on_date::text as "onDate", term_label as "termLabel", weekday, start_time as "startTime", end_time as "endTime", subject_code as "subjectCode",
                subject_name as "subjectName", kind, faculty_name as "facultyName", room_code as "roomCode"
           from portal.my_timetable($1, $2::date)`,
        [enrolmentId, on],
      );
      return { data: rows.map(({ onDate: _d, ...r }) => r) };
    });
  }

  myAttendance(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => {
      const rules = (await tx.query('select attendance_rules from portal.my_enrolments() where enrolment_id = $1', [enrolmentId])).rows[0]
        ?.attendance_rules as AttendanceRules;
      const { rows } = await tx.query('select * from portal.my_attendance($1)', [enrolmentId]);
      const terms = new Map<string, { termId: string; termLabel: string; subjects: unknown[]; total: Tally; percents: (number | null)[] }>();
      let cumulative = ZERO;
      for (const r of rows) {
        const tally: Tally = { conducted: Number(r.conducted), present: Number(r.present), excused: Number(r.excused) };
        const term = terms.get(r.term_id) ?? { termId: r.term_id, termLabel: r.term_label, subjects: [] as unknown[], total: ZERO, percents: [] as (number | null)[] };
        const p = percent(tally, rules);
        term.subjects.push({ subjectCode: r.subject_code, subjectName: r.subject_name, ...tally, percent: p, status: classify(p, rules) });
        term.percents.push(p);
        term.total = add(term.total, tally);
        terms.set(r.term_id, term);
        cumulative = add(cumulative, tally);
      }
      const cp = percent(cumulative, rules);
      return {
        rules: { minimumPercent: rules.minimumPercent, condonationPercent: rules.condonationPercent, basis: rules.basis },
        terms: [...terms.values()].map(({ percents, ...t }) => {
          const tp = percent(t.total, rules);
          return { ...t, percent: tp, standing: standing(rules, percents, tp, cp).status };
        }),
        cumulative: { ...cumulative, percent: cp },
      };
    });
  }

  myResults(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => {
      const { rows } = await tx.query(
        `select period_seq as "periodSeq", revision, published_at as "publishedAt", status, sgpa, cgpa, credits_attempted as "creditsAttempted",
                credits_earned as "creditsEarned", backlogs, subjects
           from portal.my_results($1)`,
        [enrolmentId],
      );
      return { data: rows };
    });
  }

  /** Runs `fn`; an enrolment that is not the caller's reads as not found. */
  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        if ((e as { code?: string }).code === 'P0002') throw notFound('Enrolment');
        throw e;
      }
    });
  }
}

const STUDENTS_U = { ...STUDENTS, fields: { ...STUDENTS.fields, userId: 'user_id' } };
