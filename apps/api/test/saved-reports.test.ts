import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Transport } from '../src/ntf/transport';
import { rangeDates, SavedReportsService } from '../src/rpt/saved-reports.service';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let transport: Transport;
let scheduler: SavedReportsService;
const ids: Record<string, string> = {};
const due = (id: string) => owner((c) => c.query(`update rpt.saved_reports set next_run_at = now() - interval '1 minute' where id = $1`, [id]));
const mailsTo = (email: string) => transport.outbox.filter((m) => m.to === email);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  transport = t.app.get(Transport);
  scheduler = t.app.get(SavedReportsService);
  await seedClass(t, w);
});
afterAll(() => t.close());

describe('relative dates', () => {
  it('works out the period just ended', () => {
    expect(rangeDates('last_7_days', '2026-03-10')).toEqual({ from: '2026-03-03', to: '2026-03-09' });
    expect(rangeDates('last_month', '2026-03-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(rangeDates('last_month', '2026-01-05')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(rangeDates('this_month', '2026-03-10')).toEqual({ from: '2026-03-01', to: '2026-03-10' });
    expect(rangeDates('fixed', '2026-03-10')).toEqual({});
  });
});

describe('saved reports', () => {
  it('saves a report with its filters, privately, for the reports the user may run', async () => {
    const r = await instA.post('/saved-reports', {
      reportKey: 'students', name: 'College A admissions this year', filters: { institutionId: w.institutions.a }, dateRange: 'this_year',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ reportKey: 'students', dateRange: 'this_year', format: 'xlsx', frequency: 'none', nextRunAt: null });
    ids.saved = r.body.id;
    ids.version = String(r.body.version);

    expect((await instA.post('/saved-reports', { reportKey: 'students', name: 'College A admissions this year' })).status).toBe(409);
    expect((await instA.post('/saved-reports', { reportKey: 'nothing', name: 'Nothing here' })).status).toBe(404);
    expect((await faculty.post('/saved-reports', { reportKey: 'fee-collection', name: 'Fees' })).status).toBe(404);
    expect((await instA.post('/saved-reports', { reportKey: 'students', name: 'Twice', dateRange: 'last_month', filters: { from: '2026-01-01' } })).status).toBe(422);
    expect((await instA.post('/saved-reports', { reportKey: 'students', name: 'Odd filter', filters: { colour: 'red' } })).status).toBe(422);
    expect((await instA.post('/saved-reports', { reportKey: 'students', name: 'Weekly', frequency: 'weekly' })).status).toBe(422);
    expect((await instA.post('/saved-reports', { reportKey: 'students', name: 'Zone', frequency: 'daily', timezone: 'Mars/Olympus' })).status).toBe(422);

    expect((await instB.get('/saved-reports')).body.data).toEqual([]);
    expect((await instB.get(`/saved-reports/${ids.saved}/run`)).status).toBe(404);
    expect((await instB.patch(`/saved-reports/${ids.saved}`, { name: 'Mine now' }, ids.version)).status).toBe(404);

    const run = await instA.get(`/saved-reports/${ids.saved}/run`);
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.filters.map((f: { label: string }) => f.label)).toEqual(['Admitted on', 'Institution']);
    expect(run.body.total).toBeGreaterThan(0);
  });

  it('schedules a report and emails it to the owner with their access', async () => {
    const before = Date.now();
    const s = await instA.patch(`/saved-reports/${ids.saved}`, { frequency: 'weekly', weekday: 1, sendHour: 8, format: 'csv' }, ids.version);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const next = new Date(s.body.nextRunAt);
    expect(next.getTime()).toBeGreaterThan(before);
    expect(next.getTime() - before).toBeLessThanOrEqual(7 * 86_400_000);
    const ist = new Date(next.getTime() + 330 * 60_000);
    expect([ist.getUTCDay(), ist.getUTCHours(), ist.getUTCMinutes()]).toEqual([1, 8, 0]); // Monday 08:00 IST

    await due(ids.saved);
    expect(await scheduler.runDue()).toEqual({ sent: 1, failed: 0 });
    expect(await scheduler.runDue()).toEqual({ sent: 0, failed: 0 }); // taken once
    const [mail] = mailsTo(w.users.instAdminA.email);
    expect(mail.subject).toBe('College A admissions this year: Student register');
    expect(mail.body).toMatch(/run with your access/);
    expect(mail.attachments?.[0].filename).toMatch(/^students-.*\.csv$/);
    expect(mail.attachments?.[0].content.toString('utf8')).toMatch(/Enrolment no.,Student/);

    const mine = (await instA.get('/saved-reports')).body.data[0];
    expect(mine).toMatchObject({ lastStatus: 'sent', lastError: null });
    expect(mine.lastRows).toBeGreaterThan(0);
    expect(new Date(mine.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    const logged = await owner(async (c) =>
      (await c.query(`select after from ops.audit_logs where action = 'rpt.report_run' and after ->> 'scheduled' = $1`, [ids.saved])).rows,
    );
    expect(logged).toHaveLength(1);

    const now = await instA.post(`/saved-reports/${ids.saved}/send`);
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect(mailsTo(w.users.instAdminA.email)).toHaveLength(2);
  });

  it('sends nothing once the owner has lost access, and says why', async () => {
    const userId = await owner(async (c) => (await c.query('select id from iam.users where email = $1', [w.users.instAdminA.email])).rows[0].id);
    await owner((c) => c.query('update iam.user_role_assignments set revoked_at = now() where user_id = $1', [userId]));
    await due(ids.saved);
    expect(await scheduler.runDue()).toEqual({ sent: 0, failed: 1 });
    expect(mailsTo(w.users.instAdminA.email)).toHaveLength(2);
    const row = await owner(async (c) => (await c.query('select last_status, last_error from rpt.saved_reports where id = $1', [ids.saved])).rows[0]);
    expect(row).toEqual({ last_status: 'failed', last_error: 'you no longer have access to this report' });
  });
});
