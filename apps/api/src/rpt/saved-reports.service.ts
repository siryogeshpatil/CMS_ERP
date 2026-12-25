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
export const savedCreate = z.strictObject({
  reportKey: z.string().regex(/^[a-z][a-z0-9_-]{1,40}$/),
  name: z.string().trim().min(2).max(100),
  filters: filters.default({}),
  dateRange: z.enum(RANGES).default('fixed'),
  format: z.enum(['xlsx', 'csv', 'pdf']).default('xlsx'),
  ...schedule,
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
});

const COLS = `id, version, report_key as "reportKey", name, filters, date_range as "dateRange", format, frequency, weekday, month_day as "monthDay",
  send_hour as "sendHour", timezone, next_run_at as "nextRunAt", last_run_at as "lastRunAt", last_status as "lastStatus", last_error as "lastError",
  last_rows as "lastRows", created_at as "createdAt"`;
const FIELDS: Record<string, string> = {
  name: 'name', filters: 'filters', dateRange: 'date_range', format: 'format', frequency: 'frequency', weekday: 'weekday', monthDay: 'month_day',
  sendHour: 'send_hour', timezone: 'timezone',
};
const BATCH = 20;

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
    return this.db.tx(access, async (tx) => ({
      data: (await tx.query(`select ${COLS} from rpt.saved_reports where user_id = $1 order by name`, [access.user.id])).rows,
    }));
  }

  create(access: AccessContext, input: z.infer<typeof savedCreate>) {
    this.validate(access, input.reportKey, input);
    return this.write(async (tx) => {
      const { rows } = await tx.query(
        `insert into rpt.saved_reports (user_id, report_key, name, filters, date_range, format, frequency, weekday, month_day, send_hour, timezone, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $1, $1) returning ${COLS}`,
        [access.user.id, input.reportKey, input.name, JSON.stringify(input.filters), input.dateRange, input.format, input.frequency,
          input.weekday ?? null, input.monthDay ?? null, input.sendHour, input.timezone],
      );
      return rows[0];
    }, access);
  }

  update(access: AccessContext, id: string, version: number, input: z.infer<typeof savedPatch>) {
    return this.write(async (tx) => {
      const cur = await this.get(tx, id);
      this.validate(access, cur.reportKey, { ...cur, ...input } as never);
      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      const sets = [...entries.map(([k], i) => `${FIELDS[k]} = $${i + 3}`), 'updated_by = app.current_user_id()'];
      const { rows } = await tx.query(`update rpt.saved_reports set ${sets.join(', ')} where id = $1 and version = $2 returning ${COLS}`, [
        id, version, ...entries.map(([k, v]) => (k === 'filters' ? JSON.stringify(v) : v)),
      ]);
      if (!rows[0]) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return rows[0];
    }, access);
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
    return this.db.tx(access, (tx) => this.get(tx, id));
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
            const access = new AccessContext(
              { id: r.user_id, email: r.email, displayName: r.display_name, mfaEnabled: r.mfa_enabled },
              `schedule:${r.id}`,
              await this.auth.loadAssignments(r.user_id),
              false,
              await this.auth.getMfaPermissions(),
              randomUUID(),
              null,
            );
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

  /** Runs the report as the owner and emails the file to the owner's own address. */
  private async deliver(
    access: AccessContext,
    s: { id: string; name: string; reportKey: string; filters: Record<string, unknown>; dateRange: Range; format: 'xlsx' | 'csv' | 'pdf'; timezone: string },
  ) {
    const f = (await this.reports.run(access, s.reportKey, this.query(s, s.format), { scheduled: s.id })) as FileOut;
    const link = `${this.config.WEB_BASE_URL.replace(/\/$/, '')}/reports`;
    await this.transport.send({
      channel: 'email',
      to: access.user.email,
      subject: `${s.name}: ${f.title}`.replace(/[\r\n]+/g, ' '),
      body:
        `Hello ${access.user.displayName},\n\nYour saved report "${s.name}" is attached.\n\n${(f.summary ?? []).join('\n')}\n\n` +
        `It was run with your access, so it holds only what you can see. It may contain personal data: keep it safe and do not forward it.\n\n` +
        `Change or stop this schedule on the Reports page: ${link}\n`,
      attachments: [{ filename: f.filename, content: f.content, contentType: f.mediaType }],
    });
    await this.db.authTx((tx) => tx.query('select rpt.finish_run($1, true, null, $2)', [s.id, f.rows ?? 0]));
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
