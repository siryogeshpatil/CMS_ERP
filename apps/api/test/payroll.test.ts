import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computePayslip } from '../src/pay/payroll.service';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A's own components: basic pay, DA and HRA as percentages of basic, PF at 12% of basic
// capped, and a fixed professional tax. Faculty A has a structure; Neha does not. Last month
// Faculty A was absent two days and took a half day.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hr: Client;
const ids: Record<string, string> = {};

const ist = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = ist(Date.now());
const first = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
const MONTH = first.toISOString().slice(0, 7);
const DAYS = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
const NEXT = (() => {
  const n = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1));
  return n.toISOString().slice(0, 7);
})();
const raw = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const hrUser = await owner(async (c) => {
    const email = `hr-pay.${w.suffix.toLowerCase()}@example.test`;
    const id = (await c.query(`insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
                     select $1, 'Harini HR', password_hash, mfa_enabled, mfa_secret_enc from iam.users where id = $2 returning id`, [email, w.users.instAdminA.id]))
      .rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('hr_admin'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email, totpSecret: w.users.instAdminA.totpSecret };
  });
  hr = await Client.signIn(t, hrUser);
  await owner(async (c) => {
    const g = w.groups.g1;
    const a = w.institutions.a;
    const neha = (await c.query(`insert into iam.users (email, display_name, password_hash) values ($1, 'Neha Kulkarni', 'x') returning id`, [`neha-pay.${w.suffix.toLowerCase()}@example.test`])).rows[0].id;
    const staff = async (user: string, code: string) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, department_id, category, employment, designation, joined_on)
           values ($1, $2, $3, $4, $5, 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
          [g, a, user, code, w.departments.a],
        )
      ).rows[0].id as string;
    ids.faculty = await staff(w.users.facultyA.id, 'EMP-1');
    ids.neha = await staff(neha, 'EMP-2');
    const d = (n: number) => `${MONTH}-${String(n).padStart(2, '0')}`;
    await c.query(`insert into hrm.attendance (group_id, institution_id, staff_id, on_date, status) values ($1, $2, $3, $4, 'absent'), ($1, $2, $3, $5, 'absent'), ($1, $2, $3, $6, 'half_day'), ($1, $2, $3, $7, 'present')`, [
      g, a, ids.faculty, d(5), d(6), d(7), d(8),
    ]);
  });
});
afterAll(async () => {
  await t?.close();
});

describe('working out a payslip', () => {
  const comp = (code: string, kind: 'earning' | 'deduction', calc: 'fixed' | 'percent', extra: Record<string, unknown> = {}) => ({
    id: code, code, name: code, kind, calc, percent: null, baseCodes: [], cap: null, prorate: true, seq: 0, active: true, ...extra,
  });
  it('prorates fixed pay for loss-of-pay days, works percentages from it, caps and rounds', () => {
    const r = computePayslip(
      [
        { component: comp('PF', 'deduction', 'percent', { percent: 12, baseCodes: ['BASIC'], cap: 1800 }), amount: null },
        { component: comp('DA', 'earning', 'percent', { percent: 50, baseCodes: ['BASIC'] }), amount: null },
        { component: comp('BASIC', 'earning', 'fixed'), amount: 30000 },
        { component: comp('PT', 'deduction', 'fixed', { prorate: false }), amount: 200 },
        { component: comp('OLD', 'earning', 'fixed', { active: false }), amount: 999 },
      ],
      30,
      27.5,
    );
    expect(r.lines.map((l) => [l.code, l.amount])).toEqual([
      ['BASIC', 27500],
      ['DA', 13750],
      ['PF', 1800],
      ['PT', 200],
    ]);
    expect(r).toMatchObject({ gross: 41250, deductions: 2000, net: 39250 });
    expect(r.lines[2].basis).toBe('12% of BASIC, at most 1,800');
  });
});

describe('payroll', () => {
  it('lets each college set its own components, and checks them', async () => {
    const add = (body: Record<string, unknown>) => instA.post('/payroll/components', { institutionId: w.institutions.a, ...body });
    ids.basic = (await add({ code: 'BASIC', name: 'Basic pay', kind: 'earning', calc: 'fixed', seq: 1 })).body.id;
    expect((await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50 })).status).toBe(422);
    expect((await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50, baseCodes: ['NOPE'] })).status).toBe(422);
    expect((await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50, baseCodes: ['DA'] })).status).toBe(422);
    ids.da = (await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50, baseCodes: ['basic'], seq: 2 })).body.id;
    ids.hra = (await add({ code: 'HRA', name: 'House rent allowance', kind: 'earning', calc: 'percent', percent: 10, baseCodes: ['BASIC'], seq: 3 })).body.id;
    ids.pf = (await add({ code: 'PF', name: 'Provident fund', kind: 'deduction', calc: 'percent', percent: 12, baseCodes: ['BASIC'], cap: 1800 })).body.id;
    ids.pt = (await add({ code: 'PT', name: 'Professional tax', kind: 'deduction', calc: 'fixed', prorate: false })).body.id;
    expect((await add({ code: 'pt', name: 'Again', kind: 'deduction', calc: 'fixed' })).status).toBe(409);
    expect((await add({ code: 'X', name: 'Fixed with a rate', kind: 'earning', calc: 'fixed', percent: 5 })).status).toBe(422);
    const list = await hr.get(`/payroll/components?institutionId=${w.institutions.a}`);
    expect(list.body.data.map((c: { code: string }) => c.code)).toEqual(['BASIC', 'DA', 'HRA', 'PF', 'PT']);
    expect((await instC.get(`/payroll/components?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await faculty.get(`/payroll/components?institutionId=${w.institutions.a}`)).status).toBe(403);
  });

  it('gives a staff member a salary structure from a date', async () => {
    const add = (lines: { componentId: string; amount?: number | null }[], effectiveFrom = '2024-04-01') => instA.post(`/payroll/staff/${ids.faculty}/structures`, { effectiveFrom, lines });
    expect((await add([{ componentId: ids.basic }])).status).toBe(422);
    expect((await add([{ componentId: ids.basic, amount: 30000 }, { componentId: ids.da, amount: 100 }])).status).toBe(422);
    const ok = await add([{ componentId: ids.basic, amount: 30000 }, { componentId: ids.da }, { componentId: ids.hra }, { componentId: ids.pf }, { componentId: ids.pt, amount: 200 }]);
    expect(ok.status).toBe(201);
    ids.structure = ok.body.id;
    expect((await add([{ componentId: ids.basic, amount: 1 }])).status).toBe(409);
    const s = await instA.get(`/payroll/structures?institutionId=${w.institutions.a}`);
    expect(s.body.data.find((x: { staffId: string }) => x.staffId === ids.faculty)).toMatchObject({ effectiveFrom: '2024-04-01', fixedEarnings: 30000 });
    expect(s.body.data.find((x: { staffId: string }) => x.staffId === ids.neha).structureId).toBeNull();
  });

  it('prepares last month from the structure and attendance, and lists staff left out', async () => {
    expect((await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: NEXT })).status).toBe(422);
    const r = await hr.post('/payroll/runs', { institutionId: w.institutions.a, month: MONTH });
    expect(r.status).toBe(201);
    ids.run = r.body.id;
    expect(r.body).toMatchObject({ status: 'draft', month: MONTH, canFinalise: false });
    expect(r.body.missing.map((m: { staffId: string }) => m.staffId)).toEqual([ids.neha]);
    const p = r.body.payslips[0];
    const basic = Math.round((30000 * (DAYS - 2.5)) / DAYS);
    expect(p).toMatchObject({ staffId: ids.faculty, daysInMonth: DAYS, lopDays: 2.5, payableDays: DAYS - 2.5 });
    expect(p.lines.map((l: { code: string; amount: number }) => [l.code, l.amount])).toEqual([
      ['BASIC', basic],
      ['DA', Math.round(basic * 0.5)],
      ['HRA', Math.round(basic * 0.1)],
      ['PF', 1800],
      ['PT', 200],
    ]);
    expect(p.net).toBe(basic + Math.round(basic * 0.5) + Math.round(basic * 0.1) - 2000);
    ids.payslip = p.id;
    expect((await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: MONTH })).status).toBe(409);
  });

  it('recalculates a draft after attendance changes, and only someone who may finalise issues it', async () => {
    await owner((c) => c.query(`delete from hrm.attendance where staff_id = $1 and status = 'half_day'`, [ids.faculty]));
    const run = await instA.get(`/payroll/runs/${ids.run}`);
    const re = await instA.postIf(`/payroll/runs/${ids.run}/recalculate`, run.body.version);
    expect(re.status).toBe(200);
    expect(re.body.payslips[0].lopDays).toBe(2);
    ids.payslip = re.body.payslips[0].id;
    expect((await hr.postIf(`/payroll/runs/${ids.run}/finalise`, re.body.version)).status).toBe(403);
    expect((await instA.postIf(`/payroll/runs/${ids.run}/finalise`, re.body.version - 1)).status).toBe(412);
    const fin = await instA.postIf(`/payroll/runs/${ids.run}/finalise`, re.body.version);
    expect(fin.status).toBe(200);
    expect(fin.body.status).toBe('finalised');
    expect((await instA.postIf(`/payroll/runs/${ids.run}/recalculate`, fin.body.version)).status).toBe(409);
    expect((await instA.postIf(`/payroll/runs/${ids.run}/cancel`, fin.body.version, { reason: 'Changed our mind' })).status).toBe(409);
    await expect(owner((c) => c.query('update pay.payslips set net = 1 where run_id = $1', [ids.run]))).rejects.toMatchObject({ code: '55000' });
    await expect(owner((c) => c.query('update pay.structure_lines set amount = 1 where structure_id = $1 and component_id = $2', [ids.structure, ids.basic]))).rejects.toMatchObject({ code: '55000' });
    const inbox = (await faculty.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === 'pay.payslip');
    expect(inbox).toHaveLength(1);
  });

  it('gives staff their payslip and the office a register', async () => {
    const mine = await faculty.get('/me/payslips');
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ id: ids.payslip, month: MONTH });
    const pdf = await raw(faculty, `/me/payslips/${ids.payslip}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await raw(hr, `/me/payslips/${ids.payslip}/pdf`)).status).toBe(404);
    const csv = await raw(hr, `/payroll/runs/${ids.run}/register?format=csv`);
    expect(csv.status).toBe(200);
    const text = (csv.body as Buffer).toString();
    expect(text).toContain('Provident fund');
    expect(text).toContain('EMP-1');
    expect((await raw(instC, `/payroll/payslips/${ids.payslip}/pdf`)).status).toBe(404);
  });

  it('cancels a draft with a reason so the month can be prepared again', async () => {
    const other = await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: today.slice(0, 7) });
    expect(other.status).toBe(201);
    expect((await instA.postIf(`/payroll/runs/${other.body.id}/cancel`, other.body.version, { reason: 'No' })).status).toBe(422);
    expect((await instA.postIf(`/payroll/runs/${other.body.id}/cancel`, other.body.version, { reason: 'Prepared too early' })).body.status).toBe('cancelled');
    expect((await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: today.slice(0, 7) })).status).toBe(201);
  });
});
