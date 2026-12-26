import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { sha256 } from '../auth/crypto';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { Transport } from '../ntf/transport';

const YEAR = new Date().getFullYear();
const shape = {
  subject: z.string().trim().min(3).max(200),
  body: z.string().trim().min(10).max(20000),
  /** Graduation years it is for; null for every year. */
  years: z.array(z.number().int().min(1950).max(YEAR + 1)).min(1).max(60).nullable().default(null),
  /** Only this chapter's members; null for everyone. */
  chapterId: uuid.nullable().default(null),
};
export const newsletterFields = z.strictObject({ institutionId: uuid, ...shape });
export const newsletterUpdate = z.strictObject(shape);
export const unsubscribeFields = z.strictObject({ token: z.string().regex(/^[0-9a-f]{48}$/, 'this link is not valid') });

const VIEW = ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'];
const WRITE = ['alu.alumni.manage', 'alu.event.manage'];
const BATCH = 50;

const NEWSLETTER = `
  select n.id, n.version, n.group_id as "groupId", n.institution_id as "institutionId", n.subject, n.body, n.years, n.chapter_id as "chapterId",
         c.name as "chapterName", n.status, n.sent_at as "sentAt", su.display_name as "sentBy", n.created_at as "createdAt", n.updated_at as "updatedAt",
         (select jsonb_build_object(
            'total', count(*), 'queued', count(*) filter (where m.status = 'queued'), 'sent', count(*) filter (where m.status = 'sent'),
            'failed', count(*) filter (where m.status = 'failed'), 'skipped', count(*) filter (where m.status = 'skipped'),
            'unsubscribed', count(*) filter (where m.unsubscribed_at is not null))
            from alu.newsletter_mails m where m.newsletter_id = n.id) as mails
    from alu.newsletters n left join alu.chapters c on c.id = n.chapter_id left join iam.users su on su.id = n.sent_by`;

type Row = Record<string, unknown> & { groupId: string; institutionId: string; status: string; version: number };
const target = (r: Row) => ({ groupId: r.groupId, institutionId: r.institutionId });

/**
 * ALU-01: email newsletters to alumni who agreed to be contacted, sent in the background, each
 * with a link to stop them.
 */
@Injectable()
export class NewslettersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Newsletters');
  private timer?: NodeJS.Timeout;
  private sending = false;

  constructor(
    private readonly db: DbService,
    private readonly transport: Transport,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    const every = this.config.NOTIFY_DISPATCH_SECONDS;
    if (!every) return;
    this.timer = setInterval(() => void this.dispatch().catch((e) => this.log.error(`Sending failed: ${(e as Error).message}`)), every * 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  list(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId, VIEW);
      const { rows } = await tx.query(`${NEWSLETTER} where n.institution_id = $1 order by n.created_at desc limit 500`, [institutionId]);
      return { data: rows.map(({ body, ...r }) => ({ ...r, preview: String(body).slice(0, 160) })) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, (tx) => this.detail(tx, access, id));
  }

  create(access: AccessContext, input: z.infer<typeof newsletterFields>) {
    return this.run(access, async (tx) => {
      const groupId = await this.institution(tx, access, input.institutionId, WRITE);
      const { rows } = await tx.query(
        `insert into alu.newsletters (group_id, institution_id, subject, body, years, chapter_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $7) returning id`,
        [groupId, input.institutionId, input.subject, input.body, years(input.years), input.chapterId, access.user.id],
      );
      return this.detail(tx, access, rows[0].id);
    });
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof newsletterUpdate>) {
    return this.run(access, async (tx) => {
      await this.writable(tx, access, id);
      const r = await tx.query(
        'update alu.newsletters set subject = $3, body = $4, years = $5, chapter_id = $6, updated_by = $7 where id = $1 and version = $2',
        [id, version, input.subject, input.body, years(input.years), input.chapterId, access.user.id],
      );
      if (!r.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return this.detail(tx, access, id);
    });
  }

  remove(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      await this.writable(tx, access, id);
      await tx.query('delete from alu.newsletters where id = $1', [id]);
    });
  }

  async send(access: AccessContext, id: string) {
    const out = await this.run(access, async (tx) => {
      await this.writable(tx, access, id);
      const queued = (await tx.query('select alu.send_newsletter($1) as n', [id])).rows[0].n as number;
      return { ...(await this.detail(tx, access, id)), queued };
    });
    // Sending starts at once; the timer picks up anything left over.
    if (this.config.NOTIFY_DISPATCH_SECONDS) void this.dispatch().catch((e) => this.log.error(`Sending failed: ${(e as Error).message}`));
    return out;
  }

  /** The link in the email: no sign-in. */
  async unsubscribe(token: string) {
    try {
      const { rows } = await this.db.authTx((tx) => tx.query('select alu.unsubscribe($1) as name', [sha256(token)]));
      return { institution: rows[0].name as string };
    } catch (e) {
      if ((e as { code?: string }).code === 'P0002') throw notFound('Link');
      throw e;
    }
  }

  /** Sends what is due, in batches, until nothing is left. */
  async dispatch(): Promise<{ sent: number; failed: number }> {
    if (this.sending) return { sent: 0, failed: 0 };
    this.sending = true;
    const out = { sent: 0, failed: 0 };
    const web = this.config.WEB_BASE_URL.replace(/\/$/, '');
    try {
      for (;;) {
        const batch = await this.db.authTx(async (tx) => (await tx.query('select * from alu.claim_newsletter_mails($1)', [BATCH])).rows);
        for (const m of batch) {
          const link = `${web}/unsubscribe?token=${m.token}`;
          let ok = true;
          let ref = '';
          let error = '';
          try {
            ref = await this.transport.send({
              channel: 'email',
              to: m.to_address,
              subject: `${m.institution}: ${m.subject}`.replace(/[\r\n]+/g, ' '),
              body:
                `Dear ${m.name},\n\n${m.body}\n\n${m.institution}\n\n` +
                `You get this because you agreed that ${m.institution} may contact you as an alumnus. To stop these emails, open ${link}`,
              headers: { 'List-Unsubscribe': `<${link}>` },
            });
          } catch (e) {
            ok = false;
            error = (e as Error).message;
          }
          await this.db.authTx((tx) => tx.query('select alu.finish_newsletter_mail($1, $2, $3, $4)', [m.id, ok, ref, error]));
          if (ok) out.sent += 1;
          else out.failed += 1;
        }
        if (batch.length < BATCH) break;
      }
    } finally {
      this.sending = false;
    }
    return out;
  }

  private async detail(tx: Tx, access: AccessContext, id: string) {
    const n = await this.newsletter(tx, access, id);
    if (n.status === 'draft') {
      n.audience = (await tx.query('select alu.newsletter_counts($1) as x', [id])).rows[0].x;
    } else {
      n.log = (
        await tx.query(
          `select m.id, concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name, a.graduation_year as "graduationYear", m.to_masked as "to",
                  m.status, m.skip_reason as "skipReason", m.last_error as "lastError", m.attempts, m.sent_at as "sentAt", m.unsubscribed_at as "unsubscribedAt"
             from alu.newsletter_mails m join alu.alumni a on a.id = m.alumni_id join stu.students s on s.id = a.student_id
            where m.newsletter_id = $1 order by name limit 5000`,
          [id],
        )
      ).rows;
    }
    return n;
  }

  private async newsletter(tx: Tx, access: AccessContext, id: string) {
    const { rows } = await tx.query(`${NEWSLETTER} where n.id = $1`, [id]);
    const n = rows[0] as Row | undefined;
    if (!n || !VIEW.some((p) => access.has(p, target(n)))) throw notFound('Newsletter');
    return n;
  }

  private async writable(tx: Tx, access: AccessContext, id: string) {
    const n = await this.newsletter(tx, access, id);
    if (!WRITE.some((p) => access.has(p, target(n)))) throw new Problem(403, 'forbidden', 'Forbidden', 'You cannot write newsletters here');
    if (n.status !== 'draft') throw conflict('This newsletter was already sent');
    return n;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string, perms: string[]) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [institutionId]);
    if (!rows[0]) throw notFound('Institution');
    const t = { groupId: rows[0].group_id as string, institutionId };
    if (!VIEW.some((p) => access.has(p, t))) throw notFound('Institution');
    if (!perms.some((p) => access.has(p, t))) throw new Problem(403, 'forbidden', 'Forbidden', 'You cannot write newsletters here');
    return t.groupId;
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound('Newsletter');
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}

const years = (y: number[] | null) => (y ? [...new Set(y)].sort((a, b) => a - b) : null);
