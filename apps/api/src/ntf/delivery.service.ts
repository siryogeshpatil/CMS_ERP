import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { toPage } from '../common/pagination';
import { notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';
import { LANGUAGE_CODES, LANGUAGES } from './languages';
import { type Channel, placeholderOrder, renderTemplate, Transport } from './transport';

export const PLACEHOLDERS = ['name', 'title', 'body', 'link', 'institution'] as const;
const unknownPlaceholder = (s: string | null | undefined) =>
  [...(s ?? '').matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1].trim()).find((k) => !(PLACEHOLDERS as readonly string[]).includes(k));

const templateBase = z.object({
  subject: z.string().trim().min(1).max(200).nullable().default(null),
  body: z.string().trim().min(1).max(5000),
  dltTemplateId: z
    .string()
    .trim()
    .regex(/^[0-9]{12,25}$/, 'the DLT template ID is 12 to 25 digits')
    .nullable()
    .default(null),
  /** WhatsApp only: the name of the template as approved by WhatsApp. */
  waTemplateName: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,512}$/, 'the approved template name: lower-case letters, digits and _')
    .nullable()
    .default(null),
  active: z.boolean().default(true),
});
type TemplateBase = z.infer<typeof templateBase>;

/** The rules a template must meet for its channel. */
function templateIssues(t: TemplateBase, channel: Channel): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const bad = (path: string, message: string) => out.push({ path, message });
  if (channel === 'email' && !t.subject) bad('subject', 'An email needs a subject');
  if (channel !== 'email' && t.subject) bad('subject', channel === 'sms' ? 'An SMS has no subject' : 'A WhatsApp message has no subject');
  if (channel === 'sms' && !t.dltTemplateId) bad('dltTemplateId', 'An SMS needs the template ID registered on DLT');
  if (channel !== 'sms' && t.dltTemplateId) bad('dltTemplateId', 'Only SMS templates have a DLT template ID');
  if (channel === 'whatsapp' && !t.waTemplateName) bad('waTemplateName', 'A WhatsApp message needs the name of its approved template');
  if (channel !== 'whatsapp' && t.waTemplateName) bad('waTemplateName', 'Only WhatsApp templates have an approved template name');
  if (channel === 'whatsapp' && t.body.length > 1024) bad('body', 'A WhatsApp template can be at most 1,024 characters');
  if (channel === 'sms' && t.body.length > 500) bad('body', 'An SMS can be at most 500 characters');
  for (const f of ['subject', 'body'] as const) {
    const k = unknownPlaceholder(t[f]);
    if (k !== undefined) bad(f, `{{${k}}} is not a placeholder; use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`);
  }
  return out;
}

export const templateFields = templateBase
  .extend({ institutionId: uuid, kind: z.string().regex(/^[a-z_.]{2,40}$/), channel: z.enum(['email', 'sms', 'whatsapp']), language: z.enum(LANGUAGE_CODES).default('en') })
  .strict()
  .superRefine((t, ctx) => {
    for (const i of templateIssues(t, t.channel)) ctx.addIssue({ code: 'custom', path: [i.path], message: i.message });
  });
export const templateUpdate = templateBase.strict();
export const previewFields = z.strictObject({
  channel: z.enum(['email', 'sms', 'whatsapp']),
  subject: z.string().max(200).nullable().default(null),
  body: z.string().max(5000),
});
export const preferenceFields = z.strictObject({ kind: z.string().regex(/^[a-z_.]{2,40}$/), channel: z.enum(['email', 'sms', 'whatsapp']), enabled: z.boolean() });
export const languageFields = z.strictObject({ language: z.enum(LANGUAGE_CODES).nullable() });
export const deliveryQuery = z.object({
  institutionId: uuid,
  status: z.enum(['queued', 'sent', 'failed', 'skipped']).optional(),
  channel: z.enum(['email', 'sms', 'whatsapp']).optional(),
  kind: z.string().regex(/^[a-z_.]{2,40}$/).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

const TEMPLATE = `
  select t.id, t.version, t.institution_id as "institutionId", t.kind, e.label as "kindLabel", t.channel, t.language, t.subject, t.body,
         t.dlt_template_id as "dltTemplateId", t.wa_template_name as "waTemplateName", t.active, t.updated_at as "updatedAt", u.display_name as "updatedBy"
    from ntf.templates t join ntf.event_types e on e.kind = t.kind left join iam.users u on u.id = coalesce(t.updated_by, t.created_by)`;

/** Sample values for previews. */
const SAMPLE = {
  name: 'Asha Patil',
  title: 'Results published',
  body: 'Period 1 results are in your portal',
  link: '/portal/results',
  institution: 'Your institution',
};

const BATCH = 50;

/**
 * NTF-01 (email and SMS): templates per institution and kind of news, each user's choices, the
 * delivery log, and the background sender.
 */
@Injectable()
export class DeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Deliveries');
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

  // ------------------------------------------------------------ sending

  /** Sends what is due, in batches, until nothing is left. Returns how many were sent. */
  async dispatch(): Promise<{ sent: number; failed: number }> {
    if (this.sending) return { sent: 0, failed: 0 };
    this.sending = true;
    const out = { sent: 0, failed: 0 };
    try {
      for (;;) {
        const batch = await this.db.authTx(
          async (tx) => (await tx.query('select * from ntf.claim_deliveries($1, $2::ntf.channel[])', [BATCH, this.transport.channels()])).rows,
        );
        for (const d of batch) {
          const vals: Record<string, string> = { ...d.vals };
          if (vals.link) vals.link = `${this.config.WEB_BASE_URL.replace(/\/$/, '')}${vals.link}`;
          let ok = true;
          let ref = '';
          let error = '';
          try {
            ref = await this.transport.send({
              channel: d.channel,
              to: d.to_address,
              subject: d.subject ? renderTemplate(d.subject, vals).replace(/[\r\n]+/g, ' ') : undefined,
              body: renderTemplate(d.body, vals),
              dltTemplateId: d.dlt_template_id ?? undefined,
              waTemplateName: d.wa_template_name ?? undefined,
              language: d.language ?? undefined,
              parameters: d.channel === 'whatsapp' ? placeholderOrder(d.body).map((k) => vals[k] ?? '') : undefined,
            });
          } catch (e) {
            ok = false;
            error = (e as Error).message;
          }
          await this.db.authTx((tx) => tx.query('select ntf.finish_delivery($1, $2, $3, $4)', [d.id, ok, ref, error]));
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

  // ------------------------------------------------------------ templates

  eventTypes() {
    return this.db.authTx(async (tx) => ({
      data: (await tx.query('select kind, label, recipients, can_opt_out as "canOptOut" from ntf.event_types order by label')).rows,
      placeholders: PLACEHOLDERS,
      channels: this.transport.channels(),
      languages: LANGUAGES,
    }));
  }

  listTemplates(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId);
      return { data: (await tx.query(`${TEMPLATE} where t.institution_id = $1 order by e.label, t.channel`, [institutionId])).rows };
    });
  }

  createTemplate(access: AccessContext, input: z.infer<typeof templateFields>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      if (!(await tx.query('select 1 from ntf.event_types where kind = $1', [input.kind])).rowCount) {
        throw new Problem(422, 'validation', 'Validation failed', 'Unknown kind of notification');
      }
      const { rows } = await tx.query(
        `insert into ntf.templates (group_id, institution_id, kind, channel, language, subject, body, dlt_template_id, wa_template_name, active, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning id`,
        [t.groupId, input.institutionId, input.kind, input.channel, input.language, input.subject, input.body, input.dltTemplateId, input.waTemplateName, input.active, access.user.id],
      );
      return this.template(tx, rows[0].id);
    });
  }

  updateTemplate(access: AccessContext, id: string, version: number, input: TemplateBase) {
    return this.run(access, async (tx) => {
      const cur = await this.template(tx, id);
      await this.institution(tx, access, cur.institutionId);
      const issues = templateIssues(input, cur.channel);
      if (issues.length) throw unprocessable(issues.map((i) => i.message).join('. '), issues);
      const u = await tx.query(
        `update ntf.templates set subject = $3, body = $4, dlt_template_id = $5, wa_template_name = $6, active = $7, updated_by = $8 where id = $1 and version = $2`,
        [id, version, input.subject, input.body, input.dltTemplateId, input.waTemplateName, input.active, access.user.id],
      );
      if (!u.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return this.template(tx, id);
    });
  }

  preview(input: z.infer<typeof previewFields>) {
    const issues: string[] = [];
    for (const f of ['subject', 'body'] as const) {
      const k = unknownPlaceholder(input[f]);
      if (k !== undefined) issues.push(`{{${k}}} is not a placeholder`);
    }
    const vals = { ...SAMPLE, link: `${this.config.WEB_BASE_URL.replace(/\/$/, '')}${SAMPLE.link}` };
    const body = renderTemplate(input.body, vals);
    return {
      subject: input.subject ? renderTemplate(input.subject, vals) : null,
      body,
      length: body.length,
      // GSM-7 messages split at 153 characters, others (such as Hindi) at 67.
      smsParts: input.channel === 'sms' ? Math.max(1, Math.ceil(body.length / (/^[\x20-\x7E\n\r]*$/.test(body) ? 153 : 67))) : null,
      // WhatsApp: the values sent for the approved template's {{1}}, {{2}}, ...
      parameters: input.channel === 'whatsapp' ? placeholderOrder(input.body).map((k) => (vals as Record<string, string>)[k] ?? '') : null,
      issues,
    };
  }

  // ------------------------------------------------------------ preferences

  myPreferences(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select e.kind, e.label, e.can_opt_out as "canOptOut",
                coalesce((select p.enabled from ntf.preferences p where p.user_id = $1 and p.kind = e.kind and p.channel = 'email'), true) as email,
                coalesce((select p.enabled from ntf.preferences p where p.user_id = $1 and p.kind = e.kind and p.channel = 'sms'), true) as sms,
                coalesce((select p.enabled from ntf.preferences p where p.user_id = $1 and p.kind = e.kind and p.channel = 'whatsapp'), false) as whatsapp
           from ntf.event_types e order by e.label`,
        [access.user.id],
      );
      const me = (await tx.query('select email::text as email, mobile, preferred_language as language from iam.users where id = $1', [access.user.id])).rows[0];
      return { data: rows, hasEmail: !!me?.email, hasMobile: !!me?.mobile, channels: this.transport.channels(), language: me?.language ?? null, languages: LANGUAGES };
    });
  }

  setPreference(access: AccessContext, input: z.infer<typeof preferenceFields>) {
    return this.run(access, async (tx) => {
      if (!(await tx.query('select 1 from ntf.event_types where kind = $1', [input.kind])).rowCount) throw notFound('Kind of notification');
      await tx.query(
        `insert into ntf.preferences (user_id, kind, channel, enabled) values ($1, $2, $3, $4)
         on conflict (user_id, kind, channel) do update set enabled = excluded.enabled`,
        [access.user.id, input.kind, input.channel, input.enabled],
      );
      await tx.query(`select ops.log_event('ntf.preference_set', 'ntf.preferences', null, $1::jsonb)`, [JSON.stringify(input)]);
    });
  }

  /** The language a person's messages go out in; null for the institution's default. */
  setLanguage(access: AccessContext, language: string | null) {
    return this.run(access, async (tx) => {
      await tx.query('update iam.users set preferred_language = $2 where id = $1', [access.user.id, language]);
      await tx.query(`select ops.log_event('ntf.language_set', 'iam.users', $1, $2::jsonb)`, [access.user.id, JSON.stringify({ language })]);
    });
  }

  // ------------------------------------------------------------ delivery log

  deliveries(access: AccessContext, q: z.infer<typeof deliveryQuery> & { cursor?: string; limit: number }) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, q.institutionId, ['ntf.delivery.view', 'ntf.delivery.manage']);
      const { rows } = await tx.query(
        `select d.id, d.kind,
                coalesce(e.label, case d.kind when 'account.invite' then 'Account invite' when 'account.password_reset' then 'Password reset link' end) as "kindLabel", d.channel, d.language, d.status, d.skip_reason as "skipReason", d.to_masked as "to",
                u.display_name as "recipient", d.attempts, d.last_error as "lastError", d.provider_ref as "providerRef",
                d.created_at as "createdAt", d.sent_at as "sentAt", d.next_attempt_at as "nextAttemptAt"
           from ntf.deliveries d join iam.users u on u.id = d.user_id left join ntf.event_types e on e.kind = d.kind
          where d.institution_id = $1 and ($2::ntf.delivery_status is null or d.status = $2) and ($3::ntf.channel is null or d.channel = $3)
            and ($4::text is null or d.kind = $4)
            and ($5::date is null or d.created_at >= ($5::date::timestamp at time zone 'Asia/Kolkata'))
            and ($6::date is null or d.created_at < (($6::date + 1)::timestamp at time zone 'Asia/Kolkata'))
            and ($7::uuid is null or d.id < $7)
          order by d.id desc limit $8`,
        [q.institutionId, q.status ?? null, q.channel ?? null, q.kind ?? null, q.from ?? null, q.to ?? null, q.cursor ?? null, q.limit + 1],
      );
      const { rows: counts } = await tx.query(
        `select status, count(*)::int as n from ntf.deliveries where institution_id = $1 and created_at > now() - interval '7 days' group by status`,
        [q.institutionId],
      );
      return {
        ...toPage(rows, q.limit),
        lastSevenDays: Object.fromEntries(counts.map((c) => [c.status, c.n])),
        canManage: access.has('ntf.delivery.manage', t),
      };
    });
  }

  retry(access: AccessContext, id: string) {
    return this.run(access, async (tx) => {
      const { rows } = await tx.query('select institution_id from ntf.deliveries where id = $1', [id]);
      if (!rows[0]) throw notFound('Delivery');
      await this.institution(tx, access, rows[0].institution_id, ['ntf.delivery.manage']);
      await tx.query('select ntf.retry_delivery($1)', [id]);
    });
  }

  // ------------------------------------------------------------ helpers

  private async template(tx: Tx, id: string) {
    const { rows } = await tx.query(`${TEMPLATE} where t.id = $1`, [id]);
    if (!rows[0]) throw notFound('Template');
    return rows[0] as { institutionId: string; channel: Channel; version: number } & Record<string, unknown>;
  }

  private async institution(tx: Tx, access: AccessContext, institutionId: string, perms = ['ntf.template.manage']): Promise<Target & { groupId: string }> {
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
        if (code === 'P0002') throw notFound('Delivery');
        if (code === '23505') throw new Problem(409, 'conflict', 'Conflict', 'This institution already has a template for that kind, channel and language');
        if (code === '55000') throw new Problem(409, 'conflict', 'Conflict', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
