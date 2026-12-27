import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem } from '../common/problem';
import { updateOf, uuid } from '../common/validation';
import { checkDocument } from '../files/document-file';
import { FileStore } from '../files/file-store';
import { IamService } from '../iam/iam.service';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
const conflict = (detail: string) => new Problem(409, 'conflict', 'Conflict', detail);

const isoDate = z.iso.date();
const opt = (max: number) => z.string().trim().min(1).max(max).nullable();
const https = z.url({ protocol: /^https$/ }).max(500);
const days = z.number().multipleOf(0.5);

// ------------------------------------------------------------ inputs

export const settingsPut = z.strictObject({
  institutionId: uuid,
  leaveYearStartMonth: z.number().int().min(1).max(12),
  weeklyOff: z.array(z.number().int().min(1).max(7)).max(3),
  /** The approval workflow leave requests go through; null: approvers decide them directly. */
  leaveWorkflowId: uuid.nullable().default(null),
});

const staffShape = {
  employeeCode: z.string().trim().regex(/^[A-Za-z0-9/_-]{1,32}$/, 'letters, digits, /, _ or -, up to 32 characters'),
  departmentId: uuid.nullable(),
  category: z.enum(['teaching', 'non_teaching']),
  employment: z.enum(['permanent', 'probation', 'contract', 'visiting', 'adhoc']),
  designation: z.string().trim().min(2).max(100),
  joinedOn: isoDate,
  approvalRef: opt(100),
  expectedWeeklyHours: z.number().min(0).max(60).multipleOf(0.5).nullable(),
  priorExperienceMonths: z.number().int().min(0).max(600),
};
export const staffCreate = z.strictObject({
  institutionId: uuid,
  email: z.email().max(200),
  ...staffShape,
  departmentId: staffShape.departmentId.default(null),
  approvalRef: staffShape.approvalRef.default(null),
  expectedWeeklyHours: staffShape.expectedWeeklyHours.default(null),
  priorExperienceMonths: staffShape.priorExperienceMonths.default(0),
});
/** One checked row of the staff import (EM-v1). */
export interface ImportedStaff {
  email: string;
  name: string;
  mobile: string | null;
  roleId: string | null;
  staff: Omit<z.infer<typeof staffCreate>, 'email' | 'institutionId'>;
  qualification?: { level: string; degree: string; subject: string | null; awardedBy: string; year: number; grade: string | null };
}
export const staffUpdate = z.strictObject(
  Object.fromEntries(Object.entries(staffShape).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof staffShape]: z.ZodOptional<(typeof staffShape)[K]> },
);
export const relievePost = z.strictObject({ relievedOn: isoDate, reason: z.string().trim().min(5).max(500) });
export const staffQuery = z.object({
  institutionId: uuid.optional(),
  departmentId: uuid.optional(),
  category: z.enum(['teaching', 'non_teaching']).optional(),
  status: z.enum(['active', 'relieved']).optional(),
  q: z.string().trim().min(2).max(100).optional(),
});
export const selfProfile = z.strictObject({
  specialisation: opt(200).optional(),
  bio: z.string().trim().max(2000).optional(),
  orcid: z.string().trim().regex(/^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$/, 'an ORCID iD such as 0000-0002-1825-0097').nullable().optional(),
  scholarUrl: https.nullable().optional(),
});

const year = z.number().int().min(1950).max(2100);
export const RECORDS = {
  qualifications: {
    table: 'hrm.qualifications',
    label: 'Qualification',
    schema: z.strictObject({
      level: z.enum(['doctorate', 'mphil', 'postgraduate', 'graduate', 'diploma', 'eligibility_test', 'other']),
      degree: z.string().trim().min(2).max(120),
      subject: opt(120).default(null),
      awardedBy: z.string().trim().min(2).max(200),
      year,
      grade: opt(40).default(null),
    }),
    columns: { level: 'level', degree: 'degree', subject: 'subject', awardedBy: 'awarded_by', year: 'year', grade: 'grade' },
    order: 'year desc',
  },
  research: {
    table: 'hrm.research',
    label: 'Research entry',
    schema: z
      .strictObject({
        kind: z.enum(['journal_article', 'conference_paper', 'book', 'book_chapter', 'patent', 'funded_project', 'phd_guided']),
        title: z.string().trim().min(2).max(500),
        venue: opt(300).default(null),
        year,
        identifier: opt(120).default(null),
        indexing: z.array(z.enum(['scopus', 'web_of_science', 'ugc_care', 'peer_reviewed'])).max(4).default([]),
        amount: z.number().min(0).max(1_000_000_000).multipleOf(0.01).nullable().default(null),
        role: opt(80).default(null),
        url: https.nullable().default(null),
      })
      .refine((v) => v.amount === null || v.kind === 'funded_project', { message: 'Only funded projects have an amount', path: ['amount'] }),
    columns: { kind: 'kind', title: 'title', venue: 'venue', year: 'year', identifier: 'identifier', indexing: 'indexing', amount: 'amount', role: 'role', url: 'url' },
    order: 'year desc, title',
  },
  development: {
    table: 'hrm.development',
    label: 'Programme',
    schema: z
      .strictObject({
        kind: z.enum(['fdp', 'refresher', 'orientation', 'workshop', 'seminar', 'conference', 'short_term_course', 'mooc', 'other']),
        title: z.string().trim().min(2).max(300),
        organiser: z.string().trim().min(2).max(200),
        mode: z.enum(['online', 'offline', 'hybrid']),
        role: z.enum(['participant', 'resource_person', 'organiser']).default('participant'),
        startDate: isoDate,
        endDate: isoDate,
      })
      .refine((v) => v.endDate >= v.startDate, { message: 'The end date is before the start date', path: ['endDate'] }),
    columns: { kind: 'kind', title: 'title', organiser: 'organiser', mode: 'mode', role: 'role', startDate: 'start_date', endDate: 'end_date' },
    order: 'start_date desc',
  },
} as const;
export type RecordKind = keyof typeof RECORDS;
export const recordKind = z.enum(['qualifications', 'research', 'development']);

export const leaveTypeFields = z.strictObject({
  institutionId: uuid,
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,16}$/, 'letters, digits, _ or -, up to 16 characters'),
  name: z.string().trim().min(2).max(80),
  annualQuota: days.min(0).max(365).nullable(),
  halfDayAllowed: z.boolean().default(true),
  maxDaysAtOnce: days.min(0.5).max(365).nullable().default(null),
  minNoticeDays: z.number().int().min(0).max(90).default(0),
  forCategory: z.enum(['teaching', 'non_teaching']).nullable().default(null),
  carryForward: z.enum(['none', 'all', 'limit']).default('none'),
  carryForwardMax: days.min(0.5).max(365).nullable().default(null),
  prorateJoiners: z.boolean().default(false),
  documentAfterDays: days.min(0).max(365).nullable().default(null),
}).refine((t) => (t.carryForward === 'limit') === (t.carryForwardMax !== null), { path: ['carryForwardMax'], message: 'A limit goes with carrying forward up to a limit' });
export const leaveTypeUpdate = z.strictObject({
  name: z.string().trim().min(2).max(80).optional(),
  annualQuota: days.min(0).max(365).nullable().optional(),
  halfDayAllowed: z.boolean().optional(),
  maxDaysAtOnce: days.min(0.5).max(365).nullable().optional(),
  minNoticeDays: z.number().int().min(0).max(90).optional(),
  forCategory: z.enum(['teaching', 'non_teaching']).nullable().optional(),
  carryForward: z.enum(['none', 'all', 'limit']).optional(),
  carryForwardMax: days.min(0.5).max(365).nullable().optional(),
  prorateJoiners: z.boolean().optional(),
  documentAfterDays: days.min(0).max(365).nullable().optional(),
  active: z.boolean().optional(),
});
export const yearEndQuery = z.object({ institutionId: uuid, leaveYear: z.coerce.number().int().min(2000).max(2100) });
export const yearEndClose = z.strictObject({ institutionId: uuid, leaveYear: z.number().int().min(2000).max(2100) });
export const adjustmentPost = z.strictObject({
  staffId: uuid,
  leaveTypeId: uuid,
  leaveYear: z.number().int().min(2000).max(2100),
  days: days.min(-365).max(365).refine((v) => v !== 0, 'not zero'),
  reason: z.string().trim().min(5).max(500),
});
export const leaveApply = z.strictObject({
  leaveTypeId: uuid,
  fromDate: isoDate,
  toDate: isoDate,
  half: z.enum(['first_half', 'second_half']).nullable().default(null),
  reason: z.string().trim().min(2).max(500),
});
export const leaveOnBehalf = leaveApply.extend({ staffId: uuid });
export const leaveQuery = z.object({
  institutionId: uuid.optional(),
  departmentId: uuid.optional(),
  staffId: uuid.optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'cancelled']).optional(),
});
export const decision = z.strictObject({ approve: z.boolean(), note: z.string().trim().max(500).default('') });
export const reasonPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });

const criterion = z.strictObject({
  key: z.string().regex(/^[a-z0-9_]{1,40}$/, 'lower-case letters, digits or _'),
  label: z.string().trim().min(2).max(200),
  max: z.number().int().min(1).max(1000),
});
const cycleShape = {
  title: z.string().trim().min(2).max(120),
  periodFrom: isoDate,
  periodTo: isoDate,
  criteria: z.array(criterion).min(1).max(20),
  forCategory: z.enum(['teaching', 'non_teaching']).nullable(),
  selfDue: isoDate.nullable(),
};
export const cycleCreate = z.strictObject({
  institutionId: uuid,
  ...cycleShape,
  forCategory: cycleShape.forCategory.default(null),
  selfDue: cycleShape.selfDue.default(null),
});
export const cycleUpdate = z.strictObject(
  Object.fromEntries(Object.entries(cycleShape).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof cycleShape]: z.ZodOptional<(typeof cycleShape)[K]> },
);
const scores = z.record(z.string(), z.number());
export const selfAppraisal = z.strictObject({ scores, note: z.string().trim().max(5000).default(''), submit: z.boolean() });
export const review = z.strictObject({ scores, note: z.string().trim().min(5).max(5000) });
export const acknowledge = z.strictObject({ comment: z.string().trim().max(2000).default('') });

export const yearQuery = z.object({ leaveYear: z.coerce.number().int().min(2000).max(2100).optional() });
export const workloadQuery = z.object({ institutionId: uuid, from: isoDate, to: isoDate, departmentId: uuid.optional() });
export const reportQuery = z.object({ institutionId: uuid, fromYear: z.coerce.number().int().min(1950).max(2100).optional(), toYear: z.coerce.number().int().min(1950).max(2100).optional() });

// ------------------------------------------------------------ queries

type Row = Record<string, unknown>;
type Target = { groupId: string; institutionId: string; departmentId?: string | null };
const target = (r: Row): Target => ({ groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string | null) ?? null });

const STAFF = `
  select s.id, s.version, s.group_id as "groupId", s.institution_id as "institutionId", i.name as "institutionName", s.user_id as "userId",
         u.display_name as name, u.email::text as email, s.employee_code::text as "employeeCode", s.department_id as "departmentId",
         d.name as "departmentName", s.category, s.employment, s.designation, s.joined_on::text as "joinedOn", s.approval_ref as "approvalRef",
         s.expected_weekly_hours::float8 as "expectedWeeklyHours", s.prior_experience_months as "priorExperienceMonths",
         s.specialisation, s.bio, s.orcid, s.scholar_url as "scholarUrl", s.status, s.relieved_on::text as "relievedOn", s.relieve_reason as "relieveReason",
         s.photo_uploaded_at as "photoUploadedAt"
    from hrm.staff s join iam.users u on u.id = s.user_id join org.institutions i on i.id = s.institution_id
    left join org.departments d on d.id = s.department_id`;
const LEAVE = `
  select r.id, r.version, r.group_id as "groupId", r.institution_id as "institutionId", r.staff_id as "staffId", s.department_id as "departmentId",
         s.user_id as "userId", u.display_name as "staffName", s.employee_code::text as "employeeCode", d.name as "departmentName",
         r.leave_type_id as "leaveTypeId", t.code::text as "typeCode", t.name as "typeName", r.leave_year as "leaveYear",
         r.from_date::text as "fromDate", r.to_date::text as "toDate", r.half, r.days::float8 as days, r.reason, r.status,
         dc.display_name as "decidedBy", r.decided_at as "decidedAt", r.decision_note as "decisionNote", r.cancelled_at as "cancelledAt",
         r.cancel_reason as "cancelReason", r.created_at as "appliedAt", r.workflow_request_id as "workflowRequestId", wq.status as "workflowStatus",
         case when wq.status = 'in_progress' then wq.steps -> (wq.current_seq - 1) ->> 'name' end as "workflowStep",
         case when r.file_name is not null then jsonb_build_object('name', r.file_name, 'sizeBytes', r.file_size, 'uploadedAt', r.file_uploaded_at) end as file, (t.document_after_days is not null and r.days > t.document_after_days) as "documentNeeded"
    from hrm.leave_requests r join hrm.staff s on s.id = r.staff_id join iam.users u on u.id = s.user_id
    join hrm.leave_types t on t.id = r.leave_type_id left join org.departments d on d.id = s.department_id
    left join iam.users dc on dc.id = r.decided_by left join wfl.requests wq on wq.id = r.workflow_request_id`;
const LEAVE_TYPE = `
  select t.id, t.version, t.group_id as "groupId", t.institution_id as "institutionId", t.code::text as code, t.name,
         t.annual_quota::float8 as "annualQuota", t.half_day_allowed as "halfDayAllowed", t.max_days_at_once::float8 as "maxDaysAtOnce",
         t.min_notice_days as "minNoticeDays", t.for_category as "forCategory", t.carry_forward as "carryForward",
         t.carry_forward_max::float8 as "carryForwardMax", t.prorate_joiners as "prorateJoiners",
         t.document_after_days::float8 as "documentAfterDays", t.active
    from hrm.leave_types t`;
const CYCLE = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.title, c.period_from::text as "periodFrom",
         c.period_to::text as "periodTo", c.criteria, c.for_category as "forCategory", c.self_due::text as "selfDue", c.status
    from hrm.appraisal_cycles c`;
const APPRAISAL = `
  select a.id, a.version, a.group_id as "groupId", a.institution_id as "institutionId", a.cycle_id as "cycleId", a.staff_id as "staffId",
         s.department_id as "departmentId", s.user_id as "userId", u.display_name as "staffName", s.employee_code::text as "employeeCode",
         s.designation, d.name as "departmentName", a.status, a.self_scores as "selfScores", a.self_note as "selfNote", a.submitted_at as "submittedAt",
         a.review_scores as "reviewScores", a.review_note as "reviewNote", rv.display_name as "reviewedBy", a.reviewed_at as "reviewedAt",
         a.staff_comment as "staffComment", a.acknowledged_at as "acknowledgedAt"
    from hrm.appraisals a join hrm.staff s on s.id = a.staff_id join iam.users u on u.id = s.user_id
    left join org.departments d on d.id = s.department_id left join iam.users rv on rv.id = a.reviewed_by`;

const recordSql = (k: RecordKind) => {
  const cols = Object.entries(RECORDS[k].columns)
    .map(([js, col]) => (col === 'amount' ? `x.amount::float8 as amount` : /date$/.test(col) ? `x.${col}::text as "${js}"` : `x.${col} as "${js}"`))
    .join(', ');
  const extra = k === 'development' ? ', x.days' : '';
  return `select x.id, x.version, x.staff_id as "staffId", ${cols}${extra}, x.verified_at as "verifiedAt", vb.display_name as "verifiedBy",
                 case when x.file_name is not null then jsonb_build_object('name', x.file_name, 'sizeBytes', x.file_size, 'uploadedAt', x.file_uploaded_at) end as file
            from ${RECORDS[k].table} x left join iam.users vb on vb.id = x.verified_by`;
};

/** HRM-01: staff profiles, qualifications, research, development programmes, leave, workload and appraisal. */
@Injectable()
export class HrService {
  constructor(
    private readonly db: DbService,
    private readonly iam: IamService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ settings

  getSettings(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      if (!['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve'].some((p) => access.hasInInstitution(p, groupId, institutionId))) throw notFound('Institution');
      return this.settingsOf(tx, institutionId);
    });
  }

  putSettings(access: AccessContext, version: number | null, input: z.infer<typeof settingsPut>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('hrm.staff.manage', { groupId, institutionId: input.institutionId });
      const off = [...new Set(input.weeklyOff)].sort();
      if (input.leaveWorkflowId) {
        const wf = (await tx.query('select active from wfl.workflows where id = $1 and institution_id = $2', [input.leaveWorkflowId, input.institutionId])).rows[0];
        if (!wf) throw invalid('Choose a workflow of this institution for leave');
        if (!wf.active) throw invalid('This workflow is inactive');
      }
      const s = (await tx.query('select version from hrm.settings where institution_id = $1', [input.institutionId])).rows[0];
      if (!s) {
        await tx.query(
          'insert into hrm.settings (institution_id, group_id, leave_year_start_month, weekly_off, leave_workflow_id, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6)',
          [input.institutionId, groupId, input.leaveYearStartMonth, off, input.leaveWorkflowId, access.user.id],
        );
      } else {
        if (version === null) throw new Problem(428, 'precondition-required', 'If-Match required', 'Send the version you are changing');
        const r = await tx.query(
          'update hrm.settings set leave_year_start_month = $2, weekly_off = $3, leave_workflow_id = $6, updated_by = $4 where institution_id = $1 and version = $5',
          [input.institutionId, input.leaveYearStartMonth, off, access.user.id, version, input.leaveWorkflowId],
        );
        if (!r.rowCount) throw precondition();
      }
      return this.settingsOf(tx, input.institutionId);
    });
  }

  // ------------------------------------------------------------ staff

  listStaff(access: AccessContext, q: z.infer<typeof staffQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${STAFF} where ($1::uuid is null or s.institution_id = $1) and ($2::uuid is null or s.department_id = $2)
           and ($3::hrm.staff_category is null or s.category = $3) and ($4::hrm.staff_status is null or s.status = $4)
           and ($5::text is null or u.display_name ilike '%' || $5 || '%' or s.employee_code ilike $5 || '%' or u.email ilike $5 || '%')
         order by s.status, u.display_name limit 1000`,
        [q.institutionId ?? null, q.departmentId ?? null, q.category ?? null, q.status ?? null, q.q ?? null],
      );
      return { data: rows.filter((r) => this.canViewStaff(access, r)) };
    });
  }

  createStaff(access: AccessContext, input: z.infer<typeof staffCreate>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('hrm.staff.manage', { groupId, institutionId: input.institutionId });
      const u = (await tx.query(`select id, status from iam.users where email = $1`, [input.email])).rows[0];
      if (!u) throw invalid(`No user account with the email ${input.email}. Invite them under Users first.`);
      if (await this.isStudentOnly(tx, u.id, input.institutionId)) throw invalid('This account belongs to a student');
      const id = await this.insertStaff(tx, access, groupId, u.id, input);
      return this.staffDetail(tx, access, id);
    });
  }

  private async insertStaff(tx: Tx, access: AccessContext, groupId: string, userId: string, input: Omit<z.infer<typeof staffCreate>, 'email'>) {
    const { rows } = await tx.query(
      `insert into hrm.staff (group_id, institution_id, user_id, employee_code, department_id, category, employment, designation, joined_on, approval_ref,
                              expected_weekly_hours, prior_experience_months, created_by, updated_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) returning id`,
      [
        groupId, input.institutionId, userId, input.employeeCode, input.departmentId, input.category, input.employment, input.designation, input.joinedOn,
        input.approvalRef, input.expectedWeeklyHours, input.priorExperienceMonths, access.user.id,
      ],
    ).catch((e) => {
      if ((e as { code?: string }).code === '23505') {
        throw conflict(String((e as { constraint?: string }).constraint ?? '').includes('employee_code') ? 'Another staff member has this employee code' : 'This user already has a staff profile here');
      }
      throw e;
    });
    return rows[0].id as string;
  }

  // ------------------------------------------------------------ staff import (EM-v1)

  /** What the staff template needs: the institution, its departments and the roles that can be given there. */
  async importContext(tx: Tx, access: AccessContext, institutionId: string) {
    const groupId = await this.groupOf(tx, institutionId);
    const target = { groupId, institutionId };
    access.assert('hrm.staff.manage', target);
    const institution = (await tx.query('select code::text as code, name from org.institutions where id = $1', [institutionId])).rows[0] as { code: string; name: string };
    const departments = (
      await tx.query(`select id, code::text as code, name from org.departments where institution_id = $1 and status = 'active' order by code`, [institutionId])
    ).rows as { id: string; code: string; name: string }[];
    const roles = (
      await tx.query(
        `select id, code::text as code, name from iam.roles
          where (group_id = $1 or group_id is null) and deleted_at is null and code not in ('student', 'alumni', 'super_admin') order by name`,
        [groupId],
      )
    ).rows as { id: string; code: string; name: string }[];
    const today = (await tx.query('select app.today($1)::text as d', [institutionId])).rows[0].d as string;
    return { target, institution, departments, roles, today };
  }

  /** Accounts by email, with whether each is a student's only and whether it has a staff profile here already. */
  async importAccounts(tx: Tx, institutionId: string, emails: string[]) {
    const { rows } = await tx.query(
      `select lower(u.email) as email, u.id, u.display_name as name, s.employee_code::text as "staffCode",
              coalesce((select bool_and(r.code in ('student', 'alumni')) from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
                         where a.user_id = u.id and a.revoked_at is null and (a.institution_id = $1 or a.institution_id is null)), false) as "studentOnly",
              array(select a.role_id || ':' || coalesce(a.scope_id, a.institution_id) from iam.user_role_assignments a
                     where a.user_id = u.id and a.revoked_at is null and a.institution_id = $1 and a.scope_type in ('institution', 'department')) as "roleKeys"
         from iam.users u left join hrm.staff s on s.user_id = u.id and s.institution_id = $1
        where lower(u.email) = any($2::text[])`,
      [institutionId, emails],
    );
    return new Map(rows.map((r) => [r.email as string, r as { id: string; name: string; staffCode: string | null; studentOnly: boolean; roleKeys: string[] }]));
  }

  roleGrantProblem(tx: Tx, access: AccessContext, roleId: string, target: { groupId: string; institutionId: string; departmentId?: string }, newAccount: boolean) {
    return this.iam.grantProblem(tx, access, roleId, target, newAccount);
  }

  /**
   * Writes checked staff rows in one transaction: an account (with an invite) for each new email, the role
   * at the institution, the staff profile and the highest qualification. Invites go out after the commit.
   */
  async importStaff(access: AccessContext, institutionId: string, rows: ImportedStaff[], after: (tx: Tx, ids: string[]) => Promise<void>) {
    const invites: { userId: string; email: string; token: string }[] = [];
    const ids = await this.db.tx(access, async (tx) => {
      const ctx = await this.importContext(tx, access, institutionId);
      const accounts = await this.importAccounts(tx, institutionId, rows.map((r) => r.email));
      const out: string[] = [];
      for (const r of rows) {
        let userId = accounts.get(r.email)?.id;
        // A role goes to the staff member's department when they have one, as department roles (faculty, HOD) expect.
        const scopeId = r.staff.departmentId ?? institutionId;
        const assignment = r.roleId ? { roleId: r.roleId, scopeType: r.staff.departmentId ? ('department' as const) : ('institution' as const), scopeId } : undefined;
        if (!userId) {
          if (!assignment) throw invalid(`${r.email} has no account; give a role so one can be created`);
          const { user, token } = await this.iam.inviteIn(tx, access, { email: r.email, displayName: r.name, ...(r.mobile ? { mobile: r.mobile } : {}), assignment });
          userId = user.id;
          invites.push({ userId: user.id as string, email: r.email, token });
        } else {
          if (await this.isStudentOnly(tx, userId, institutionId)) throw invalid(`${r.email} belongs to a student`);
          if (assignment && !accounts.get(r.email)!.roleKeys.includes(`${assignment.roleId}:${scopeId}`)) await this.iam.assignIn(tx, access, { ...assignment, userId });
        }
        const id = await this.insertStaff(tx, access, ctx.target.groupId, userId, { ...r.staff, institutionId });
        if (r.qualification) {
          const q = r.qualification;
          await tx.query(
            `insert into hrm.qualifications (group_id, institution_id, staff_id, level, degree, subject, awarded_by, year, grade, created_by, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
            [ctx.target.groupId, institutionId, id, q.level, q.degree, q.subject, q.awardedBy, q.year, q.grade, access.user.id],
          );
        }
        out.push(id);
      }
      await after(tx, out);
      return out;
    });
    for (const i of invites) await this.iam.sendInvite(i.userId, i.email, i.token);
    return ids;
  }

  getStaff(access: AccessContext, id: string, leaveYear?: number) {
    return this.db.tx(access, (tx) => this.staffDetail(tx, access, id, leaveYear));
  }

  updateStaff(access: AccessContext, id: string, version: number, input: z.infer<typeof staffUpdate>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.staff(tx, access, id);
      access.assert('hrm.staff.manage', target(s));
      const map: Record<string, string> = {
        employeeCode: 'employee_code', departmentId: 'department_id', category: 'category', employment: 'employment', designation: 'designation',
        joinedOn: 'joined_on', approvalRef: 'approval_ref', expectedWeeklyHours: 'expected_weekly_hours', priorExperienceMonths: 'prior_experience_months',
      };
      await this.patch(tx, 'hrm.staff', id, version, map, input, access.user.id).catch((e) => {
        if ((e as { code?: string }).code === '23505') throw conflict('Another staff member has this employee code');
        throw e;
      });
      return this.staffDetail(tx, access, id);
    });
  }

  relieve(access: AccessContext, id: string, version: number, input: z.infer<typeof relievePost>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.staff(tx, access, id);
      access.assert('hrm.staff.manage', target(s));
      if (s.status === 'relieved') throw conflict('This staff member has already been relieved');
      if (input.relievedOn < (s.joinedOn as string)) throw invalid('The relieving date is before the joining date');
      const r = await tx.query(
        `update hrm.staff set status = 'relieved', relieved_on = $3, relieve_reason = $4, updated_by = $5 where id = $1 and version = $2`,
        [id, version, input.relievedOn, input.reason, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      // Approved leave after the relieving date is cancelled.
      await tx.query(`select hrm.cancel_leave(id, version, 'Relieved on ' || $2) from hrm.leave_requests where staff_id = $1 and status = 'approved' and from_date > $3::date`, [
        id, input.relievedOn, input.relievedOn,
      ]);
      return this.staffDetail(tx, access, id);
    });
  }

  // ------------------------------------------------------------ records (qualifications, research, development)

  addRecord(access: AccessContext, staffId: string, kind: RecordKind, body: unknown, self: boolean) {
    const input = this.parseRecord(kind, body, false);
    return this.db.tx(access, async (tx) => {
      const s = self ? await this.ownStaff(tx, access, staffId) : await this.staff(tx, access, staffId);
      if (!self) access.assert('hrm.staff.manage', target(s));
      const cols = Object.keys(input).map((k) => (RECORDS[kind].columns as Record<string, string>)[k]);
      const vals = Object.values(input);
      const { rows } = await tx.query(
        `insert into ${RECORDS[kind].table} (group_id, institution_id, staff_id, ${cols.join(', ')}, verified_at, verified_by, created_by, updated_by)
         values ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(', ')}, ${self ? 'null, null' : `now(), $${cols.length + 4}`}, $${cols.length + 4}, $${cols.length + 4})
         returning id`,
        [s.groupId, s.institutionId, staffId, ...vals, access.user.id],
      );
      return this.record(tx, kind, rows[0].id);
    });
  }

  updateRecord(access: AccessContext, kind: RecordKind, id: string, version: number, body: unknown, self: boolean) {
    const input = this.parseRecord(kind, body, true);
    return this.db.tx(access, async (tx) => {
      const rec = await this.recordOwner(tx, access, kind, id, self);
      const merged = { ...rec, ...input } as Row;
      // Re-check the whole record, so a partial change cannot break a rule across fields.
      this.parseRecord(kind, Object.fromEntries(Object.keys(RECORDS[kind].columns).map((k) => [k, merged[k]])), false);
      await this.patch(tx, RECORDS[kind].table, id, version, RECORDS[kind].columns as Record<string, string>, input, access.user.id);
      return this.record(tx, kind, id);
    });
  }

  removeRecord(access: AccessContext, kind: RecordKind, id: string, version: number, self: boolean) {
    return this.db.tx(access, async (tx) => {
      const rec = await this.recordOwner(tx, access, kind, id, self);
      if (self && rec.verifiedAt) throw conflict('A verified entry can only be removed by HR');
      const r = await tx.query(`delete from ${RECORDS[kind].table} where id = $1 and version = $2 returning file_storage_key as key`, [id, version]);
      if (!r.rowCount) throw precondition();
      return r.rows[0].key as string | null;
    }).then((key) => this.discard(key));
  }

  /** Attaches a certificate or other evidence to an entry, replacing any before; a verified entry needs verifying again. */
  async attachRecordFile(access: AccessContext, kind: RecordKind, id: string, version: number, content: unknown, rawName: string | undefined, self: boolean) {
    const f = checkDocument(content, rawName);
    const key = await this.store.put(f.content);
    let old: string | null = null;
    try {
      const out = await this.db.tx(access, async (tx) => {
        await this.recordOwner(tx, access, kind, id, self);
        const r = await tx.query(
          `update ${RECORDS[kind].table} x set file_name = $3, file_kind = $4, file_media_type = $5, file_size = $6, file_sha256 = $7, file_storage_key = $8,
                  file_uploaded_at = now(), updated_by = $9
            from (select file_storage_key as old from ${RECORDS[kind].table} where id = $1) o
            where x.id = $1 and x.version = $2 returning o.old`,
          [id, version, f.name, f.kind, f.mediaType, f.size, f.sha, key, access.user.id],
        );
        if (!r.rowCount) throw precondition();
        old = r.rows[0].old;
        return this.record(tx, kind, id);
      });
      await this.discard(old);
      return out;
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  recordFile(access: AccessContext, kind: RecordKind, id: string, self: boolean) {
    return this.db.tx(access, async (tx) => {
      await this.recordOwner(tx, access, kind, id, self, true);
      const r = (await tx.query(`select file_storage_key as key, file_media_type as "mediaType", file_name as name from ${RECORDS[kind].table} where id = $1`, [id])).rows[0];
      if (!r?.key) throw notFound('File');
      return { name: r.name as string, mediaType: r.mediaType as string, content: await this.store.read(r.key) };
    });
  }

  /** Attaches a document (such as a medical certificate) to pending or approved leave: the staff member's own, or by HR. */
  async attachLeaveFile(access: AccessContext, id: string, content: unknown, rawName: string | undefined, self: boolean) {
    const f = checkDocument(content, rawName);
    const key = await this.store.put(f.content);
    let old: string | null = null;
    try {
      const out = await this.run(access, 'Leave request', async (tx) => {
        if (!self) {
          const r = await this.leave(tx, id);
          if (!this.canSeeLeave(access, r)) throw notFound('Leave request');
          access.assert('hrm.staff.manage', target(r));
        }
        old = (await tx.query('select hrm.attach_leave_file($1, $2, $3, $4, $5, $6, $7, $8) as old', [id, self, f.name, f.kind, f.mediaType, f.size, f.sha, key])).rows[0].old;
        const r = await this.leave(tx, id);
        delete r.userId;
        return r;
      });
      await this.discard(old);
      return out;
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  leaveFile(access: AccessContext, id: string, self: boolean) {
    return this.db.tx(access, async (tx) => {
      const f = (await tx.query('select storage_key as key, media_type as "mediaType", name, staff_user as "staffUser" from hrm.leave_file($1)', [id])).rows[0];
      if (!f) throw notFound('File');
      if (self) {
        if (f.staffUser !== access.user.id) throw notFound('File');
      } else {
        const r = await this.leave(tx, id);
        if (!this.canSeeLeave(access, r)) throw notFound('File');
      }
      return { name: f.name as string, mediaType: f.mediaType as string, content: await this.store.read(f.key) };
    });
  }

  private async discard(key: string | null) {
    if (key) await this.store.discard(key).catch(() => undefined);
  }

  verifyRecord(access: AccessContext, kind: RecordKind, id: string, version: number, verified: boolean) {
    return this.db.tx(access, async (tx) => {
      await this.recordOwner(tx, access, kind, id, false);
      const r = await tx.query(
        `update ${RECORDS[kind].table} set verified_at = case when $3 then now() end, verified_by = case when $3 then $4::uuid end, updated_by = $4
          where id = $1 and version = $2`,
        [id, version, verified, access.user.id],
      );
      if (!r.rowCount) throw precondition();
      return this.record(tx, kind, id);
    });
  }

  // ------------------------------------------------------------ leave types and balances

  listLeaveTypes(access: AccessContext, institutionId?: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${LEAVE_TYPE} where ($1::uuid is null or t.institution_id = $1) order by t.active desc, t.code`, [institutionId ?? null]);
      return { data: rows.filter((r) => this.anyHr(access, r)) };
    });
  }

  createLeaveType(access: AccessContext, input: z.infer<typeof leaveTypeFields>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('hrm.staff.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into hrm.leave_types (group_id, institution_id, code, name, annual_quota, half_day_allowed, max_days_at_once, min_notice_days, for_category,
                                      carry_forward, carry_forward_max, prorate_joiners, document_after_days, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) returning id`,
        [groupId, input.institutionId, input.code, input.name, input.annualQuota, input.halfDayAllowed, input.maxDaysAtOnce, input.minNoticeDays, input.forCategory,
          input.carryForward, input.carryForwardMax, input.prorateJoiners, input.documentAfterDays, access.user.id],
      ).catch((e) => {
        if ((e as { code?: string }).code === '23505') throw conflict(`There is already a leave type ${input.code}`);
        throw e;
      });
      return (await tx.query(`${LEAVE_TYPE} where t.id = $1`, [rows[0].id])).rows[0];
    });
  }

  updateLeaveType(access: AccessContext, id: string, version: number, input: z.infer<typeof leaveTypeUpdate>) {
    return this.db.tx(access, async (tx) => {
      const t = (await tx.query(`${LEAVE_TYPE} where t.id = $1`, [id])).rows[0];
      if (!t || !this.anyHr(access, t)) throw notFound('Leave type');
      access.assert('hrm.staff.manage', target(t));
      const map = {
        name: 'name', annualQuota: 'annual_quota', halfDayAllowed: 'half_day_allowed', maxDaysAtOnce: 'max_days_at_once', minNoticeDays: 'min_notice_days',
        forCategory: 'for_category', carryForward: 'carry_forward', carryForwardMax: 'carry_forward_max', prorateJoiners: 'prorate_joiners', documentAfterDays: 'document_after_days', active: 'active',
      };
      if (input.carryForward !== undefined || input.carryForwardMax !== undefined) {
        const mode = input.carryForward ?? t.carryForward;
        const max = input.carryForwardMax !== undefined ? input.carryForwardMax : t.carryForwardMax;
        if ((mode === 'limit') !== (max !== null)) throw invalid('A limit goes with carrying forward up to a limit');
      }
      await this.patch(tx, 'hrm.leave_types', id, version, map, input, access.user.id);
      return (await tx.query(`${LEAVE_TYPE} where t.id = $1`, [id])).rows[0];
    });
  }

  /** What would carry forward from a leave year, and whether it is closed. */
  yearEnd(access: AccessContext, institutionId: string, leaveYear: number) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      access.assert('hrm.staff.manage', { groupId, institutionId });
      const closed = (
        await tx.query(
          `select c.closed_at as "closedAt", u.display_name as "closedBy", c.entries, c.days::float8 as days
             from hrm.leave_year_closes c left join iam.users u on u.id = c.closed_by where c.institution_id = $1 and c.leave_year = $2`,
          [institutionId, leaveYear],
        )
      ).rows[0] ?? null;
      const ends = (await tx.query(`select (hrm.year_start($1, $2) + interval '1 year' - interval '1 day')::date::text as e, app.today($1)::text as t`, [institutionId, leaveYear])).rows[0];
      const rows = (
        await tx.query(
          `select staff_id as "staffId", name, employee_code as "employeeCode", leave_type_id as "leaveTypeId", code, available::float8 as available, carry::float8 as carry
             from hrm.carry_forward_preview($1, $2)`,
          [institutionId, leaveYear],
        )
      ).rows;
      return { leaveYear, endsOn: ends.e, ended: ends.t > ends.e, closed, data: rows, totalDays: rows.reduce((x: number, r: { carry: number }) => x + r.carry, 0) };
    });
  }

  closeYear(access: AccessContext, institutionId: string, leaveYear: number) {
    return this.db.tx(
      access,
      async (tx) => {
        const groupId = await this.groupOf(tx, institutionId);
        access.assert('hrm.staff.manage', { groupId, institutionId });
        try {
          const n = (await tx.query('select hrm.close_leave_year($1, $2) as n', [institutionId, leaveYear])).rows[0].n as number;
          return { leaveYear, entries: n };
        } catch (e) {
          const code = (e as { code?: string }).code;
          const msg = (e as Error).message ?? '';
          if (code === '55000') throw conflict(msg.charAt(0).toUpperCase() + msg.slice(1));
          throw e;
        }
      },
      { reason: `Leave year ${leaveYear} closed` },
    );
  }

  addAdjustment(access: AccessContext, input: z.infer<typeof adjustmentPost>) {
    return this.db.tx(access, async (tx) => {
      const s = await this.staff(tx, access, input.staffId);
      access.assert('hrm.staff.manage', target(s));
      await tx.query(
        'insert into hrm.leave_adjustments (group_id, institution_id, staff_id, leave_type_id, leave_year, days, reason) values ($1, $2, $3, $4, $5, $6, $7)',
        [s.groupId, s.institutionId, s.id, input.leaveTypeId, input.leaveYear, input.days, input.reason],
      );
      return { balances: await this.balances(tx, s, input.leaveYear) };
    }).catch((e) => this.mapRun(e, 'Leave type'));
  }

  // ------------------------------------------------------------ leave requests

  listLeave(access: AccessContext, q: z.infer<typeof leaveQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${LEAVE} where ($1::uuid is null or r.institution_id = $1) and ($2::uuid is null or s.department_id = $2) and ($3::uuid is null or r.staff_id = $3)
           and ($4::hrm.leave_status is null or r.status = $4)
         order by case when r.status = 'pending' then 0 else 1 end, r.from_date desc limit 500`,
        [q.institutionId ?? null, q.departmentId ?? null, q.staffId ?? null, q.status ?? null],
      );
      const data = rows.filter((r) => this.canSeeLeave(access, r));
      for (const r of data) {
        r.canDecide = r.userId !== access.user.id && access.has('hrm.leave.approve', target(r)) && r.workflowStatus !== 'in_progress';
        if (r.status === 'pending') {
          r.available = (await tx.query('select available::float8 as a from hrm.balance($1, $2, $3)', [r.staffId, r.leaveTypeId, r.leaveYear])).rows[0]?.a ?? null;
        }
        delete r.userId;
      }
      return { data };
    });
  }

  applyOnBehalf(access: AccessContext, input: z.infer<typeof leaveOnBehalf>) {
    return this.run(access, 'Staff member', async (tx) => {
      const s = await this.staff(tx, access, input.staffId);
      access.assert('hrm.staff.manage', target(s));
      const id = (
        await tx.query('select hrm.request_leave($1, $2, $3, $4, $5, $6, false) as id', [s.id, input.leaveTypeId, input.fromDate, input.toDate, input.half, input.reason])
      ).rows[0].id;
      return this.leave(tx, id);
    });
  }

  decideLeave(access: AccessContext, id: string, version: number, input: z.infer<typeof decision>) {
    return this.run(access, 'Leave request', async (tx) => {
      const r = await this.leave(tx, id);
      if (!this.canSeeLeave(access, r)) throw notFound('Leave request');
      access.assert('hrm.leave.approve', target(r));
      const ok = (await tx.query('select hrm.decide_leave($1, $2, $3, $4) as ok', [id, version, input.approve, input.note])).rows[0].ok;
      if (!ok) throw precondition();
      return this.leave(tx, id);
    });
  }

  cancelLeave(access: AccessContext, id: string, version: number, reason: string) {
    return this.run(access, 'Leave request', async (tx) => {
      const r = await this.leave(tx, id);
      if (!this.canSeeLeave(access, r)) throw notFound('Leave request');
      if (!access.has('hrm.leave.approve', target(r)) && !access.has('hrm.staff.manage', target(r))) throw forbidden('Missing permission hrm.leave.approve');
      const ok = (await tx.query('select hrm.cancel_leave($1, $2, $3) as ok', [id, version, reason])).rows[0].ok;
      if (!ok) throw precondition();
      return this.leave(tx, id);
    });
  }

  // ------------------------------------------------------------ workload

  workload(access: AccessContext, q: z.infer<typeof workloadQuery>) {
    if (q.to < q.from) throw invalid('The end date is before the start date');
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      if (!access.hasInInstitution('hrm.report.view', groupId, q.institutionId)) throw forbidden('Missing permission hrm.report.view');
      const weeks = (Date.parse(q.to) - Date.parse(q.from)) / 86400000 / 7 + 1 / 7;
      const { rows } = await tx.query(
        `with st as (
           select s.id, s.group_id, s.institution_id, s.department_id, s.user_id, s.employee_code::text as code, u.display_name as name, d.name as dept,
                  s.designation, s.expected_weekly_hours
             from hrm.staff s join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
            where s.institution_id = $1 and s.category = 'teaching' and s.status = 'active' and ($4::uuid is null or s.department_id = $4))
         select st.id as "staffId", st.group_id as "groupId", st.institution_id as "institutionId", st.department_id as "departmentId", st.code as "employeeCode",
                st.name, st.dept as "departmentName", st.designation, st.expected_weekly_hours::float8 as "expectedWeeklyHours",
                coalesce((select sum(extract(epoch from sl.end_time - sl.start_time)) / 3600 from tt.slots sl
                            join tt.teaching_assignments a on a.id = sl.assignment_id and a.status = 'active'
                            join acad.academic_terms t on t.id = a.term_id
                           where a.faculty_user_id = st.user_id and a.institution_id = $1 and t.start_date <= $3 and t.end_date >= $2), 0)::float8 as "timetableHours",
                (select count(*) from tt.lectures l where l.faculty_user_id = st.user_id and l.institution_id = $1 and l.lecture_date between $2 and $3
                    and l.status = 'completed')::int as "lecturesTaken",
                coalesce((select sum(extract(epoch from l.end_time - l.start_time)) / 3600 from tt.lectures l where l.faculty_user_id = st.user_id
                            and l.institution_id = $1 and l.lecture_date between $2 and $3 and l.status = 'completed'), 0)::float8 as "hoursTaught",
                (select count(*) from tt.lectures l where l.faculty_user_id = st.user_id and l.scheduled_faculty_user_id <> st.user_id and l.institution_id = $1
                    and l.lecture_date between $2 and $3 and l.status = 'completed')::int as substitutions,
                (select count(*) from tt.lectures l where l.scheduled_faculty_user_id = st.user_id and l.institution_id = $1 and l.lecture_date between $2 and $3
                    and l.status = 'cancelled')::int as cancelled,
                (select count(*) from tt.lectures l where l.faculty_user_id = st.user_id and l.institution_id = $1 and l.lecture_date between $2 and least($3, app.today($1))
                    and l.status = 'scheduled')::int as "notMarked",
                coalesce((select sum(hrm.leave_days($1, greatest(r.from_date, $2), least(r.to_date, $3), r.half)) from hrm.leave_requests r
                           where r.staff_id = st.id and r.status = 'approved' and r.from_date <= $3 and r.to_date >= $2), 0)::float8 as "leaveDays"
           from st order by st.dept nulls last, st.name`,
        [q.institutionId, q.from, q.to, q.departmentId ?? null],
      );
      const data = rows
        .filter((r) => access.has('hrm.report.view', target(r)))
        .map((r) => {
          const perWeek = Math.round((r.hoursTaught / weeks) * 10) / 10;
          const flag = r.expectedWeeklyHours === null ? null : r.timetableHours < r.expectedWeeklyHours ? 'under' : r.timetableHours > r.expectedWeeklyHours ? 'over' : 'ok';
          return { ...r, hoursTaughtPerWeek: perWeek, flag };
        });
      return { ...q, weeks: Math.round(weeks * 10) / 10, data };
    });
  }

  // ------------------------------------------------------------ appraisal cycles

  listCycles(access: AccessContext, institutionId?: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${CYCLE.replace('from hrm.appraisal_cycles c', `, (select count(*) from hrm.appraisals a where a.cycle_id = c.id and a.status <> 'draft')::int as submitted,
                (select count(*) from hrm.appraisals a where a.cycle_id = c.id and a.status in ('reviewed', 'acknowledged'))::int as reviewed
           from hrm.appraisal_cycles c`)} where ($1::uuid is null or c.institution_id = $1) order by c.period_to desc, c.title`,
        [institutionId ?? null],
      );
      return { data: rows.filter((r) => this.canSeeCycles(access, r)) };
    });
  }

  createCycle(access: AccessContext, input: z.infer<typeof cycleCreate>) {
    this.checkCycle(input);
    return this.run(access, 'Institution', async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('hrm.staff.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into hrm.appraisal_cycles (group_id, institution_id, title, period_from, period_to, criteria, for_category, self_due, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) returning id`,
        [groupId, input.institutionId, input.title, input.periodFrom, input.periodTo, JSON.stringify(input.criteria), input.forCategory, input.selfDue, access.user.id],
      );
      return this.cycleDetail(tx, access, rows[0].id);
    });
  }

  getCycle(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.cycleDetail(tx, access, id));
  }

  updateCycle(access: AccessContext, id: string, version: number, input: z.infer<typeof cycleUpdate>) {
    return this.run(access, 'Appraisal cycle', async (tx) => {
      const c = await this.cycle(tx, access, id);
      access.assert('hrm.staff.manage', target(c));
      this.checkCycle({ ...c, ...input } as unknown as z.infer<typeof cycleCreate>);
      const map = { title: 'title', periodFrom: 'period_from', periodTo: 'period_to', criteria: 'criteria', forCategory: 'for_category', selfDue: 'self_due' };
      const body = input.criteria ? { ...input, criteria: JSON.stringify(input.criteria) } : input;
      await this.patch(tx, 'hrm.appraisal_cycles', id, version, map, body, access.user.id);
      return this.cycleDetail(tx, access, id);
    });
  }

  removeCycle(access: AccessContext, id: string, version: number) {
    return this.run(access, 'Appraisal cycle', async (tx) => {
      const c = await this.cycle(tx, access, id);
      access.assert('hrm.staff.manage', target(c));
      const r = await tx.query('delete from hrm.appraisal_cycles where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  setCycleStatus(access: AccessContext, id: string, version: number, status: 'open' | 'closed') {
    return this.run(access, 'Appraisal cycle', async (tx) => {
      const c = await this.cycle(tx, access, id);
      access.assert('hrm.staff.manage', target(c));
      const r = await tx.query('update hrm.appraisal_cycles set status = $3, updated_by = $4 where id = $1 and version = $2', [id, version, status, access.user.id]);
      if (!r.rowCount) throw precondition();
      return this.cycleDetail(tx, access, id);
    });
  }

  getAppraisal(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.appraisal(tx, id);
      if (!a || a.status === 'draft' || !this.canSeeAppraisal(access, a)) throw notFound('Appraisal');
      return this.appraisalDetail(tx, access, a);
    });
  }

  reviewAppraisal(access: AccessContext, id: string, version: number, input: z.infer<typeof review>) {
    return this.run(access, 'Appraisal', async (tx) => {
      const a = await this.appraisal(tx, id);
      if (!a || a.status === 'draft' || !this.canSeeAppraisal(access, a)) throw notFound('Appraisal');
      access.assert('hrm.appraisal.review', target(a));
      const ok = (await tx.query('select hrm.review_appraisal($1, $2, $3, $4) as ok', [id, version, JSON.stringify(input.scores), input.note])).rows[0].ok;
      if (!ok) throw precondition();
      return this.appraisalDetail(tx, access, (await this.appraisal(tx, id))!);
    });
  }

  // ------------------------------------------------------------ report

  report(access: AccessContext, q: z.infer<typeof reportQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      if (!access.hasInInstitution('hrm.report.view', groupId, q.institutionId)) throw forbidden('Missing permission hrm.report.view');
      const now = new Date().getFullYear();
      const fromYear = q.fromYear ?? now - 4;
      const toYear = q.toYear ?? now;
      if (toYear < fromYear) throw invalid('The end year is before the start year');
      const p = [q.institutionId];
      const staff = (
        await tx.query(
          `select s.category, s.employment, count(*)::int as n from hrm.staff s where s.institution_id = $1 and s.status = 'active' group by 1, 2 order by 1, 2`,
          p,
        )
      ).rows;
      const [teaching] = (
        await tx.query(
          `select count(*)::int as total,
                  count(*) filter (where exists (select 1 from hrm.qualifications x where x.staff_id = s.id and x.level = 'doctorate'))::int as doctorates,
                  count(*) filter (where exists (select 1 from hrm.qualifications x where x.staff_id = s.id and x.level = 'eligibility_test'))::int as "eligibilityTests",
                  count(*) filter (where s.employment = 'permanent')::int as permanent,
                  coalesce(round(avg((app.today(s.institution_id) - s.joined_on) / 365.25 + s.prior_experience_months / 12.0), 1), 0)::float8 as "averageExperienceYears"
             from hrm.staff s where s.institution_id = $1 and s.status = 'active' and s.category = 'teaching'`,
          p,
        )
      ).rows;
      const byDesignation = (
        await tx.query(`select designation, count(*)::int as n from hrm.staff where institution_id = $1 and status = 'active' group by 1 order by 2 desc, 1`, p)
      ).rows;
      const research = (
        await tx.query(
          `select x.year, x.kind, count(*)::int as n, count(*) filter (where 'scopus' = any (x.indexing))::int as scopus,
                  count(*) filter (where 'web_of_science' = any (x.indexing))::int as "webOfScience", count(*) filter (where 'ugc_care' = any (x.indexing))::int as "ugcCare",
                  coalesce(sum(x.amount), 0)::float8 as amount
             from hrm.research x join hrm.staff s on s.id = x.staff_id
            where s.institution_id = $1 and x.year between $2 and $3 and x.verified_at is not null group by 1, 2 order by 1 desc, 2`,
          [q.institutionId, fromYear, toYear],
        )
      ).rows;
      const development = (
        await tx.query(
          `select extract(year from x.start_date)::int as year, x.kind, count(*)::int as n, count(distinct x.staff_id)::int as staff, sum(x.days)::int as days
             from hrm.development x join hrm.staff s on s.id = x.staff_id
            where s.institution_id = $1 and extract(year from x.start_date) between $2 and $3 and x.verified_at is not null group by 1, 2 order by 1 desc, 2`,
          [q.institutionId, fromYear, toYear],
        )
      ).rows;
      const leaveYear = (await tx.query('select hrm.leave_year($1, hrm.today($1)) as y', p)).rows[0].y;
      const leave = (
        await tx.query(
          `select t.code::text as code, t.name, count(r.id)::int as requests, coalesce(sum(r.days), 0)::float8 as days
             from hrm.leave_types t left join hrm.leave_requests r on r.leave_type_id = t.id and r.status = 'approved' and r.leave_year = $2
            where t.institution_id = $1 group by t.id, t.code, t.name order by t.code`,
          [q.institutionId, leaveYear],
        )
      ).rows;
      return { institutionId: q.institutionId, fromYear, toYear, leaveYear, staff, teaching, byDesignation, research, development, leave };
    });
  }

  // ------------------------------------------------------------ the staff member's own HR

  mine(access: AccessContext, leaveYear?: number) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${STAFF} where s.user_id = $1 order by s.status, i.name`, [access.user.id]);
      const data = [];
      for (const s of rows) data.push(await this.mineOne(tx, s, leaveYear));
      return { data };
    });
  }

  updateOwnProfile(access: AccessContext, staffId: string, version: number, input: z.infer<typeof selfProfile>) {
    return this.db.tx(access, async (tx) => {
      await this.ownStaff(tx, access, staffId);
      await this.patch(tx, 'hrm.staff', staffId, version, { specialisation: 'specialisation', bio: 'bio', orcid: 'orcid', scholarUrl: 'scholar_url' }, input, access.user.id);
      const s = (await tx.query(`${STAFF} where s.id = $1`, [staffId])).rows[0];
      return this.mineOne(tx, s);
    });
  }

  applyLeave(access: AccessContext, staffId: string, input: z.infer<typeof leaveApply>) {
    return this.run(access, 'Staff member', async (tx) => {
      const id = (
        await tx.query('select hrm.request_leave($1, $2, $3, $4, $5, $6, true) as id', [staffId, input.leaveTypeId, input.fromDate, input.toDate, input.half, input.reason])
      ).rows[0].id;
      return this.leave(tx, id);
    });
  }

  withdrawLeave(access: AccessContext, id: string) {
    return this.run(access, 'Leave request', async (tx) => {
      await tx.query('select hrm.withdraw_leave($1)', [id]);
      return this.leave(tx, id);
    });
  }

  saveOwnAppraisal(access: AccessContext, staffId: string, cycleId: string, input: z.infer<typeof selfAppraisal>) {
    return this.run(access, 'Appraisal', async (tx) => {
      const id = (await tx.query('select hrm.save_appraisal($1, $2, $3, $4, $5) as id', [cycleId, staffId, JSON.stringify(input.scores), input.note, input.submit])).rows[0].id;
      return this.appraisal(tx, id);
    });
  }

  acknowledgeAppraisal(access: AccessContext, id: string, comment: string) {
    return this.run(access, 'Appraisal', async (tx) => {
      await tx.query('select hrm.acknowledge_appraisal($1, $2)', [id, comment]);
      return this.appraisal(tx, id);
    });
  }

  // ------------------------------------------------------------ helpers

  private canViewStaff(access: AccessContext, r: Row) {
    const t = target(r);
    return access.has('hrm.staff.view', t) || access.has('hrm.staff.manage', t);
  }

  private canSeeLeave(access: AccessContext, r: Row) {
    const t = target(r);
    return access.has('hrm.leave.approve', t) || access.has('hrm.staff.view', t) || access.has('hrm.staff.manage', t);
  }

  private canSeeAppraisal(access: AccessContext, r: Row) {
    const t = target(r);
    return access.has('hrm.appraisal.review', t) || access.has('hrm.staff.manage', t);
  }

  private canSeeCycles(access: AccessContext, r: Row) {
    const g = r.groupId as string;
    const i = r.institutionId as string;
    return ['hrm.staff.manage', 'hrm.appraisal.review', 'hrm.staff.view'].some((p) => access.hasInInstitution(p, g, i));
  }

  /** Anyone who works with HR records at the institution, including department heads. */
  private anyHr(access: AccessContext, r: Row) {
    const g = r.groupId as string;
    const i = r.institutionId as string;
    return ['hrm.staff.view', 'hrm.staff.manage', 'hrm.leave.approve', 'hrm.report.view'].some((p) => access.hasInInstitution(p, g, i));
  }

  private async staff(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${STAFF} where s.id = $1`, [id])).rows[0];
    if (!r || !this.canViewStaff(access, r)) throw notFound('Staff member');
    return r as Row & { id: string; version: number; groupId: string; institutionId: string };
  }

  private async ownStaff(tx: Tx, access: AccessContext, id: string) {
    const r = (await tx.query(`${STAFF} where s.id = $1 and s.user_id = $2`, [id, access.user.id])).rows[0];
    if (!r) throw notFound('Staff member');
    if (r.status !== 'active') throw conflict('Your profile here is closed');
    return r as Row & { id: string; version: number; groupId: string; institutionId: string };
  }

  private async staffDetail(tx: Tx, access: AccessContext, id: string, year?: number) {
    const s = await this.staff(tx, access, id);
    const leaveYear = year ?? (await tx.query('select hrm.leave_year($1, hrm.today($1)) as y', [s.institutionId])).rows[0].y;
    return {
      ...s,
      ...(await this.records(tx, id)),
      leaveYear,
      balances: await this.balances(tx, s, leaveYear),
      adjustments: (
        await tx.query(
          `select a.id, t.code::text as "typeCode", a.leave_year as "leaveYear", a.days::float8 as days, a.reason, a.created_at as "createdAt", u.display_name as "createdBy"
             from hrm.leave_adjustments a join hrm.leave_types t on t.id = a.leave_type_id left join iam.users u on u.id = a.created_by
            where a.staff_id = $1 order by a.created_at desc limit 50`,
          [id],
        )
      ).rows,
      leave: (await tx.query(`${LEAVE} where r.staff_id = $1 order by r.from_date desc limit 50`, [id])).rows.map(({ userId: _u, ...r }) => r),
      canManage: access.has('hrm.staff.manage', target(s)),
    };
  }

  private async records(tx: Tx, staffId: string) {
    const out: Record<string, Row[]> = {};
    for (const k of Object.keys(RECORDS) as RecordKind[]) {
      out[k] = (await tx.query(`${recordSql(k)} where x.staff_id = $1 order by ${RECORDS[k].order.replace(/(^|, )/g, '$1x.')}`, [staffId])).rows;
    }
    return out as { qualifications: Row[]; research: Row[]; development: Row[] };
  }

  private async record(tx: Tx, kind: RecordKind, id: string) {
    return (await tx.query(`${recordSql(kind)} where x.id = $1`, [id])).rows[0];
  }

  /** The record with its staff member, checked: own (unverified edits allowed) or HR. */
  private async recordOwner(tx: Tx, access: AccessContext, kind: RecordKind, id: string, self: boolean, read = false) {
    const rec = await this.record(tx, kind, id);
    if (!rec) throw notFound(RECORDS[kind].label);
    if (self && read) {
      if (!(await tx.query('select 1 from hrm.staff where id = $1 and user_id = $2', [rec.staffId, access.user.id])).rowCount) throw notFound(RECORDS[kind].label);
    } else if (self) await this.ownStaff(tx, access, rec.staffId);
    else {
      const s = await this.staff(tx, access, rec.staffId).catch(() => {
        throw notFound(RECORDS[kind].label);
      });
      if (!read) access.assert('hrm.staff.manage', target(s));
    }
    return rec as Row;
  }

  private parseRecord(kind: RecordKind, body: unknown, partial: boolean): Row {
    const schema: z.ZodType = partial ? updateOf(RECORDS[kind].schema as unknown as z.ZodObject) : RECORDS[kind].schema;
    const r = schema.safeParse(body);
    if (!r.success) {
      throw new Problem(
        422,
        'validation',
        'Validation failed',
        r.error.issues[0]?.message ?? 'One or more fields are invalid',
        r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    const out = r.data as Row;
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  }

  private async balances(tx: Tx, s: Row, leaveYear: number) {
    return (
      await tx.query(
        `select t.id as "leaveTypeId", t.code::text as code, t.name, t.active, t.half_day_allowed as "halfDayAllowed", t.min_notice_days as "minNoticeDays",
                b.quota::float8 as quota, b.adjusted::float8 as adjusted, b.taken::float8 as taken, b.pending::float8 as pending, b.available::float8 as available
           from hrm.leave_types t, lateral hrm.balance($1, t.id, $3) b
          where t.institution_id = $2 and (t.for_category is null or t.for_category = $4::hrm.staff_category)
            and (t.active or b.taken > 0 or b.pending > 0 or b.adjusted <> 0)
          order by t.code`,
        [s.id, s.institutionId, leaveYear, s.category],
      )
    ).rows;
  }

  private async leave(tx: Tx, id: string) {
    const r = (await tx.query(`${LEAVE} where r.id = $1`, [id])).rows[0];
    if (!r) throw notFound('Leave request');
    return r as Row & { version: number };
  }

  private async cycle(tx: Tx, access: AccessContext, id: string) {
    const c = (await tx.query(`${CYCLE} where c.id = $1`, [id])).rows[0];
    if (!c || !this.canSeeCycles(access, c)) throw notFound('Appraisal cycle');
    return c as Row & { version: number; criteria: { key: string; label: string; max: number }[] };
  }

  private async cycleDetail(tx: Tx, access: AccessContext, id: string) {
    const c = await this.cycle(tx, access, id);
    // Everyone the cycle covers, with their appraisal if they have started one.
    const { rows } = await tx.query(
      `select s.id as "staffId", s.group_id as "groupId", s.institution_id as "institutionId", s.department_id as "departmentId", u.display_name as "staffName",
              s.employee_code::text as "employeeCode", s.designation, d.name as "departmentName", a.id as "appraisalId", coalesce(a.status::text, 'not_started') as status,
              (select sum(v::numeric) from jsonb_each_text(a.self_scores) e(k, v))::float8 as "selfTotal",
              (select sum(v::numeric) from jsonb_each_text(a.review_scores) e(k, v))::float8 as "reviewTotal"
         from hrm.staff s join iam.users u on u.id = s.user_id left join org.departments d on d.id = s.department_id
         left join hrm.appraisals a on a.staff_id = s.id and a.cycle_id = $1
        where s.institution_id = $2 and ($3::hrm.staff_category is null or s.category = $3) and (s.status = 'active' or a.id is not null)
        order by d.name nulls last, u.display_name`,
      [id, c.institutionId, c.forCategory],
    );
    const staff = rows
      .filter((r) => this.canSeeAppraisal(access, r) || access.has('hrm.staff.view', target(r)))
      .map((r) => ({
        ...r,
        // A draft is the staff member's own until they submit it.
        appraisalId: r.status === 'draft' ? null : r.appraisalId,
        selfTotal: r.status === 'draft' ? null : r.selfTotal,
        canReview: r.status !== 'not_started' && r.status !== 'draft' && r.status !== 'acknowledged' && access.has('hrm.appraisal.review', target(r)),
      }));
    const maxTotal = c.criteria.reduce((t, k) => t + k.max, 0);
    return { ...c, maxTotal, staff, canManage: access.has('hrm.staff.manage', target(c)) };
  }

  private async appraisal(tx: Tx, id: string) {
    return (await tx.query(`${APPRAISAL} where a.id = $1`, [id])).rows[0] as (Row & { version: number; status: string; cycleId: string; staffId: string }) | undefined;
  }

  private async appraisalDetail(tx: Tx, access: AccessContext, a: Row & { cycleId: string; staffId: string; version: number }) {
    const c = (await tx.query(`${CYCLE} where c.id = $1`, [a.cycleId])).rows[0];
    const { userId, ...rest } = a;
    return {
      ...rest,
      cycle: c,
      facts: await this.facts(tx, a.staffId, c.periodFrom, c.periodTo),
      canReview: userId !== access.user.id && rest.status !== 'acknowledged' && access.has('hrm.appraisal.review', target(a)),
    };
  }

  /** What the records say about a staff member over a period, shown beside the appraisal. */
  private async facts(tx: Tx, staffId: string, from: string, to: string) {
    const [f] = (
      await tx.query(
        `select (select count(*) from hrm.research x where x.staff_id = s.id and x.year between extract(year from $2::date) and extract(year from $3::date))::int as research,
                (select count(*) from hrm.research x where x.staff_id = s.id and x.year between extract(year from $2::date) and extract(year from $3::date)
                    and x.indexing && array['scopus', 'web_of_science', 'ugc_care'])::int as "indexedResearch",
                (select count(*) from hrm.development x where x.staff_id = s.id and x.start_date between $2 and $3)::int as programmes,
                coalesce((select sum(x.days) from hrm.development x where x.staff_id = s.id and x.start_date between $2 and $3), 0)::int as "programmeDays",
                (select count(*) from tt.lectures l where l.faculty_user_id = s.user_id and l.institution_id = s.institution_id and l.status = 'completed'
                    and l.lecture_date between $2 and $3)::int as "lecturesTaken",
                coalesce((select sum(r.days) from hrm.leave_requests r where r.staff_id = s.id and r.status = 'approved' and r.from_date between $2 and $3), 0)::float8 as "leaveDays"
           from hrm.staff s where s.id = $1`,
        [staffId, from, to],
      )
    ).rows;
    return f;
  }

  private async mineOne(tx: Tx, s: Row, year?: number) {
    const leaveYear = year ?? (await tx.query('select hrm.leave_year($1, hrm.today($1)) as y', [s.institutionId])).rows[0].y;
    const settings = await this.settingsOf(tx, s.institutionId as string);
    const cycles = (
      await tx.query(
        `${CYCLE} where c.institution_id = $1 and c.status <> 'draft' and (c.for_category is null or c.for_category = $2::hrm.staff_category)
            and (c.status = 'open' or exists (select 1 from hrm.appraisals a where a.cycle_id = c.id and a.staff_id = $3))
          order by c.period_to desc`,
        [s.institutionId, s.category, s.id],
      )
    ).rows;
    const appraisals = [];
    for (const c of cycles) {
      const a = (await tx.query(`${APPRAISAL} where a.cycle_id = $1 and a.staff_id = $2`, [c.id, s.id])).rows[0] ?? null;
      appraisals.push({ cycle: c, appraisal: a ? (({ userId: _u, ...x }) => x)(a) : null, facts: await this.facts(tx, s.id as string, c.periodFrom, c.periodTo) });
    }
    const { userId: _u, ...profile } = s;
    return {
      ...profile,
      ...(await this.records(tx, s.id as string)),
      settings,
      leaveYear,
      balances: s.status === 'active' ? await this.balances(tx, s, leaveYear) : [],
      leave: (await tx.query(`${LEAVE} where r.staff_id = $1 order by r.from_date desc limit 50`, [s.id])).rows.map(({ userId: _x, ...r }) => r),
      appraisals,
    };
  }

  private async settingsOf(tx: Tx, institutionId: string) {
    const s = (
      await tx.query(
        `select h.version, h.leave_year_start_month as m, h.weekly_off as off, h.leave_workflow_id as wf, w.name as wfname
           from hrm.settings h left join wfl.workflows w on w.id = h.leave_workflow_id where h.institution_id = $1`,
        [institutionId],
      )
    ).rows[0];
    return {
      institutionId, version: s?.version ?? null, leaveYearStartMonth: s?.m ?? 1, weeklyOff: s?.off ?? [7], leaveWorkflowId: s?.wf ?? null,
      leaveWorkflowName: s?.wfname ?? null,
    };
  }

  private checkCycle(c: { periodFrom: string; periodTo: string; selfDue: string | null; criteria: { key: string }[] }) {
    if (c.periodTo <= c.periodFrom) throw invalid('The period must end after it starts');
    if (new Set(c.criteria.map((k) => k.key)).size !== c.criteria.length) throw invalid('Each criterion needs its own key');
  }

  private async isStudentOnly(tx: Tx, userId: string, institutionId: string) {
    const { rows } = await tx.query(
      `select bool_and(r.code in ('student', 'alumni')) as only from iam.user_role_assignments a join iam.roles r on r.id = a.role_id
        where a.user_id = $1 and a.revoked_at is null and (a.institution_id = $2 or a.institution_id is null)`,
      [userId, institutionId],
    );
    return rows[0]?.only === true;
  }

  /** Update the given fields of a versioned row. */
  private async patch(tx: Tx, table: string, id: string, version: number, map: Record<string, string>, input: Record<string, unknown>, userId: string) {
    const keys = Object.keys(input).filter((k) => map[k] && input[k] !== undefined);
    const sets = keys.map((k, i) => `${map[k]} = $${i + 3}`);
    const r = await tx.query(
      `update ${table} set ${[...sets, `updated_by = $${keys.length + 3}`].join(', ')} where id = $1 and version = $2`,
      [id, version, ...keys.map((k) => input[k]), userId],
    );
    if (!r.rowCount) throw precondition();
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private mapRun(e: unknown, what: string): never {
    const code = (e as { code?: string }).code;
    const msg = (e as Error).message ?? '';
    if (code === 'P0002') throw notFound(what);
    if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
    throw e;
  }

  private run<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') {
          const names: Record<string, string> = { staff: 'Staff member', leave: msg.startsWith('leave type') ? 'Leave type' : 'Leave request', appraisal: 'Appraisal' };
          throw notFound(names[msg.split(' ')[0]] ?? what);
        }
        if (code === '22023') throw invalid(msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
