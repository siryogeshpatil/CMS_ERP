import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

// The college's day, not the database server's (UTC), decides what is today. Pago Pago (UTC-11)
// and Kiritimati (UTC+14) are never both on the UTC date, so one of them always differs from it.
let t: TestApp;
let w: World;
let instA: Client;
let ids: Record<string, string>;
const dateIn = (tz: string) => new Date().toLocaleDateString('en-CA', { timeZone: tz });
const utc = () => new Date().toISOString().slice(0, 10);
const TZ = dateIn('Pacific/Kiritimati') !== utc() ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  await owner((c) => c.query('update org.institutions set timezone = $2 where id = $1', [w.institutions.a, TZ]));
  ids = await seedClass(t, w);
});
afterAll(async () => {
  await t?.close();
});

describe("dates follow the college's time zone", () => {
  it('dates a new invoice on the college’s day', async () => {
    expect(dateIn(TZ)).not.toBe(utc());
    const { rows } = await owner((c) => c.query(`select issued_on::text as d, app.today(institution_id)::text as today from fin.invoices where enrolment_id = $1`, [ids.Chitra]));
    expect(rows[0]).toEqual({ d: dateIn(TZ), today: dateIn(TZ) });
  });

  it('counts days overdue from the college’s day in the dues report', async () => {
    const due = new Date(Date.parse(`${dateIn(TZ)}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
    await owner((c) => c.query('update fin.invoices set due_date = $2 where enrolment_id = $1', [ids.Chitra, due]));
    const res = await instA.get(`/reports/fee-dues?institutionId=${w.institutions.a}`);
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { daysOverdue: number }) => r.daysOverdue)).toEqual([3]);
  });
});
