import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { toPage } from '../common/pagination';
import { conflict, notFound, Problem } from '../common/problem';
import { updateOf, uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');

export const announcementFields = z.strictObject({
  institutionId: uuid,
  title: z.string().trim().min(2).max(200),
  body: z.string().trim().min(1).max(10000),
  audience: z.enum(['students', 'staff', 'everyone']),
  batchId: uuid.nullable().default(null),
});
export const schedulePost = z.strictObject({ publishAt: z.iso.datetime({ offset: true }).nullable() });
export const announcementUpdate = updateOf(announcementFields.omit({ institutionId: true }));
type Fields = z.infer<typeof announcementFields>;
type Update = z.infer<typeof announcementUpdate>;

const ANNOUNCEMENT = `
  select a.id, a.version, a.group_id as "groupId", a.institution_id as "institutionId", i.name as "institutionName", a.title, a.body,
         a.audience, a.batch_id as "batchId", b.code as "batchCode", a.status, a.published_at as "publishedAt",
         pu.display_name as "publishedBy", a.recipients, a.created_at as "createdAt", cu.display_name as "createdBy",
         ntf.announcement_reads(a.id) as "readCount", a.publish_at as "publishAt", su.display_name as "scheduledBy"
    from ntf.announcements a left join iam.users su on su.id = a.scheduled_by join org.institutions i on i.id = a.institution_id
    left join acad.batches b on b.id = a.batch_id left join iam.users pu on pu.id = a.published_by left join iam.users cu on cu.id = a.created_by`;

/** NTF-01 (in-app part): each user's inbox, and announcements that fan out into it when published. */
@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Announcements');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.publishDue().catch((e) => this.log.error(`Scheduled announcements failed: ${(e as Error).message}`)), 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Publishes the scheduled announcements whose time has come, at every institution. */
  publishDue(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select ntf.publish_due() as n')).rows[0].n as number);
  }

  inbox(access: AccessContext, q: { unread?: boolean; cursor?: string; limit: number }) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select id, kind, title, body, link, created_at as "createdAt", read_at as "readAt", institution_id as "institutionId"
           from ntf.notifications
          where user_id = $1 and ($2::boolean is not true or read_at is null) and ($3::uuid is null or id < $3)
          order by id desc limit $4`,
        [access.user.id, q.unread ?? null, q.cursor ?? null, q.limit + 1],
      );
      return toPage(rows, q.limit);
    });
  }

  unreadCount(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query('select count(*)::int as n from ntf.notifications where user_id = $1 and read_at is null', [access.user.id]);
      return { unread: rows[0].n as number };
    });
  }

  markRead(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const r = await tx.query('update ntf.notifications set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2', [id, access.user.id]);
      if (!r.rowCount) throw notFound('Notification');
    });
  }

  markAllRead(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      await tx.query('update ntf.notifications set read_at = now() where user_id = $1 and read_at is null', [access.user.id]);
    });
  }

  // ------------------------------------------------------------ announcements

  list(access: AccessContext, q: { institutionId?: string; status?: string }) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `${ANNOUNCEMENT} where ($1::uuid is null or a.institution_id = $1) and ($2::text is null or a.status::text = $2) order by a.created_at desc limit 200`,
        [q.institutionId ?? null, q.status ?? null],
      );
      return { data: rows.filter((r) => this.can(access, r)) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.view(tx, access, id));
  }

  create(access: AccessContext, input: Fields) {
    return this.db.tx(access, async (tx) => {
      const g = (await tx.query('select group_id from org.institutions where id = $1', [input.institutionId])).rows[0];
      if (!g) throw notFound('Institution');
      access.assert('ntf.announcement.manage', { groupId: g.group_id, institutionId: input.institutionId });
      this.checkAudience(input.audience, input.batchId);
      const { rows } = await tx.query(
        `insert into ntf.announcements (group_id, institution_id, title, body, audience, batch_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [g.group_id, input.institutionId, input.title, input.body, input.audience, input.batchId, access.user.id],
      );
      return this.view(tx, access, rows[0].id);
    });
  }

  update(access: AccessContext, id: string, version: number, input: Update) {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      if (a.status !== 'draft') throw conflict('Only a draft can change; withdraw a published announcement and publish a new one');
      const audience = input.audience ?? (a.audience as string);
      const batchId = input.batchId === undefined ? (a.batchId as string | null) : input.batchId;
      this.checkAudience(audience, batchId);
      const r = await tx.query(
        `update ntf.announcements set title = coalesce($3, title), body = coalesce($4, body), audience = $5::ntf.audience, batch_id = $6
          where id = $1 and version = $2`,
        [id, version, input.title ?? null, input.body ?? null, audience, batchId],
      );
      if (!r.rowCount) throw precondition();
      return this.view(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      if (a.status !== 'draft') throw conflict('Only a draft can be deleted; withdraw a published announcement instead');
      const r = await tx.query('delete from ntf.announcements where id = $1 and version = $2', [id, version]);
      if (!r.rowCount) throw precondition();
    });
  }

  setStatus(access: AccessContext, id: string, version: number, to: 'published' | 'withdrawn') {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      if (to === 'published' && a.status !== 'draft') throw conflict('Only a draft can be published');
      if (to === 'withdrawn' && a.status !== 'published') throw conflict('Only a published announcement can be withdrawn');
      const r = await tx.query('update ntf.announcements set status = $3::ntf.announcement_status where id = $1 and version = $2', [id, version, to]);
      if (!r.rowCount) throw precondition();
      return this.view(tx, access, id);
    });
  }

  /** Sets a draft to go out at a time (up to 90 days ahead), or takes it off the schedule with null. */
  schedule(access: AccessContext, id: string, version: number, publishAt: string | null) {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      if (a.status !== 'draft') throw conflict('Only a draft can be scheduled');
      if (publishAt !== null) {
        const at = Date.parse(publishAt);
        if (at <= Date.now() + 60_000) throw new Problem(422, 'validation', 'Validation failed', 'Choose a time at least a minute from now');
        if (at > Date.now() + 90 * 86_400_000) throw new Problem(422, 'validation', 'Validation failed', 'Choose a time within 90 days');
      }
      const r = await tx.query('update ntf.announcements set publish_at = $3, scheduled_by = case when $3::timestamptz is null then null else $4::uuid end where id = $1 and version = $2', [
        id, version, publishAt, access.user.id,
      ]);
      if (!r.rowCount) throw precondition();
      return this.view(tx, access, id);
    });
  }

  private checkAudience(audience: string, batchId: string | null) {
    if (batchId && audience !== 'students') {
      throw new Problem(422, 'validation', 'Validation failed', 'Only announcements to students can go to one batch');
    }
  }

  private can(access: AccessContext, r: Record<string, unknown>) {
    return access.has('ntf.announcement.manage', { groupId: r.groupId as string, institutionId: r.institutionId as string });
  }

  private async view(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${ANNOUNCEMENT} where a.id = $1`, [id]);
    if (!rows[0] || !this.can(access, rows[0])) throw notFound('Announcement');
    return rows[0] as Record<string, unknown> & { version: number };
  }

  private async managed(tx: Tx, access: AccessContext, id: string) {
    const a = await this.view(tx, access, id);
    access.assert('ntf.announcement.manage', { groupId: a.groupId as string, institutionId: a.institutionId as string });
    return a;
  }
}
