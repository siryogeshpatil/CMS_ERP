import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import { uuid } from '../common/validation';
import { letterPdf, verifyUrl } from './letter-pdf';

const M = 'wfl.workflow.manage';
const V = 'wfl.request.view';
const SWEEP_EVERY_MS = 15 * 60 * 1000;

const step = z.strictObject({
  name: z.string().trim().min(2).max(80),
  roleId: uuid,
  scope: z.enum(['department', 'institution']),
  slaHours: z.number().int().min(1).max(2160),
  /** The step applies only to requests for at least this many rupees (fee relief); null for every request. */
  minAmount: z
    .number()
    .positive()
    .max(100_000_000)
    .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals')
    .nullable()
    .default(null),
  /** Once the step is overdue, holders of this role across the institution can decide it too. */
  escalateRoleId: uuid.nullable().default(null),
  /** The step applies only to leave of at least this many days; null for every request. */
  minDays: z
    .number()
    .min(0.5)
    .max(365)
    .refine((v) => Number.isInteger(v * 2), 'whole or half days')
    .nullable()
    .default(null),
  /** The step applies only to leave of these types; null for every request. */
  leaveTypeIds: z
    .array(uuid)
    .min(1)
    .max(20)
    .refine((v) => new Set(v).size === v.length, 'each leave type once')
    .nullable()
    .default(null),
  /** The step applies only to students of these reservation categories; null for every request. */
  categoryIds: z
    .array(uuid)
    .min(1)
    .max(20)
    .refine((v) => new Set(v).size === v.length, 'each category once')
    .nullable()
    .default(null),
  /** The step applies only to students of these programmes; null for every request. */
  programmeIds: z
    .array(uuid)
    .min(1)
    .max(50)
    .refine((v) => new Set(v).size === v.length, 'each programme once')
    .nullable()
    .default(null),
  /** The step applies only to students in these years of study; null for every request. */
  studyYears: z
    .array(z.number().int().min(1).max(10))
    .min(1)
    .max(10)
    .refine((v) => new Set(v).size === v.length, 'each year once')
    .nullable()
    .default(null),
})
  .refine((s) => s.minAmount === null || (s.minDays === null && s.leaveTypeIds === null), {
    path: ['minAmount'],
    message: 'a step applies either from an amount or to some leave, not both',
  })
  .refine((s) => s.categoryIds === null || (s.minDays === null && s.leaveTypeIds === null), {
    path: ['categoryIds'],
    message: 'a step applies either to some students’ categories or to some leave, not both',
  })
  .refine((s) => (s.programmeIds === null && s.studyYears === null) || (s.minDays === null && s.leaveTypeIds === null), {
    path: ['programmeIds'],
    message: 'a step applies either to some students’ programmes or years or to some leave, not both',
  });
/** A step with no condition applies to every request. */
const plain = (s: z.infer<typeof step>) =>
  s.minAmount === null && s.minDays === null && s.leaveTypeIds === null && s.categoryIds === null && s.programmeIds === null && s.studyYears === null;
const workflowBase = z.strictObject({
  name: z.string().trim().min(3).max(120),
  description: z.string().trim().max(1000).default(''),
  active: z.boolean().default(true),
  steps: z.array(step).min(1).max(10),
});
export const workflowFields = workflowBase.extend({ institutionId: uuid });
export const workflowUpdate = workflowBase;

/** Placeholders a letter template may use, filled from the requester's own records when it is issued. */
export const PLACEHOLDERS = ['name', 'institution', 'date', 'number', 'title', 'details', 'enrolment_no', 'programme', 'batch', 'employee_code', 'designation', 'department'];
const template = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .superRefine((v, ctx) => {
      for (const m of v.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
        if (!PLACEHOLDERS.includes(m[1])) ctx.addIssue({ code: 'custom', message: `unknown placeholder {{${m[1]}}}; use one of ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}` });
      }
    })
    .transform((v) => v.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, '{{$1}}'));
const typeBase = z
  .strictObject({
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(1000).default(''),
    workflowId: uuid,
    requesters: z.enum(['students', 'staff', 'everyone']),
    active: z.boolean().default(true),
    /** A certificate or letter issued when a request is approved; all three, or none. */
    letterTitle: template(3, 120).nullable().default(null),
    letterBody: template(10, 5000).nullable().default(null),
    signatory: z.string().trim().min(2).max(120).nullable().default(null),
  });
const letterComplete = (t: { letterTitle: string | null; letterBody: string | null; signatory: string | null }) =>
  (t.letterTitle === null) === (t.letterBody === null) && (t.letterBody === null) === (t.signatory === null);
const LETTER_MSG = { path: ['letterBody'], message: 'a letter needs a title, a body and who signs it, or none of them' };
export const typeFields = typeBase.extend({ institutionId: uuid }).refine(letterComplete, LETTER_MSG);
export const typeUpdate = typeBase.refine(letterComplete, LETTER_MSG);

export const requestFields = z.strictObject({
  requestTypeId: uuid,
  title: z.string().trim().min(3).max(200),
  details: z.string().trim().max(5000).default(''),
});
export const actFields = z.strictObject({
  action: z.enum(['approve', 'reject', 'comment', 'withdraw']),
  comment: z.string().trim().max(2000).optional(),
});
export const delegationFields = z
  .strictObject({
    institutionId: uuid,
    /** Whose steps are handed over; the signed-in user when left out. Setting it for someone else needs wfl.workflow.manage. */
    delegatorId: uuid.optional(),
    delegateId: uuid,
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    note: z.string().trim().max(500).default(''),
  })
  .refine((d) => d.endsOn >= d.startsOn, { path: ['endsOn'], message: 'must be on or after the start' });

export const requestQuery = z.object({
  institutionId: uuid,
  status: z.enum(['in_progress', 'approved', 'rejected', 'withdrawn']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
});

const WORKFLOW = `
  select w.id, w.version, w.institution_id as "institutionId", w.name, w.description, w.active,
         coalesce((select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'roleId', s.role_id, 'roleName', r.name, 'scope', s.scope, 'slaHours', s.sla_hours,
                                            'minAmount', s.min_amount::float8, 'escalateRoleId', s.escalate_role_id, 'escalateRoleName', er.name,
                                            'minDays', s.min_days::float8, 'leaveTypeIds', s.leave_type_ids,
                                            'leaveTypeNames', (select jsonb_agg(lt.name order by lt.name) from hrm.leave_types lt where lt.id = any (s.leave_type_ids)),
                                            'categoryIds', s.category_ids,
                                            'categoryNames', (select jsonb_agg(c.name order by c.name) from stu.reservation_categories c where c.id = any (s.category_ids)),
                                            'programmeIds', s.programme_ids,
                                            'programmeNames', (select jsonb_agg(p.name order by p.name) from acad.programmes p where p.id = any (s.programme_ids)),
                                            'studyYears', s.study_years)
                                 order by s.seq)
                     from wfl.steps s join iam.roles r on r.id = s.role_id left join iam.roles er on er.id = s.escalate_role_id
                    where s.workflow_id = w.id), '[]') as steps,
         (select count(*)::int from wfl.request_types t where t.workflow_id = w.id) as "requestTypes",
         (select count(*)::int from wfl.requests q join wfl.request_types t on t.id = q.request_type_id where t.workflow_id = w.id and q.status = 'in_progress') as "openRequests"
    from wfl.workflows w`;

const DELEGATION = `
  select d.id, d.version, d.institution_id as "institutionId", d.delegator_id as "delegatorId", fu.display_name as "delegatorName",
         d.delegate_id as "delegateId", tu.display_name as "delegateName", d.starts_on::text as "startsOn", d.ends_on::text as "endsOn", d.note,
         d.revoked_at as "revokedAt",
         case when d.revoked_at is not null then 'ended'
              when (now() at time zone i.timezone)::date > d.ends_on then 'over'
              when (now() at time zone i.timezone)::date < d.starts_on then 'upcoming'
              else 'active' end as status
    from wfl.delegations d join iam.users fu on fu.id = d.delegator_id join iam.users tu on tu.id = d.delegate_id
    join org.institutions i on i.id = d.institution_id`;

const TYPE = `
  select t.id, t.version, t.institution_id as "institutionId", t.name, t.description, t.workflow_id as "workflowId", w.name as "workflowName",
         t.requesters, t.active, t.letter_title as "letterTitle", t.letter_body as "letterBody", t.signatory
    from wfl.request_types t join wfl.workflows w on w.id = t.workflow_id`;

const REQUEST = `
  select q.id, q.version, q.institution_id as "institutionId", q.institution_name as "institutionName", q.request_type_id as "requestTypeId",
         q.type_name as "typeName", q.title, q.details, q.status, q.current_seq as "currentStep", q.step_count as "stepCount",
         q.current_step_name as "currentStepName", q.steps, q.due_at as "dueAt", q.overdue, q.decided_at as "decidedAt", q.created_at as "createdAt",
         q.requester_id as "requesterId", q.requester_name as "requesterName", q.department_name as "departmentName", q.subject, q.amount::float8 as amount
    from wfl.request_list q`;

/**
 * WFL-01: approval workflows (ordered steps decided by role holders within an SLA), the request
 * types that follow them, and requests moving through them with comments and history.
 */
@Injectable()
export class WorkflowService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Workflows');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`Deadline check failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Marks requests past their step's deadline and tells those who can act. */
  sweep(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select wfl.sweep() as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ workflows

  listWorkflows(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId, [M]);
      return { data: (await tx.query(`${WORKFLOW} where w.institution_id = $1 order by w.active desc, w.name`, [institutionId])).rows };
    });
  }

  /** Roles a step can be given to: the standard staff roles and the group's own. */
  roles(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, institutionId, [M]);
      const { rows } = await tx.query(
        `select id, code, name from iam.roles where (group_id is null or group_id = $1) and code not in ('student', 'alumni') order by name`,
        [t.groupId],
      );
      return { data: rows };
    });
  }

  createWorkflow(access: AccessContext, input: z.infer<typeof workflowFields>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId, [M]);
      const { rows } = await tx.query(
        `insert into wfl.workflows (group_id, institution_id, name, description, active, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6) returning id`,
        [t.groupId, input.institutionId, input.name, input.description, input.active, access.user.id],
      );
      await this.writeSteps(tx, rows[0].id, t, input.steps);
      return this.workflow(tx, rows[0].id);
    });
  }

  updateWorkflow(access: AccessContext, id: string, version: number, input: z.infer<typeof workflowUpdate>) {
    return this.run(access, async (tx) => {
      const cur = await this.workflow(tx, id);
      const t = await this.institution(tx, access, cur.institutionId, [M]);
      const u = await tx.query(`update wfl.workflows set name = $3, description = $4, active = $5, updated_by = $6 where id = $1 and version = $2`, [
        id,
        version,
        input.name,
        input.description,
        input.active,
        access.user.id,
      ]);
      if (!u.rowCount) throw precondition();
      if ((cur.requestTypes as number) > 0 && !input.steps.some(plain)) {
        throw invalid('Request types use this workflow, and their requests carry no amount and are not leave: keep at least one step with no condition');
      }
      // Requests already raised keep the steps they started with.
      await tx.query('delete from wfl.steps where workflow_id = $1', [id]);
      await this.writeSteps(tx, id, t, input.steps);
      return this.workflow(tx, id);
    });
  }

  private async writeSteps(tx: Tx, workflowId: string, t: Target & { groupId: string }, steps: z.infer<typeof step>[]) {
    for (const [i, s] of steps.entries()) {
      await tx.query(
        `insert into wfl.steps (group_id, institution_id, workflow_id, seq, name, role_id, scope, sla_hours, min_amount, escalate_role_id, min_days, leave_type_ids,
                                category_ids, programme_ids, study_years)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          t.groupId, t.institutionId, workflowId, i + 1, s.name, s.roleId, s.scope, s.slaHours,
          s.minAmount === null ? null : s.minAmount.toFixed(2), s.escalateRoleId, s.minDays, s.leaveTypeIds, s.categoryIds,
          s.programmeIds, s.studyYears,
        ],
      );
    }
  }

  // ------------------------------------------------------------ request types

  /** Requests raised from a type carry no amount, so its workflow needs a step that applies to every request. */
  private async checkTypeWorkflow(tx: Tx, workflowId: string) {
    const { rows } = await tx.query('select count(*) filter (where min_amount is null and min_days is null and leave_type_ids is null and category_ids is null and programme_ids is null and study_years is null)::int as plain, count(*)::int as n from wfl.steps where workflow_id = $1', [
      workflowId,
    ]);
    if (rows[0].n > 0 && rows[0].plain === 0) {
      throw invalid('Every step of this workflow applies only from an amount, to some leave or to some students’ categories, programmes or years: add a step that applies to every request of this type');
    }
  }

  listTypes(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId, [M]);
      return { data: (await tx.query(`${TYPE} where t.institution_id = $1 order by t.active desc, t.name`, [institutionId])).rows };
    });
  }

  createType(access: AccessContext, input: z.infer<typeof typeFields>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId, [M]);
      await this.checkTypeWorkflow(tx, input.workflowId);
      const { rows } = await tx.query(
        `insert into wfl.request_types (group_id, institution_id, name, description, workflow_id, requesters, active, letter_title, letter_body, signatory,
                                        created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $9, $10, $11, $8, $8) returning id`,
        [t.groupId, input.institutionId, input.name, input.description, input.workflowId, input.requesters, input.active, access.user.id,
          input.letterTitle, input.letterBody, input.signatory],
      );
      return this.type(tx, rows[0].id);
    });
  }

  updateType(access: AccessContext, id: string, version: number, input: z.infer<typeof typeUpdate>) {
    return this.run(access, async (tx) => {
      const cur = await this.type(tx, id);
      await this.institution(tx, access, cur.institutionId, [M]);
      await this.checkTypeWorkflow(tx, input.workflowId);
      const u = await tx.query(
        `update wfl.request_types set name = $3, description = $4, workflow_id = $5, requesters = $6, active = $7, updated_by = $8,
                letter_title = $9, letter_body = $10, signatory = $11
          where id = $1 and version = $2`,
        [id, version, input.name, input.description, input.workflowId, input.requesters, input.active, access.user.id, input.letterTitle, input.letterBody, input.signatory],
      );
      if (!u.rowCount) throw precondition();
      return this.type(tx, id);
    });
  }

  // ------------------------------------------------------------ requests

  available(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({
      data: (
        await tx.query(
          'select id, institution_id as "institutionId", institution_name as "institutionName", name, description, steps from wfl.available_types()',
        )
      ).rows,
    }));
  }

  submit(access: AccessContext, input: z.infer<typeof requestFields>) {
    return this.run(access, async (tx) => {
      const { rows } = await tx.query('select wfl.submit($1, $2, $3) as id', [input.requestTypeId, input.title, input.details]);
      return this.detail(tx, access, rows[0].id);
    });
  }

  mine(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({
      data: (await tx.query(`${REQUEST} where q.requester_id = $1 order by q.created_at desc limit 200`, [access.user.id])).rows,
    }));
  }

  /** Requests waiting for the signed-in user's decision. */
  approvals(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({
      data: (
        await tx.query(
          `${REQUEST} where q.status = 'in_progress' and q.requester_id <> $1 and wfl.can_act(q.id, $1) order by q.due_at`,
          [access.user.id],
        )
      ).rows,
    }));
  }

  list(access: AccessContext, q: z.infer<typeof requestQuery>) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, q.institutionId, [V]);
      const { rows } = await tx.query(
        `${REQUEST} where q.institution_id = $1 and ($2::wfl.status is null or q.status = $2)
           and ($3::boolean is null or (q.status = 'in_progress' and (q.overdue or q.due_at < now())) = $3)
         order by q.created_at desc limit 500`,
        [q.institutionId, q.status ?? null, q.overdue === undefined ? null : q.overdue === 'true'],
      );
      return { data: rows };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  /** The certificate or letter issued for an approved request, as a PDF, for those who can see the request. */
  letter(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      await this.detail(tx, access, id);
      const l = (
        await tx.query(
          `select number, title, body, signatory, institution_name as "institutionName", issued_on::text as "issuedOn", verify_code as "verifyCode" from wfl.letters where request_id = $1`,
          [id],
        )
      ).rows[0];
      if (!l) throw notFound('Letter');
      const { verifyCode, ...rest } = l;
      const verify = { url: verifyUrl(this.config.WEB_BASE_URL, l.number, verifyCode), code: verifyCode };
      return { filename: `${l.number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`, content: letterPdf({ ...rest, verify }) };
    });
  }

  /** The requester attaches a file (a passport copy, a receipt) while the request is moving. */
  async addFile(access: AccessContext, id: string, content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found) throw unprocessable('Unknown file type', [{ path: 'file', message: 'this is not a PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    try {
      return await this.run(access, async (tx) => {
        await tx.query('select wfl.add_file($1, $2, $3, $4, $5, $6, $7)', [id, name, found.kind, found.mediaType, content.length, sha, key]);
        return this.detail(tx, access, id);
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  /** A file of a request, for whoever can see the request. */
  file(access: AccessContext, id: string, fileId: string) {
    return this.db.tx(access, async (tx) => {
      await this.detail(tx, access, id);
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name" from wfl.request_files where request_id = $1 and id = $2`,
        [id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  act(access: AccessContext, id: string, version: number | undefined, input: z.infer<typeof actFields>) {
    return this.run(access, async (tx) => {
      const r = await this.detail(tx, access, id);
      // Deciding fee relief moves money, so it needs MFA as a direct decision would.
      if (r.subject === 'concession' && (input.action === 'approve' || input.action === 'reject')) access.requireMfaAs('fin.concession.approve');
      await tx.query('select wfl.act($1, $2, $3, $4)', [id, input.action, input.comment ?? null, version ?? null]);
      return this.detail(tx, access, id);
    });
  }

  /** A request with its history, for the requester, those who can or did act, and viewers. */
  private async detail(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${REQUEST} where q.id = $1`, [id]);
    const r = rows[0];
    if (!r) throw notFound('Request');
    const canAct = (await tx.query('select wfl.can_act($1, $2) as ok', [id, access.user.id])).rows[0].ok as boolean;
    const acted = (await tx.query('select 1 from wfl.request_history where request_id = $1 and actor_id = $2 limit 1', [id, access.user.id])).rowCount;
    const isRequester = r.requesterId === access.user.id;
    const { rows: g } = await tx.query('select group_id from org.institutions where id = $1', [r.institutionId]);
    const viewer = !!g[0] && access.hasInInstitution(V, g[0].group_id, r.institutionId);
    if (!isRequester && !canAct && !acted && !viewer) throw notFound('Request');
    const { rows: history } = await tx.query(
      `select id, action, step_seq as "step", comment, created_at as "at", actor_name as "by", on_behalf_of_name as "onBehalfOf" from wfl.request_history where request_id = $1 order by id`,
      [id],
    );
    const assignees =
      r.status === 'in_progress'
        ? (await tx.query('select wfl.assignee_names($1) as names', [id])).rows[0].names
        : [];
    const letter = (await tx.query('select number, title, issued_on::text as "issuedOn" from wfl.letters where request_id = $1', [id])).rows[0] ?? null;
    const files = (
      await tx.query(`select id, original_name as name, kind, size_bytes::int as "sizeBytes", created_at as at from wfl.request_files where request_id = $1 order by created_at`, [id])
    ).rows;
    return {
      ...r,
      letter,
      files,
      canAttach: isRequester && r.status === 'in_progress' && !r.subject && files.length < 5,
      history,
      assignees,
      canAct,
      // Leave is withdrawn from My HR; fee relief is not withdrawn, an approver rejects it.
      canWithdraw: isRequester && r.status === 'in_progress' && !r.subject,
      canComment: isRequester || canAct || !!acted,
    };
  }

  // ------------------------------------------------------------ helpers

  private async workflow(tx: Tx, id: string) {
    const { rows } = await tx.query(`${WORKFLOW} where w.id = $1`, [id]);
    if (!rows[0]) throw notFound('Workflow');
    return rows[0] as { institutionId: string; version: number } & Record<string, unknown>;
  }

  private async type(tx: Tx, id: string) {
    const { rows } = await tx.query(`${TYPE} where t.id = $1`, [id]);
    if (!rows[0]) throw notFound('Request type');
    return rows[0] as { institutionId: string; version: number } & Record<string, unknown>;
  }

  // ------------------------------------------------------------ delegation

  /** Delegations the user gave or holds, and for managers every delegation in the institution. */
  listDelegations(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const { manage } = await this.staffIn(tx, access, institutionId);
      const { rows } = await tx.query(
        `${DELEGATION} where d.institution_id = $1 and ($3 or d.delegator_id = $2 or d.delegate_id = $2) order by d.revoked_at is not null, d.starts_on desc limit 500`,
        [institutionId, access.user.id, manage],
      );
      return { data: rows };
    });
  }

  /** Staff of the institution by name, to choose a stand-in from. */
  staff(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.staffIn(tx, access, institutionId);
      return { data: (await tx.query('select id, name from wfl.staff_of($1)', [institutionId])).rows };
    });
  }

  createDelegation(access: AccessContext, input: z.infer<typeof delegationFields>) {
    return this.run(access, async (tx) => {
      const { groupId, manage } = await this.staffIn(tx, access, input.institutionId);
      const delegator = input.delegatorId ?? access.user.id;
      if (delegator !== access.user.id && !manage) throw new Problem(403, 'forbidden', 'You do not have permission for this action', 'You can hand over only your own approvals');
      if (delegator === input.delegateId) throw invalid('Choose someone else to stand in');
      const staff = new Set((await tx.query('select id from wfl.staff_of($1)', [input.institutionId])).rows.map((r) => r.id as string));
      if (!staff.has(delegator)) throw invalid('The person handing over is not on the staff of this institution');
      if (!staff.has(input.delegateId)) throw invalid('Choose a stand-in from the staff of this institution');
      const today = (await tx.query('select (now() at time zone timezone)::date::text as d from org.institutions where id = $1', [input.institutionId])).rows[0].d;
      if (input.endsOn < today) throw invalid('The dates are already over');
      const { rows } = await tx.query(
        `insert into wfl.delegations (group_id, institution_id, delegator_id, delegate_id, starts_on, ends_on, note, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id`,
        [groupId, input.institutionId, delegator, input.delegateId, input.startsOn, input.endsOn, input.note, access.user.id],
      );
      return (await tx.query(`${DELEGATION} where d.id = $1`, [rows[0].id])).rows[0];
    });
  }

  /** Ends a delegation now: by the person who delegated, the stand-in, or a manager. */
  revokeDelegation(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      const d = (await tx.query(`${DELEGATION} where d.id = $1`, [id])).rows[0];
      if (!d) throw notFound('Delegation');
      const { manage } = await this.staffIn(tx, access, d.institutionId);
      if (!manage && d.delegatorId !== access.user.id && d.delegateId !== access.user.id) throw notFound('Delegation');
      if (d.revokedAt) throw new Problem(409, 'conflict', 'Conflict', 'This delegation has already ended');
      await tx.query('update wfl.delegations set revoked_at = now(), updated_by = $2 where id = $1', [id, access.user.id]);
      return (await tx.query(`${DELEGATION} where d.id = $1`, [id])).rows[0];
    });
  }

  /** The user must be on the institution's staff; managers (wfl.workflow.manage) see and set every delegation there. */
  private async staffIn(tx: Tx, access: AccessContext, institutionId: string) {
    const g = (await tx.query('select group_id from org.institutions where id = $1', [institutionId])).rows[0];
    if (!g) throw notFound('Institution');
    const mine = (await tx.query('select 1 from wfl.staff_of($1) where id = $2', [institutionId, access.user.id])).rowCount;
    const manage = access.hasInInstitution(M, g.group_id, institutionId);
    if (!mine && !manage) throw notFound('Institution');
    return { groupId: g.group_id as string, manage };
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string, perms: string[]): Promise<Target & { groupId: string }> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0] || !perms.some((p) => access.hasInInstitution(p, rows[0].group_id, institutionId))) throw notFound('Institution');
    return { groupId: rows[0].group_id, institutionId };
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        const nice = msg.charAt(0).toUpperCase() + msg.slice(1);
        if (code === 'P0002') throw notFound(msg.startsWith('request type') ? 'Request type' : 'Request');
        if (code === 'UC412') throw precondition();
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', nice);
        if (code === '42501') throw new Problem(403, 'forbidden', 'You do not have permission for this action', nice);
        if (code === '55000') throw new Problem(409, 'conflict', 'Conflict', nice);
        if (code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'That name is already used in this institution');
        throw e;
      }
    });
  }
}

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
const invalid = (detail: string) => new Problem(422, 'validation', 'Validation failed', detail);
