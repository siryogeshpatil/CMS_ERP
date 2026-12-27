import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import { uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const categoryFields = z.strictObject({
  institutionId: uuid,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,20}$/, 'letters, digits, _ or -, up to 20 characters'),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(2000).default(''),
  slaHours: z.number().int().min(1).max(2160),
  reopenDays: z.number().int().min(0).max(90),
  allowConfidential: z.boolean().default(true),
  handlerUserId: uuid.nullable().default(null),
  escalateToUserId: uuid.nullable().default(null),
});
// Listed without defaults, so a partial update never resets what it leaves out.
export const categoryUpdate = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  slaHours: z.number().int().min(1).max(2160).optional(),
  reopenDays: z.number().int().min(0).max(90).optional(),
  allowConfidential: z.boolean().optional(),
  handlerUserId: uuid.nullable().optional(),
  escalateToUserId: uuid.nullable().optional(),
  active: z.boolean().optional(),
});

export const listQuery = z.object({
  institutionId: uuid.optional(),
  status: z.enum(['open', 'in_progress', 'resolved', 'rejected', 'closed', 'active']).optional(),
  categoryId: uuid.optional(),
  mine: z.enum(['true', 'false']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
});
export const reportQuery = z.object({
  institutionId: uuid,
  from: z.iso.date(),
  to: z.iso.date(),
});
export const commentPost = z.strictObject({ body: z.string().trim().min(1).max(5000), internal: z.boolean().default(false) });
export const assignPost = z.strictObject({ userId: uuid, note: z.string().trim().max(5000).optional() });
export const statusPost = z.strictObject({ status: z.enum(['in_progress', 'resolved', 'rejected']), note: z.string().trim().max(5000).optional() });
export const revealPost = z.strictObject({ reason: z.string().trim().min(5).max(500) });

export const raisePost = z.strictObject({
  categoryId: uuid,
  subject: z.string().trim().min(3).max(200),
  description: z.string().trim().min(10).max(5000),
  confidential: z.boolean().default(false),
});
export const replyPost = z.strictObject({ body: z.string().trim().min(1).max(5000) });
export const respondPost = z.strictObject({
  action: z.enum(['close', 'reopen', 'withdraw']),
  body: z.string().trim().max(5000).optional(),
  satisfaction: z.number().int().min(1).max(5).optional(),
});

type Row = Record<string, unknown>;
const target = (r: Row) => ({ groupId: r.groupId as string, institutionId: r.institutionId as string });

const CATEGORY = `
  select c.id, c.version, c.group_id as "groupId", c.institution_id as "institutionId", c.code, c.name, c.description,
         c.sla_hours as "slaHours", c.reopen_days as "reopenDays", c.allow_confidential as "allowConfidential",
         c.handler_user_id as "handlerUserId", hu.display_name as "handlerName",
         c.escalate_to_user_id as "escalateToUserId", eu.display_name as "escalateToName", c.active
    from grv.categories c left join iam.users hu on hu.id = c.handler_user_id left join iam.users eu on eu.id = c.escalate_to_user_id`;

const GRIEVANCE = `
  select g.id, g.version, g.group_id as "groupId", g.institution_id as "institutionId", i.name as "institutionName", g.ref,
         g.category_id as "categoryId", c.name as "categoryName", g.subject, g.description, g.confidential, g.status,
         g.assigned_to as "assignedTo", au.display_name as "assignedToName", g.due_at as "dueAt",
         (g.status in ('open', 'in_progress') and g.due_at < now()) as overdue, g.escalation_level as "escalationLevel",
         g.outcome, g.resolution, g.resolved_at as "resolvedAt", g.closed_at as "closedAt", g.reopen_count as "reopenCount",
         g.satisfaction, g.created_at as "createdAt", g.updated_at as "updatedAt", g.staff_id is not null as "fromStaff",
         g.application_id is not null as "fromApplicant"
    from grv.grievances g join grv.categories c on c.id = g.category_id join org.institutions i on i.id = g.institution_id
    left join iam.users au on au.id = g.assigned_to`;

const SWEEP_EVERY_MS = 5 * 60_000;

/** GRV-01: grievance categories, handling with an action trail, SLA escalation, confidential identity and the action-taken report. */
@Injectable()
export class GrievancesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Grievances');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`SLA sweep failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Escalates overdue grievances and closes decisions past their reopen time, across all institutions. */
  async sweep(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select grv.sweep() as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ categories

  listCategories(access: AccessContext, institutionId?: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(`${CATEGORY} where ($1::uuid is null or c.institution_id = $1) order by c.active desc, c.name`, [institutionId ?? null]);
      return { data: rows.filter((r) => this.canSee(access, r) || access.has('grv.category.manage', target(r))) };
    });
  }

  createCategory(access: AccessContext, input: z.infer<typeof categoryFields>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, input.institutionId);
      access.assert('grv.category.manage', { groupId, institutionId: input.institutionId });
      const { rows } = await tx.query(
        `insert into grv.categories (group_id, institution_id, code, name, description, sla_hours, reopen_days, allow_confidential,
                                     handler_user_id, escalate_to_user_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning id`,
        [groupId, input.institutionId, input.code, input.name, input.description, input.slaHours, input.reopenDays, input.allowConfidential,
          input.handlerUserId, input.escalateToUserId, access.user.id],
      );
      return this.category(tx, access, rows[0].id);
    });
  }

  updateCategory(access: AccessContext, id: string, version: number, input: z.infer<typeof categoryUpdate>) {
    return this.db.tx(access, async (tx) => {
      const c = await this.category(tx, access, id);
      access.assert('grv.category.manage', target(c));
      const set = (k: keyof typeof input, v: unknown) => (input[k] === undefined ? v : input[k]);
      const r = await tx.query(
        `update grv.categories set name = $3, description = $4, sla_hours = $5, reopen_days = $6, allow_confidential = $7,
                handler_user_id = $8, escalate_to_user_id = $9, active = $10
          where id = $1 and version = $2`,
        [id, version, set('name', c.name), set('description', c.description), set('slaHours', c.slaHours), set('reopenDays', c.reopenDays),
          set('allowConfidential', c.allowConfidential), set('handlerUserId', c.handlerUserId), set('escalateToUserId', c.escalateToUserId),
          set('active', c.active)],
      );
      if (!r.rowCount) throw precondition();
      return this.category(tx, access, id);
    });
  }

  handlers(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, institutionId);
      const t = { groupId, institutionId };
      if (!access.has('grv.grievance.handle', t) && !access.has('grv.category.manage', t)) throw forbidden();
      const { rows } = await tx.query('select user_id as id, display_name as name from grv.handler_list($1) order by display_name', [institutionId]);
      return { data: rows };
    });
  }

  // ------------------------------------------------------------ grievances (staff)

  list(access: AccessContext, q: z.infer<typeof listQuery>) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${GRIEVANCE}
          where ($1::uuid is null or g.institution_id = $1) and ($3::uuid is null or g.category_id = $3)
            and ($2::text is null or ($2 = 'active' and g.status in ('open', 'in_progress')) or g.status::text = $2)
            and ($4::uuid is null or g.assigned_to = $4)
            and ($5::boolean is not true or (g.status in ('open', 'in_progress') and g.due_at < now()))
          order by (g.status in ('open', 'in_progress')) desc, g.due_at, g.created_at desc limit 500`,
        [q.institutionId ?? null, q.status ?? null, q.categoryId ?? null, q.mine === 'true' ? access.user.id : null, q.overdue === 'true'],
      );
      const visible = rows.filter((r) => this.canSee(access, r));
      for (const r of visible) r.raisedBy = r.confidential ? null : (await tx.query('select grv.raiser($1) as x', [r.id])).rows[0].x;
      return { data: visible };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  reveal(access: AccessContext, id: string, reason: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const g = await this.grievance(tx, access, id);
        access.assert('grv.identity.view', target(g));
        const who = (await tx.query('select grv.raiser($1, true) as x', [id])).rows[0].x;
        await tx.query(`select ops.log_event('grv.identity_revealed', 'grv.grievances', $1, $2::jsonb, $3)`, [
          id, JSON.stringify({ groupId: g.groupId, institutionId: g.institutionId, ref: g.ref }), reason,
        ]);
        return who;
      },
      { reason },
    );
  }

  comment(access: AccessContext, id: string, input: z.infer<typeof commentPost>) {
    return this.handle(access, id, async (tx) => {
      await tx.query('select grv.comment($1, $2, $3)', [id, input.body, input.internal]);
    });
  }

  assign(access: AccessContext, id: string, version: number, input: z.infer<typeof assignPost>) {
    return this.handle(access, id, async (tx) => {
      const ok = (await tx.query('select grv.assign($1, $2, $3, $4) as ok', [id, version, input.userId, input.note ?? null])).rows[0].ok;
      if (!ok) throw precondition();
    });
  }

  decide(access: AccessContext, id: string, version: number, input: z.infer<typeof statusPost>) {
    return this.handle(access, id, async (tx) => {
      const ok = (await tx.query('select grv.decide($1, $2, $3::grv.status, $4) as ok', [id, version, input.status, input.note ?? null])).rows[0].ok;
      if (!ok) throw precondition();
    });
  }

  /** The action-taken report for one institution and a date range (by the day raised, institution time). */
  report(access: AccessContext, q: z.infer<typeof reportQuery>) {
    return this.db.tx(access, async (tx) => {
      const groupId = await this.groupOf(tx, q.institutionId);
      const t = { groupId, institutionId: q.institutionId };
      if (!access.has('grv.grievance.view', t) && !access.has('grv.grievance.handle', t)) throw forbidden();
      if (q.from > q.to) throw new Problem(422, 'validation', 'Validation failed', 'The start date is after the end date');
      const where = `g.institution_id = $1 and (g.created_at at time zone i.timezone)::date between $2::date and $3::date`;
      const from = 'from grv.grievances g join grv.categories c on c.id = g.category_id join org.institutions i on i.id = g.institution_id';
      const measures = `
        count(*)::int as total,
        count(*) filter (where g.status in ('open', 'in_progress'))::int as pending,
        count(*) filter (where g.status in ('open', 'in_progress') and g.due_at < now())::int as overdue,
        count(*) filter (where g.outcome = 'resolved')::int as resolved,
        count(*) filter (where g.outcome = 'rejected')::int as rejected,
        count(*) filter (where g.status = 'closed' and g.outcome is null)::int as withdrawn,
        count(*) filter (where g.resolved_at is not null and g.escalation_level = 0 and g.reopen_count = 0)::int as "withinSla",
        count(*) filter (where g.escalation_level > 0)::int as escalated,
        round(avg(extract(epoch from g.resolved_at - g.created_at) / 3600) filter (where g.resolved_at is not null)::numeric, 1)::float as "avgHoursToDecide",
        round(avg(g.satisfaction)::numeric, 2)::float as "avgSatisfaction"`;
      const params = [q.institutionId, q.from, q.to];
      const summary = (await tx.query(`select ${measures} ${from} where ${where}`, params)).rows[0];
      const byCategory = (
        await tx.query(`select c.id, c.name, c.sla_hours as "slaHours", ${measures} ${from} where ${where} group by c.id, c.name, c.sla_hours order by c.name`, params)
      ).rows;
      const rows = (
        await tx.query(
          `select g.id, g.ref, c.name as "categoryName", g.subject, g.status, g.outcome, g.created_at as "createdAt", g.resolved_at as "resolvedAt",
                  g.escalation_level as "escalationLevel", g.reopen_count as "reopenCount", g.resolution as "actionTaken", g.satisfaction
             ${from} where ${where} order by g.created_at limit 1000`,
          params,
        )
      ).rows;
      return { institutionId: q.institutionId, from: q.from, to: q.to, summary, byCategory, rows };
    });
  }

  // ------------------------------------------------------------ student portal

  myCategories(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select portal.grievance_categories($1) as x', [enrolmentId])).rows[0].x }));
  }

  myList(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select portal.my_grievances($1) as x', [enrolmentId])).rows[0].x }));
  }

  myOne(access: AccessContext, enrolmentId: string, id: string) {
    return this.mine(access, (tx) => this.myDetail(tx, enrolmentId, id));
  }

  /** The student attaches a file (a photo, a receipt); checked by its contents, stored with no uploader. */
  addFile(access: AccessContext, enrolmentId: string, id: string, content: unknown, rawName: string | undefined) {
    return this.attach(access, content, rawName, async (tx, f) => {
      await tx.query('select portal.grievance_add_file($1, $2, $3, $4, $5, $6, $7, $8)', [enrolmentId, id, f.name, f.kind, f.mediaType, f.size, f.sha, f.key]);
      return this.myDetail(tx, enrolmentId, id);
    });
  }

  /** A member of staff attaches a file to their own grievance, as a student does. */
  staffAddFile(access: AccessContext, staffId: string, id: string, content: unknown, rawName: string | undefined) {
    return this.attach(access, content, rawName, async (tx, f) => {
      await tx.query('select grv.staff_grievance_add_file($1, $2, $3, $4, $5, $6, $7, $8)', [staffId, id, f.name, f.kind, f.mediaType, f.size, f.sha, f.key]);
      return this.staffDetail(tx, staffId, id);
    });
  }

  staffFile(access: AccessContext, staffId: string, id: string, fileId: string) {
    return this.mine(access, async (tx) => {
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name" from grv.my_staff_grievance_file($1, $2, $3)`,
        [staffId, id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  private async attach<T>(
    access: AccessContext, content: unknown, rawName: string | undefined,
    save: (tx: Tx, f: { name: string; kind: string; mediaType: string; size: number; sha: string; key: string }) => Promise<T>,
  ) {
    const f = await this.store_(content, rawName);
    try {
      return await this.mine(access, (tx) => save(tx, f));
    } catch (e) {
      await this.store.discard(f.key);
      throw e;
    }
  }

  /** Checks a file by its contents and stores it; the caller discards it if the database refuses it. */
  private async store_(content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found) throw unprocessable('Unknown file type', [{ path: 'file', message: 'this is not a PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    return { name, kind: found.kind, mediaType: found.mediaType, size: content.length, sha, key };
  }

  myFile(access: AccessContext, enrolmentId: string, id: string, fileId: string) {
    return this.mine(access, async (tx) => {
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name" from portal.my_grievance_file($1, $2, $3)`,
        [enrolmentId, id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  /** Staff in scope download a file; it never says who attached it. */
  file(access: AccessContext, id: string, fileId: string) {
    return this.db.tx(access, async (tx) => {
      await this.grievance(tx, access, id);
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name" from grv.files where grievance_id = $1 and id = $2`,
        [id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  private async myDetail(tx: Tx, enrolmentId: string, id: string) {
    const g = (await tx.query('select portal.my_grievance($1, $2) as x', [enrolmentId, id])).rows[0].x;
    return { ...g, files: (await tx.query('select portal.my_grievance_files($1, $2) as x', [enrolmentId, id])).rows[0].x };
  }

  raise(access: AccessContext, enrolmentId: string, input: z.infer<typeof raisePost>) {
    return this.mine(access, async (tx) => {
      const id = (
        await tx.query('select portal.raise_grievance($1, $2, $3, $4, $5) as id', [enrolmentId, input.categoryId, input.subject, input.description, input.confidential])
      ).rows[0].id;
      return this.myDetail(tx, enrolmentId, id);
    });
  }

  reply(access: AccessContext, enrolmentId: string, id: string, body: string) {
    return this.mine(access, async (tx) => {
      await tx.query('select portal.grievance_reply($1, $2, $3)', [enrolmentId, id, body]);
      return this.myDetail(tx, enrolmentId, id);
    });
  }

  respond(access: AccessContext, enrolmentId: string, id: string, input: z.infer<typeof respondPost>) {
    return this.mine(access, async (tx) => {
      await tx.query('select portal.grievance_respond($1, $2, $3, $4, $5)', [enrolmentId, id, input.action, input.body ?? null, input.satisfaction ?? null]);
      return this.myDetail(tx, enrolmentId, id);
    });
  }

  // ------------------------------------------------------------ staff (My HR)

  staffCategories(access: AccessContext, staffId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select grv.staff_categories($1) as x', [staffId])).rows[0].x }));
  }

  staffList(access: AccessContext, staffId: string) {
    return this.mine(access, async (tx) => ({ data: (await tx.query('select grv.my_staff_grievances($1) as x', [staffId])).rows[0].x }));
  }

  staffOne(access: AccessContext, staffId: string, id: string) {
    return this.mine(access, (tx) => this.staffDetail(tx, staffId, id));
  }

  staffRaise(access: AccessContext, staffId: string, input: z.infer<typeof raisePost>) {
    return this.mine(access, async (tx) => {
      const id = (
        await tx.query('select grv.staff_raise($1, $2, $3, $4, $5) as id', [staffId, input.categoryId, input.subject, input.description, input.confidential])
      ).rows[0].id;
      return this.staffDetail(tx, staffId, id);
    });
  }

  staffReply(access: AccessContext, staffId: string, id: string, body: string) {
    return this.mine(access, async (tx) => {
      await tx.query('select grv.staff_grievance_reply($1, $2, $3)', [staffId, id, body]);
      return this.staffDetail(tx, staffId, id);
    });
  }

  staffRespond(access: AccessContext, staffId: string, id: string, input: z.infer<typeof respondPost>) {
    return this.mine(access, async (tx) => {
      await tx.query('select grv.staff_grievance_respond($1, $2, $3, $4, $5)', [staffId, id, input.action, input.body ?? null, input.satisfaction ?? null]);
      return this.staffDetail(tx, staffId, id);
    });
  }

  private async staffDetail(tx: Tx, staffId: string, id: string) {
    const g = (await tx.query('select grv.my_staff_grievance($1, $2) as x', [staffId, id])).rows[0].x;
    return { ...g, files: (await tx.query('select grv.my_staff_grievance_files($1, $2) as x', [staffId, id])).rows[0].x };
  }

  // ------------------------------------------------------------ applicants (application number and tracking token)

  applicantList(no: string, tokenHash: string): Promise<{ categories: unknown[]; grievances: unknown[] }> {
    return this.pub((tx) => tx.query('select grv.applicant_grievances($1, $2) as x', [no, tokenHash]).then((r) => r.rows[0].x));
  }

  applicantOne(no: string, tokenHash: string, id: string) {
    return this.pub((tx) => this.applicantDetail(tx, no, tokenHash, id));
  }

  applicantRaise(no: string, tokenHash: string, input: z.infer<typeof raisePost>) {
    return this.pub(async (tx) => {
      const id = (
        await tx.query('select grv.applicant_raise($1, $2, $3, $4, $5, $6) as id', [no, tokenHash, input.categoryId, input.subject, input.description, input.confidential])
      ).rows[0].id;
      return this.applicantDetail(tx, no, tokenHash, id);
    });
  }

  applicantReply(no: string, tokenHash: string, id: string, body: string) {
    return this.pub(async (tx) => {
      await tx.query('select grv.applicant_grievance_reply($1, $2, $3, $4)', [no, tokenHash, id, body]);
      return this.applicantDetail(tx, no, tokenHash, id);
    });
  }

  applicantRespond(no: string, tokenHash: string, id: string, input: z.infer<typeof respondPost>) {
    return this.pub(async (tx) => {
      await tx.query('select grv.applicant_grievance_respond($1, $2, $3, $4, $5, $6)', [no, tokenHash, id, input.action, input.body ?? null, input.satisfaction ?? null]);
      return this.applicantDetail(tx, no, tokenHash, id);
    });
  }

  private async applicantDetail(tx: Tx, no: string, tokenHash: string, id: string) {
    const g = (await tx.query('select grv.applicant_grievance($1, $2, $3) as x', [no, tokenHash, id])).rows[0].x;
    return { ...g, files: (await tx.query('select grv.applicant_grievance_files($1, $2, $3) as x', [no, tokenHash, id])).rows[0].x };
  }

  /** An applicant attaches a file to their own grievance, as a student does. */
  async applicantAddFile(no: string, tokenHash: string, id: string, content: unknown, rawName: string | undefined) {
    const f = await this.store_(content, rawName);
    try {
      return await this.pub(async (tx) => {
        await tx.query('select grv.applicant_grievance_add_file($1, $2, $3, $4, $5, $6, $7, $8, $9)', [no, tokenHash, id, f.name, f.kind, f.mediaType, f.size, f.sha, f.key]);
        return this.applicantDetail(tx, no, tokenHash, id);
      });
    } catch (e) {
      await this.store.discard(f.key);
      throw e;
    }
  }

  applicantFile(no: string, tokenHash: string, id: string, fileId: string) {
    return this.pub(async (tx) => {
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name" from grv.applicant_grievance_file($1, $2, $3, $4)`,
        [no, tokenHash, id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  private pub<T>(fn: (tx: Tx) => Promise<T>) {
    return this.db.authTx((tx) => this.translate(() => fn(tx), 'Grievance'));
  }

  // ------------------------------------------------------------ helpers

  private canSee(access: AccessContext, r: Row) {
    return access.has('grv.grievance.view', target(r)) || access.has('grv.grievance.handle', target(r));
  }

  private async groupOf(tx: Tx, institutionId: string): Promise<string> {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0].group_id;
  }

  private async category(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${CATEGORY} where c.id = $1`, [id]);
    const c = rows[0];
    if (!c || !(this.canSee(access, c) || access.has('grv.category.manage', target(c)))) throw notFound('Category');
    return c as Row & { version: number };
  }

  private async grievance(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${GRIEVANCE} where g.id = $1`, [id]);
    if (!rows[0] || !this.canSee(access, rows[0])) throw notFound('Grievance');
    return rows[0] as Row & { version: number };
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const g = await this.grievance(tx, access, id);
    g.raisedBy = g.confidential ? null : (await tx.query('select grv.raiser($1) as x', [id])).rows[0].x;
    g.actions = (
      await tx.query(
        `select a.id, a.at, a.kind, a.actor_kind as "actorKind", coalesce(a.actor_name, case when g.staff_id is not null then 'Staff member' when g.application_id is not null then 'Applicant' else 'Student' end) as by, a.from_status as "fromStatus",
                a.to_status as "toStatus", a.assigned_to as "assignedTo", u.display_name as "assignedToName", a.body, a.internal
           from grv.actions a join grv.grievances g on g.id = a.grievance_id left join iam.users u on u.id = a.assigned_to
          where a.grievance_id = $1 order by a.at, a.id`,
        [id],
      )
    ).rows;
    g.files = (
      await tx.query(`select id, original_name as name, kind, size_bytes::int as "sizeBytes", created_at as at from grv.files where grievance_id = $1 order by created_at`, [id])
    ).rows;
    g.canHandle = access.has('grv.grievance.handle', target(g));
    g.canReveal = g.confidential === true && access.has('grv.identity.view', target(g));
    return g;
  }

  private handle(access: AccessContext, id: string, fn: (tx: Tx) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const g = await this.grievance(tx, access, id);
      access.assert('grv.grievance.handle', target(g));
      await this.translate(() => fn(tx), 'Grievance');
      return this.detail(tx, access, id);
    });
  }

  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, (tx) => this.translate(() => fn(tx), 'Grievance'));
  }

  private async translate<T>(fn: () => Promise<T>, what: string): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const code = (e as { code?: string }).code;
      const msg = (e as Error).message ?? '';
      if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('staff') ? 'Staff record' : msg.startsWith('application') ? 'Application' : what);
      if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
      throw e;
    }
  }
}
