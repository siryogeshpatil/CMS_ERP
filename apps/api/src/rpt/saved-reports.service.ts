import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AccessContext } from '../auth/access';
import { AuthService } from '../auth/auth.service';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { Transport } from '../ntf/transport';
import { type FileOut, ReportsService, type RunQuery, runQuery } from './reports.service';

const RANGES = ['fixed', 'last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_year'] as const;
type Range = (typeof RANGES)[number];
const filters = runQuery.omit({ format: true }).strict();
const schedule = {
  frequency: z.enum(['none', 'daily', 'weekly', 'monthly']).default('none'),
  weekday: z.number().int().min(1).max(7).nullable().optional(),
  monthDay: z.number().int().min(1).max(28).nullable().optional(),
  sendHour: z.number().int().min(0).max(23).default(7),
  timezone: z.string().min(3).max(60).default('Asia/Kolkata'),
};
/** Colleagues who also get it, by email; each needs an account and the report's permission. */
const recipients = z.array(z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'an email address')).max(20);
export const savedCreate = z.strictObject({
  reportKey: z.string().regex(/^[a-z][a-z0-9_-]{1,40}$/),
  name: z.string().trim().min(2).max(100),
  filters: filters.default({}),
  dateRange: z.enum(RANGES).default('fixed'),
  format: z.enum(['xlsx', 'csv', 'pdf']).default('xlsx'),
  ...schedule,
  recipients: recipients.default([]),
});
export const savedPatch = z.strictObject({
  name: z.string().trim().min(2).max(100).optional(),
  filters: filters.optional(),
  dateRange: z.enum(RANGES).optional(),
  format: z.enum(['xlsx', 'csv', 'pdf']).optional(),
  frequency: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
  weekday: schedule.weekday,
  monthDay: schedule.monthDay,
  sendHour: z.number().int().min(0).max(23).optional(),
  timezone: z.string().min(3).max(60).optional(),
  recipients: recipients.optional(),
});

const COLS = `id, version, report_key as "reportKey", name, filters, date_range as "dateRange", format, frequency, weekday, month_day as "monthDay",
  send_hour as "sendHour", timezone, next_run_at as "nextRunAt", last_run_at as "lastRunAt", last_status as "lastStatus", last_error as "lastError",
  last_rows as "lastRows", created_at as "createdAt"`;
const FIELDS: Record<string, string> = {
  name: 'name', filters: 'filters', dateRange: 'date_range', format: 'format', frequency: 'frequency', weekday: 'weekday', monthDay: 'month_day',
  sendHour: 'send_hour', timezone: 'timezone',
};
const BATCH = 20;
const maskEmail = (e: string) => `${e.charAt(0)}***@${e.split('@')[1] ?? ''}`;

/** The date in a time zone, as YYYY-MM-DD. */
function localDate(tz: string, at = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
const shift = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The from and to dates of a relative range, on the given day. */
export function rangeDates(range: Range, today: string): { from?: string; to?: string } {
  const [y, m] = today.split('-').map(Number);
  const first = `${today.slice(0, 7)}-01`;
  switch (range) {
    case 'last_7_days':
      return { from: shift(today, -7), to: shift(today, -1) };
    case 'last_30_days':
      return { from: shift(today, -30), to: shift(today, -1) };
    case 'this_month':
      return { from: first, to: today };
    case 'last_month': {
      const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
      return { from: `${prev}-01`, to: shift(first, -1) };
    }
    case 'this_year':
      return { from: `${y}-01-01`, to: today };
    default:
      return {};
  }
}

/** RPT: saved filter sets, and saved reports that run on a schedule and arrive by email. */
@Injectable()
export class SavedReportsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('ScheduledReports');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DbService,
    private readonly reports: ReportsService,
    private readonly auth: AuthService,
    private readonly transport: Transport,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    const every = this.config.REPORT_SCHEDULE_SECONDS;
    if (!every) return;
    this.timer = setInterval(() => void this.runDue().catch((e) => this.log.error(`Scheduled reports failed: ${(e as Error).message}`)), every * 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ------------------------------------------------------------ the owner's saved reports

  list(access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      const rows = (await tx.query(`select ${COLS} from rpt.saved_reports where user_id = $1 order by name`, [access.user.id])).rows;
      for (const r of rows) r.recipients = await this.recipientsOf(tx, r.id);
      return { data: rows };
    });
  }

  create(access: AccessContext, input: z.infer<typeof savedCreate>) {
    this.validate(access, input.reportKey, input);
    return this.write(async (tx) => {
      const who = await this.checkRecipients(tx, access, input.reportKey, input.recipients);
      const { rows } = await tx.query(
        `insert into rpt.saved_reports (user_id, report_key, name, filters, date_range, format, frequency, weekday, month_day, send_hour, timezone, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $1, $1) returning ${COLS}`,
        [access.user.id, input.reportKey, input.name, JSON.stringify(input.filters), input.dateRange, input.format, input.frequency,
          input.weekday ?? null, input.monthDay ?? null, input.sendHour, input.timezone],
      );
      await this.setRecipients(tx, access, rows[0].id, who);
      return { ...rows[0], recipients: await this.recipientsOf(tx, rows[0].id) };
    }, access);
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof savedPatch>) {
    return this.write(async (tx) => {
      const cur = await this.get(tx, id);
      this.validate(access, cur.reportKey, { ...cur, ...input } as never);
      const { recipients: emails, ...fields } = input;
      const who = emails ? await this.checkRecipients(tx, access, cur.reportKey, emails) : null;
      const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
      const sets = [...entries.map(([k], i) => `${FIELDS[k]} = $${i + 3}`), 'updated_by = app.current_user_id()'];
      const { rows } = await tx.query(`update rpt.saved_reports set ${sets.join(', ')} where id = $1 and version = $2 returning ${COLS}`, [
        id, version, ...entries.map(([k, v]) => (k === 'filters' ? JSON.stringify(v) : v)),
      ]);
      if (!rows[0]) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      if (who) await this.setRecipients(tx, access, id, who);
      return { ...rows[0], recipients: await this.recipientsOf(tx, id) };
    }, access);
  }

  /** Saved reports colleagues send to the caller. */
  received(access: AccessContext) {
    return this.db.tx(access, async (tx) => ({
      data: (
        await tx.query(
          `select id, name, report_key as "reportKey", owner_name as "ownerName", frequency, weekday, month_day as "monthDay", send_hour as "sendHour",
                  timezone, format, next_run_at as "nextRunAt" from rpt.received()`,
        )
      ).rows,
    }));
  }

  /** A recipient stops receiving a colleague's saved report. */
  leave(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const d = await tx.query('delete from rpt.saved_report_recipients where saved_report_id = $1 and user_id = $2', [id, access.user.id]);
      if (!d.rowCount) throw notFound('Saved report');
    });
  }

  remove(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      await this.get(tx, id);
      const d = await tx.query('delete from rpt.saved_reports where id = $1 and version = $2', [id, version]);
      if (!d.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
    });
  }

  /** Runs a saved report now, with its relative dates worked out for today. */
  async run(access: AccessContext, id: string, format: RunQuery['format']) {
    const s = await this.db.tx(access, (tx) => this.get(tx, id));
    return this.reports.run(access, s.reportKey, this.query(s, format));
  }

  /** Sends a saved report to the owner now, as the schedule would. */
  async sendNow(access: AccessContext, id: string) {
    const s = await this.db.tx(access, (tx) => this.get(tx, id));
    await this.deliver(access, { id, name: s.name, reportKey: s.reportKey, filters: s.filters, dateRange: s.dateRange, format: s.format, timezone: s.timezone });
    return this.db.tx(access, async (tx) => ({ ...(await this.get(tx, id)), recipients: await this.recipientsOf(tx, id) }));
  }

  // ------------------------------------------------------------ the scheduler

  /** Sends the scheduled reports that are due. Returns how many were sent and how many failed. */
  async runDue(): Promise<{ sent: number; failed: number }> {
    if (this.running) return { sent: 0, failed: 0 };
    this.running = true;
    const out = { sent: 0, failed: 0 };
    try {
      for (;;) {
        const batch = await this.db.authTx(async (tx) => (await tx.query('select * from rpt.claim_due($1)', [BATCH])).rows);
        for (const r of batch) {
          try {
            if (!r.user_active) throw new Error('the owner’s account is not active');
            const access = await this.accessFor(r.user_id, r.email, r.display_name, r.mfa_enabled, r.id);
            await this.deliver(access, { id: r.id, name: r.name, reportKey: r.report_key, filters: r.filters, dateRange: r.date_range, format: r.format, timezone: r.timezone });
            out.sent += 1;
          } catch (e) {
            const msg = (e as Problem).getStatus?.() === 404 ? 'you no longer have access to this report' : (e as Error).message;
            await this.db.authTx((tx) => tx.query('select rpt.finish_run($1, false, $2, null)', [r.id, msg]));
            this.log.warn(`Scheduled report ${r.id} was not sent: ${msg}`);
            out.failed += 1;
          }
        }
        if (batch.length < BATCH) break;
      }
    } finally {
      this.running = false;
    }
    return out;
  }

  // ------------------------------------------------------------ helpers

  /**
   * Runs the report as the owner and emails it to the owner, then to each recipient, run with the
   * recipient's own access. A recipient who can no longer receive it is skipped, and the run says so.
   */
  private async deliver(
    access: AccessContext,
    s: { id: string; name: string; reportKey: string; filters: Record<string, unknown>; dateRange: Range; format: 'xlsx' | 'csv' | 'pdf'; timezone: string },
  ) {
    const f = await this.sendTo(access, s, null);
    const skipped: string[] = [];
    const list = await this.db.authTx(async (tx) => (await tx.query('select * from rpt.recipients_of($1)', [s.id])).rows);
    for (const r of list) {
      const masked = maskEmail(r.email);
      try {
        if (!r.user_active) throw new Error('account not active');
        await this.sendTo(await this.accessFor(r.user_id, r.email, r.display_name, r.mfa_enabled, s.id), s, access.user.displayName);
      } catch (e) {
        skipped.push(`${masked}: ${(e as Problem).getStatus?.() === 404 || (e as Problem).getStatus?.() === 403 ? 'no longer has access to this report' : (e as Error).message}`);
      }
    }
    const note = skipped.length ? `Not sent to ${skipped.join('; ')}` : null;
    await this.db.authTx((tx) => tx.query('select rpt.finish_run($1, true, $2, $3)', [s.id, note, f.rows ?? 0]));
  }

  /** Runs the report with someone's access and emails it to them; `from` names the owner when it is a colleague's. */
  private async sendTo(
    access: AccessContext,
    s: { id: string; name: string; reportKey: string; filters: Record<string, unknown>; dateRange: Range; format: 'xlsx' | 'csv' | 'pdf'; timezone: string },
    from: string | null,
  ) {
    const f = (await this.reports.run(access, s.reportKey, this.query(s, s.format), { scheduled: s.id })) as FileOut;
    const link = `${this.config.WEB_BASE_URL.replace(/\/$/, '')}/reports`;
    await this.transport.send({
      channel: 'email',
      to: access.user.email,
      subject: `${s.name}: ${f.title}`.replace(/[\r\n]+/g, ' '),
      body:
        `Hello ${access.user.displayName},\n\n` +
        (from ? `${from} has the saved report "${s.name}" sent to you; it is attached.` : `Your saved report "${s.name}" is attached.`) +
        `\n\n${(f.summary ?? []).join('\n')}\n\n` +
        `It was run with your access, so it holds only what you can see. It may contain personal data: keep it safe and do not forward it.\n\n` +
        (from ? `To stop receiving it, open the Reports page: ${link}\n` : `Change or stop this schedule on the Reports page: ${link}\n`),
      attachments: [{ filename: f.filename, content: f.content, contentType: f.mediaType }],
    });
    return f;
  }

  /** Someone's access as it is now, for running a report on their behalf. */
  private async accessFor(userId: string, email: string, displayName: string, mfaEnabled: boolean, savedId: string) {
    return new AccessContext(
      { id: userId, email, displayName, mfaEnabled },
      `schedule:${savedId}`,
      await this.auth.loadAssignments(userId),
      false,
      await this.auth.getMfaPermissions(),
      randomUUID(),
      null,
    );
  }

  /** Each email must be an active account, other than the owner's, that may run the report. */
  private async checkRecipients(tx: Tx, access: AccessContext, key: string, emails: string[]) {
    const out: { id: string }[] = [];
    const refused: string[] = [];
    for (const email of [...new Set(emails)]) {
      if (email === access.user.email.toLowerCase()) {
        refused.push(`${email}: you always get your own saved reports`);
        continue;
      }
      const u = (await tx.query('select * from rpt.find_recipient($1)', [email])).rows[0];
      let ok = false;
      if (u) {
        try {
          this.reports.check(await this.accessFor(u.id, u.email, u.display_name, u.mfa_enabled, 'check'), key, { format: 'json' } as RunQuery);
          ok = true;
        } catch {
          ok = false;
        }
      }
      if (ok) out.push({ id: u.id });
      else refused.push(`${email}: no active account here, or no permission to run this report`);
    }
    if (refused.length) throw unprocessable('Cannot send to these people', refused.map((message) => ({ path: 'recipients', message })));
    return out;
  }

  private async setRecipients(tx: Tx, access: AccessContext, id: string, who: { id: string }[]) {
    const ids = who.map((w) => w.id);
    await tx.query('delete from rpt.saved_report_recipients where saved_report_id = $1 and not (user_id = any($2::uuid[]))', [id, ids]);
    for (const u of ids) {
      await tx.query(
        'insert into rpt.saved_report_recipients (saved_report_id, user_id, created_by) values ($1, $2, $3) on conflict (saved_report_id, user_id) do nothing',
        [id, u, access.user.id],
      );
    }
  }

  private async recipientsOf(tx: Tx, id: string) {
    return (await tx.query('select email, display_name as "displayName" from rpt.recipients_of($1)', [id])).rows;
  }

  private query(s: { filters: Record<string, unknown>; dateRange: Range; timezone: string }, format: RunQuery['format']): RunQuery {
    const base = filters.parse(s.filters);
    if (s.dateRange === 'fixed') return { ...base, format };
    const { from: _f, to: _t, ...rest } = base;
    return { ...rest, ...rangeDates(s.dateRange, localDate(s.timezone)), format };
  }

  private validate(access: AccessContext, key: string, s: { filters: z.infer<typeof filters>; dateRange: Range; frequency: string; weekday?: number | null; monthDay?: number | null }) {
    if (s.dateRange !== 'fixed' && (s.filters.from || s.filters.to)) {
      throw unprocessable('Dates given twice', [{ path: 'filters', message: 'leave the dates out when the report uses a relative date range' }]);
    }
    if (s.frequency === 'weekly' && !s.weekday) throw unprocessable('Choose the day', [{ path: 'weekday', message: 'choose the day of the week to send it' }]);
    if (s.frequency === 'monthly' && !s.monthDay) throw unprocessable('Choose the day', [{ path: 'monthDay', message: 'choose the day of the month to send it' }]);
    const def = this.reports.check(access, key, { ...s.filters, format: 'json' });
    if (s.dateRange !== 'fixed' && !def.filters.includes('date')) {
      throw unprocessable('No dates', [{ path: 'dateRange', message: 'this report has no date filter' }]);
    }
  }

  private async get(tx: Tx, id: string) {
    const r = (await tx.query(`select ${COLS} from rpt.saved_reports where id = $1`, [id])).rows[0];
    if (!r) throw notFound('Saved report');
    return r;
  }

  private write<T>(fn: (tx: Tx) => Promise<T>, access: AccessContext) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict('You already have a saved report with this name');
        throw e;
      }
    });
  }
}
