import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// Faculty A is paid basic pay with DA at 50% of basic and PF at 12% of basic. Two months ago was paid
// on ₹30,000 basic. A revision to ₹33,000 from the start of that month is entered afterwards, so
// last month's payroll pays one month of arrears; a second revision to ₹34,000 from the same date
// then makes this month's payroll pay only the further difference, for both months.
let t: TestApp;
let w: World;
let instA: Client;
const ids: Record<string, string> = {};
const ist = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = ist(Date.now());
const month = (back: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 7);
const M2 = month(2);
const M1 = month(1);
const M0 = month(0);
type Line = { code: string; kind: string; amount: number; basis?: string };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  ids.staff = await owner(async (c) =>
    (
      await c.query(
        `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
         values ($1, $2, $3, 'AR-1', 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
        [w.groups.g1, w.institutions.a, w.users.facultyA.id],
      )
    ).rows[0].id,
  );
  const add = async (body: Record<string, unknown>) => (await instA.post('/payroll/components', { institutionId: w.institutions.a, ...body })).body.id as string;
  ids.basic = await add({ code: 'BASIC', name: 'Basic pay', kind: 'earning', calc: 'fixed', seq: 1 });
  ids.da = await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50, baseCodes: ['BASIC'], seq: 2 });
  ids.pf = await add({ code: 'PF', name: 'Provident fund', kind: 'deduction', calc: 'percent', percent: 12, baseCodes: ['BASIC'] });
});
afterAll(() => t?.close());

const structure = (basic: number, effectiveFrom: string) =>
  instA.post(`/payroll/staff/${ids.staff}/structures`, { effectiveFrom, lines: [{ componentId: ids.basic, amount: basic }, { componentId: ids.da }, { componentId: ids.pf }] });
const payroll = async (m: string, finalise: boolean) => {
  const r = await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: m });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const slip = r.body.payslips.find((p: { staffId: string }) => p.staffId === ids.staff) as { gross: number; deductions: number; net: number; lines: Line[] };
  if (finalise) expect((await instA.postIf(`/payroll/runs/${r.body.id}/finalise`, r.body.version)).status).toBe(200);
  return slip;
};
const line = (lines: Line[], code: string) => lines.find((l) => l.code === code);

describe('arrears after a revision from an earlier date', () => {
  it('pays nothing extra while no earlier month is revised', async () => {
    expect((await structure(30000, '2024-04-01')).status).toBe(201);
    const s = await payroll(M2, true);
    expect(s).toMatchObject({ gross: 45000, deductions: 3600 });
    expect(line(s.lines, 'ARREARS')).toBeUndefined();
  });

  it('pays the difference for a month already paid, with the PF on it', async () => {
    expect((await structure(33000, `${M2}-01`)).status).toBe(201);
    const s = await payroll(M1, true);
    // This month on the new pay: 33,000 + 16,500; plus arrears for M2: 49,500 - 45,000.
    expect(line(s.lines, 'ARREARS')).toMatchObject({ kind: 'earning', amount: 4500 });
    expect(line(s.lines, 'ARREARS')!.basis).toContain('(4,500)');
    expect(line(s.lines, 'PF')).toMatchObject({ amount: 3960 + 360 });
    expect(line(s.lines, 'PF')!.basis).toContain('360 on arrears');
    expect(s).toMatchObject({ gross: 49500 + 4500, deductions: 4320, net: 54000 - 4320 });
  });

  it('settles each month once, and a further revision pays only what is still owed', async () => {
    expect((await structure(34000, `${M2}-01`)).status).toBe(400 + 9); // same date: one structure per date
    expect((await structure(34000, `${M2}-02`)).status).toBe(201);
    const s = await payroll(M0, false);
    // M2 is now paid in two parts: its 1st on 33,000 and the rest on 34,000, less 45,000 paid and
    // 4,500 settled; M1: 51,000 - 49,500 paid = 1,500.
    const days = new Date(Date.UTC(Number(M2.slice(0, 4)), Number(M2.slice(5, 7)), 0)).getUTCDate();
    const b1 = Math.round(33000 / days);
    const b2 = Math.round((34000 * (days - 1)) / days);
    const m2 = b1 + Math.round(b1 / 2) + b2 + Math.round(b2 / 2) - 45000 - 4500;
    const pf2 = Math.round(b1 * 0.12) + Math.round(b2 * 0.12) - 3600 - 360;
    expect(line(s.lines, 'ARREARS')).toMatchObject({ amount: m2 + 1500 });
    expect(line(s.lines, 'PF')).toMatchObject({ amount: 4080 + pf2 + 120 });
    // A draft settles nothing: recalculating gives the same again.
    const run = (await instA.get(`/payroll/runs?institutionId=${w.institutions.a}`)).body.data.find((r: { month: string }) => r.month === M0);
    const re = await instA.postIf(`/payroll/runs/${run.id}/recalculate`, run.version);
    expect(line(re.body.payslips.find((p: { staffId: string }) => p.staffId === ids.staff).lines, 'ARREARS')).toMatchObject({ amount: line(s.lines, 'ARREARS')!.amount });
  });
});
