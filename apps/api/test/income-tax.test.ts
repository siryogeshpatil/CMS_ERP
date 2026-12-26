import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { annualTax, type TaxRule } from '../src/pay/tax';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A enters this year's new and old regime rules itself. Faculty A (₹1,50,000 a month) stays
// on the default new regime; Neha (₹60,000 a month) chooses the old regime and declares 80C savings
// above its limit. Last month's payroll works out each one's income tax.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let neha: Client;
const ids: Record<string, string> = {};

const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const first = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
const MONTH = first.toISOString().slice(0, 7);
const m = first.getUTCMonth() + 1;
const FY = `${m >= 4 ? first.getUTCFullYear() : first.getUTCFullYear() - 1}-04-01`;
const LEFT = 12 - ((m + 12 - 4) % 12);

const NEW: TaxRule = {
  regime: 'new',
  standardDeduction: 75000,
  slabs: [
    { upTo: 400000, percent: 0 },
    { upTo: 800000, percent: 5 },
    { upTo: 1200000, percent: 10 },
    { upTo: 1600000, percent: 15 },
    { upTo: 2000000, percent: 20 },
    { upTo: 2400000, percent: 25 },
    { upTo: null, percent: 30 },
  ],
  rebateIncome: 1200000,
  rebateMax: 60000,
  marginalRelief: true,
  cessPercent: 4,
  deductions: [],
};
const OLD: TaxRule = {
  regime: 'old',
  standardDeduction: 50000,
  slabs: [
    { upTo: 250000, percent: 0 },
    { upTo: 500000, percent: 5 },
    { upTo: 1000000, percent: 20 },
    { upTo: null, percent: 30 },
  ],
  rebateIncome: 500000,
  rebateMax: 12500,
  marginalRelief: false,
  cessPercent: 4,
  deductions: [
    { code: '80C', label: 'Provident fund, LIC, PPF, tuition fees', cap: 150000 },
    { code: '80D', label: 'Health insurance', cap: 25000 },
  ],
};
const { regime: _n, ...newBody } = NEW;
const { regime: _o, ...oldBody } = OLD;

describe('working out a year’s tax', () => {
  it('applies the slabs, the rebate with marginal relief, and cess', () => {
    expect(annualTax(NEW, 1200000)).toBe(0);
    // ₹61,500 by the slabs, but no more than the ₹10,000 above the rebate limit, plus 4% cess.
    expect(annualTax(NEW, 1210000)).toBe(10400);
    expect(annualTax(NEW, 1600000)).toBe(124800);
    expect(annualTax(OLD, 500000)).toBe(0);
    expect(annualTax(OLD, 800000)).toBe(Math.round((12500 + 60000) * 1.04));
  });
});

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const nehaUser = await owner(async (c) => {
    const email = `neha-tax.${w.suffix.toLowerCase()}@example.test`;
    const id = (await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Neha Kulkarni', password_hash from iam.users where id = $2 returning id`, [email, w.users.facultyA.id])).rows[0].id;
    return { id, email };
  });
  await owner(async (c) => {
    const staff = async (user: string, code: string) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
           values ($1, $2, $3, $4, 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
          [w.groups.g1, w.institutions.a, user, code],
        )
      ).rows[0].id as string;
    ids.faculty = await staff(w.users.facultyA.id, 'T-1');
    ids.neha = await staff(nehaUser.id, 'T-2');
  });
  neha = await Client.signIn(t, nehaUser);
  const add = async (body: Record<string, unknown>) => (await instA.post('/payroll/components', { institutionId: w.institutions.a, ...body })).body.id as string;
  const basic = await add({ code: 'BASIC', name: 'Basic pay', kind: 'earning', calc: 'fixed', seq: 1 });
  const tds = await add({ code: 'TDS', name: 'Income tax', kind: 'deduction', calc: 'fixed', prorate: false, seq: 3 });
  await instA.post(`/payroll/staff/${ids.faculty}/structures`, { effectiveFrom: '2024-04-01', lines: [{ componentId: basic, amount: 150000 }, { componentId: tds, amount: 0 }] });
  await instA.post(`/payroll/staff/${ids.neha}/structures`, { effectiveFrom: '2024-04-01', lines: [{ componentId: basic, amount: 60000 }] });
});
afterAll(() => t?.close());

describe('income tax rules and declarations', () => {
  it('takes each year’s rules from the college and checks them', async () => {
    const post = (b: Record<string, unknown>) => instA.post('/payroll/tax-rules', { institutionId: w.institutions.a, fyStart: FY, ...b });
    expect((await post({ regime: 'new', ...newBody, slabs: [{ upTo: 400000, percent: 0 }, { upTo: 300000, percent: 5 }, { upTo: null, percent: 10 }] })).status).toBe(422);
    expect((await post({ regime: 'new', ...newBody, slabs: [{ upTo: 400000, percent: 0 }] })).status).toBe(422);
    expect((await post({ regime: 'new', ...newBody, rebateMax: null })).status).toBe(422);
    const n = await post({ regime: 'new', ...newBody, isDefault: true });
    expect(n.status, JSON.stringify(n.body)).toBe(201);
    expect((await post({ regime: 'new', ...newBody })).status).toBe(409);
    const o = await post({ regime: 'old', ...oldBody });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    expect((await instC.post('/payroll/tax-rules', { institutionId: w.institutions.a, fyStart: FY, regime: 'old', ...oldBody })).status).toBe(404);
    const list = await instA.get(`/payroll/tax-rules?institutionId=${w.institutions.a}`);
    expect(list.body.data.map((r: { regime: string; isDefault: boolean }) => [r.regime, r.isDefault])).toEqual([['new', true], ['old', false]]);
    ids.old = o.body.id;
    ids.oldVersion = String(o.body.version);
  });

  it('lets staff choose a regime and declare only what it allows', async () => {
    const mine = (await neha.get('/me/tax')).body.data;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ staffId: ids.neha, fyStart: FY, declaration: null });
    expect(mine[0].rules.map((r: { regime: string }) => r.regime)).toEqual(['new', 'old']);
    const put = (c: Client, staff: string, version: number, b: Record<string, unknown>) => c.putIf(`/me/tax/${staff}`, version, { fyStart: FY, ...b });
    expect((await put(neha, ids.neha, 0, { regime: 'new', items: [{ code: '80C', amount: 1000 }] })).status).toBe(422);
    expect((await put(neha, ids.neha, 0, { regime: 'old', items: [{ code: '80G', amount: 1000 }] })).status).toBe(422);
    expect((await put(neha, ids.faculty, 0, { regime: 'old' })).status).toBe(404);
    const ok = await put(neha, ids.neha, 0, { regime: 'old', items: [{ code: '80c', amount: 200000 }, { code: '80D', amount: 0 }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.version).toBe(1);
    expect((await put(neha, ids.neha, 0, { regime: 'old' })).status).toBe(412);
    const hr = await instA.get(`/payroll/tax-declarations?institutionId=${w.institutions.a}&fyStart=${FY}`);
    expect(hr.body.data.find((d: { staffId: string }) => d.staffId === ids.neha)).toMatchObject({ regime: 'old', items: [{ code: '80c', amount: 200000 }] });
    expect(hr.body.data.find((d: { staffId: string }) => d.staffId === ids.faculty).regime).toBeNull();
  });

  it('deducts each month’s share of the year’s tax only once the income tax component is chosen', async () => {
    const run = await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: MONTH });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    ids.run = run.body.id;
    let d = await instA.get(`/payroll/runs/${ids.run}`);
    const slip = (name: string) => d.body.payslips.find((p: { name: string }) => p.name === name);
    // Without the component chosen in the PF, ESI and tax details, the structure's amount stands.
    expect(slip('Neha Kulkarni').lines.find((l: { code: string }) => l.code === 'TDS')).toBeUndefined();

    const st = await instA.putIf('/payroll/statutory', 0, {
      institutionId: w.institutions.a, pfEstablishmentCode: null, pfWageCodes: [], pfEmployeeCode: null, pfEmployerPercent: null, epsPercent: null,
      pfWageCeiling: null, esiEmployerCode: null, esiWageCodes: [], esiEmployeeCode: null, tan: null, tdsCode: 'TDS',
    });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    expect((await instA.postIf(`/payroll/runs/${ids.run}/recalculate`, d.body.version)).status).toBe(200);
    d = await instA.get(`/payroll/runs/${ids.run}`);

    const facultyYear = annualTax(NEW, 150000 * LEFT - 75000);
    const fac = slip(d.body.payslips.find((p: { staffId: string }) => p.staffId === ids.faculty).name);
    const facTds = fac.lines.find((l: { code: string }) => l.code === 'TDS');
    expect(facTds.amount).toBe(Math.round(facultyYear / LEFT));
    expect(facTds.basis).toContain('New regime');
    expect(fac.net).toBe(150000 - facTds.amount);

    // Old regime: 80C counted up to its ₹1,50,000 limit.
    const nehaYear = annualTax(OLD, Math.max(0, 60000 * LEFT - 50000 - 150000));
    const n = slip('Neha Kulkarni').lines.find((l: { code: string }) => l.code === 'TDS');
    if (nehaYear > 0) {
      expect(n.amount).toBe(Math.round(nehaYear / LEFT));
      expect(n.basis).toContain('Old regime');
    } else expect(n).toBeUndefined();
  });

  it('counts tax already deducted this year in the next month', async () => {
    const d = await instA.get(`/payroll/runs/${ids.run}`);
    expect((await instA.postIf(`/payroll/runs/${ids.run}/finalise`, d.body.version)).status).toBe(200);
    const paid = d.body.payslips.find((p: { staffId: string }) => p.staffId === ids.faculty);
    const deducted = paid.lines.find((l: { code: string }) => l.code === 'TDS').amount;
    // Pretend this month's payroll is prepared too, if the year has a month left.
    if (LEFT > 1) {
      const next = await instA.post('/payroll/runs', { institutionId: w.institutions.a, month: today.slice(0, 7) });
      expect(next.status, JSON.stringify(next.body)).toBe(201);
      const nd = await instA.get(`/payroll/runs/${next.body.id}`);
      const tds = nd.body.payslips.find((p: { staffId: string }) => p.staffId === ids.faculty).lines.find((l: { code: string }) => l.code === 'TDS');
      const year = annualTax(NEW, 150000 + 150000 * (LEFT - 1) - 75000);
      expect(tds.amount).toBe(Math.round((year - deducted) / (LEFT - 1)));
    }
  });
});
