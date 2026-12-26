import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// Faculty A is paid basic pay with PF at 12% of basic, at most ₹1,800 a month. The month before
// last is paid on ₹30,000; then a revision to ₹36,000 from the 11th of that month and another to
// ₹40,000 from the 16th of last month are entered. Last month is paid in two parts, the PF cap is
// shared between them, a day's absence counts in its own part, and the month before last gets
// arrears for its days from the 11th.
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
         values ($1, $2, $3, 'MM-1', 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
        [w.groups.g1, w.institutions.a, w.users.facultyA.id],
      )
    ).rows[0].id,
  );
  const add = async (body: Record<string, unknown>) => (await instA.post('/payroll/components', { institutionId: w.institutions.a, ...body })).body.id as string;
  ids.basic = await add({ code: 'BASIC', name: 'Basic pay', kind: 'earning', calc: 'fixed', seq: 1 });
  ids.pf = await add({ code: 'PF', name: 'Provident fund', kind: 'deduction', calc: 'percent', percent: 12, baseCodes: ['BASIC'], cap: 1800 });
});
afterAll(() => t?.close());

const structure = (basic: number, effectiveFrom: string) =>
  instA.post(`/payroll/staff/${ids.staff}/structures`, { effectiveFrom, lines: [{ componentId: ids.basic, amount: basic }, { componentId: ids.pf }] });
const payroll = async (m: string, finalise: boolean) => {
  ids.lastRun = '';
  const r = await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: m });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const slip = r.body.payslips.find((p: { staffId: string }) => p.staffId === ids.staff) as { gross: number; deductions: number; net: number; lines: Line[] };
  ids.lastRun = r.body.id;
  if (finalise) expect((await instA.postIf(`/payroll/runs/${r.body.id}/finalise`, r.body.version)).status).toBe(200);
  return slip;
};
const line = (lines: Line[], code: string) => lines.find((l) => l.code === code);

const daysOf = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

describe('a revision that starts in the middle of a month', () => {
  it('pays each part of the month on its own structure, sharing caps between the parts', async () => {
    expect((await structure(30000, '2024-04-01')).status).toBe(201);
    expect(await payroll(M2, true)).toMatchObject({ gross: 30000, deductions: 1800 });
    expect((await structure(36000, `${M2}-11`)).status).toBe(201);
    expect((await structure(40000, `${M1}-16`)).status).toBe(201);
    await owner((c) =>
      c.query(`insert into hrm.attendance (group_id, institution_id, staff_id, on_date, status) values ($1, $2, $3, $4, 'absent')`, [w.groups.g1, w.institutions.a, ids.staff, `${M1}-20`]),
    );
    const s = await payroll(M1, false);
    const d1 = daysOf(M1);
    const first = Math.round((36000 * 15) / d1);
    const second = Math.round((40000 * (d1 - 16)) / d1);
    const basic = line(s.lines, 'BASIC')!;
    expect(basic.amount).toBe(first + second);
    expect(basic.basis).toContain(`for 1–15 `);
    expect(basic.basis).toContain(`for 16–${d1} `);
    // PF is capped at 1,800 for the month, shared by days: never twice the cap.
    const pf = line(s.lines, 'PF')!;
    expect(pf.amount).toBe(Math.round((1800 * 15) / d1) + Math.round((1800 * (d1 - 15)) / d1));
    expect(pf.basis).toContain('12% of BASIC');

    // The month before last: 10 days on 30,000 and the rest on 36,000, less the 30,000 paid.
    const d2 = daysOf(M2);
    const arrears = line(s.lines, 'ARREARS')!;
    expect(arrears.amount).toBe(Math.round((30000 * 10) / d2) + Math.round((36000 * (d2 - 10)) / d2) - 30000);
  });

  it('keeps every structure a finalised month used, in any part of it', async () => {
    const run = (await instA.get(`/payroll/runs?institutionId=${w.institutions.a}`)).body.data.find((r: { month: string }) => r.month === M1);
    expect((await instA.postIf(`/payroll/runs/${run.id}/finalise`, run.version)).status).toBe(200);
    const err = await owner(async (c) => {
      const used = (await c.query(`select id from pay.structures where staff_id = $1 and effective_from = $2`, [ids.staff, `${M2}-11`])).rows[0].id;
      return c.query(`update pay.structure_lines set amount = amount + 1 where structure_id = $1`, [used]).then(() => null, (e: Error) => e.message);
    });
    expect(err).toContain('a finalised payroll used this structure');
    // Nothing more is owed for either month.
    const next = await payroll(M0, false);
    expect(line(next.lines, 'ARREARS')).toBeUndefined();
    expect(line(next.lines, 'BASIC')!.amount).toBe(40000);
  });
});
