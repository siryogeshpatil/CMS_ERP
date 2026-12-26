import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// Faculty A is paid basic pay with DA at 50% of basic and PF at 12% of basic: ₹40,000 basic for
// the two months before last. A revision down to ₹30,000 from the first of those months is entered
// afterwards, so last month's payroll recovers what was overpaid and gives back the PF deducted on
// it. A deeper cut would take more than the month's pay: the payroll recovers only down to a net pay
// of nothing and carries the rest to the next payroll.
let t: TestApp;
let w: World;
let instA: Client;
const ids: Record<string, string> = {};
const ist = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = ist(Date.now());
const month = (back: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 7);
const M3 = month(3);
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
         values ($1, $2, $3, 'RC-1', 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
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

describe('recovering salary overpaid before a revision that lowered it', () => {
  it('recovers the overpaid earnings and gives back the PF deducted on them', async () => {
    expect((await structure(40000, '2024-04-01')).status).toBe(201);
    for (const m of [M3, M2]) expect(await payroll(m, true)).toMatchObject({ gross: 60000, deductions: 4800 });
    expect((await structure(30000, `${M3}-01`)).status).toBe(201);
    const s = await payroll(M1, false);
    // This month 30,000 + 15,000; each of the two months was overpaid 60,000 - 45,000.
    expect(line(s.lines, 'ARREARS')).toMatchObject({ kind: 'earning', amount: -30000 });
    expect(line(s.lines, 'ARREARS')!.basis).toMatch(/^Pay revised down for .*\(−15,000\)/);
    // PF this month is 3,600, less the 1,200 a month deducted too much.
    expect(line(s.lines, 'PF')).toMatchObject({ amount: 3600 - 2400 });
    expect(line(s.lines, 'PF')!.basis).toContain('2,400 less for the months recovered');
    expect(s).toMatchObject({ gross: 15000, deductions: 1200, net: 13800 });
  });

  it('never takes the net pay below zero, and recovers the rest in the next payroll', async () => {
    expect((await structure(5000, `${M3}-02`)).status).toBe(201);
    const run = (await instA.get(`/payroll/runs?institutionId=${w.institutions.a}`)).body.data.find((r: { month: string }) => r.month === M1);
    const re = await instA.postIf(`/payroll/runs/${run.id}/recalculate`, run.version);
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    const s = re.body.payslips.find((p: { staffId: string }) => p.staffId === ids.staff) as { gross: number; net: number; lines: Line[] };
    // 7,500 this month; 52,500 overpaid in each month, of which the PF of 4,200 a month comes back.
    expect(s).toMatchObject({ gross: 0, net: 0 });
    expect(line(s.lines, 'ARREARS')).toMatchObject({ amount: -7500 });
    expect(line(s.lines, 'PF')).toMatchObject({ amount: 0 });
    expect((await instA.postIf(`/payroll/runs/${run.id}/finalise`, re.body.version)).status).toBe(200);

    // Next month: what is left (52,500 x 2 less the 15,300 recovered) is taken, again only down to nothing.
    const next = await payroll(M0, false);
    expect(next).toMatchObject({ gross: 600, net: 0 });
    expect(line(next.lines, 'ARREARS')).toMatchObject({ amount: -6900 });
  });
});
