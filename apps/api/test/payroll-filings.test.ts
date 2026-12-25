import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A pays Faculty A ₹30,000 basic and Neha ₹15,000 basic, with DA at half of basic, PF at 12%
// of basic, ESI for Neha and income tax for Faculty A. It enters its PF and ESI codes and the rates
// that apply to it, then makes last month's PF, ESI, TDS and bank files from the finalised payroll.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let hr: Client;
const ids: Record<string, string> = {};

const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const MONTH = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
const raw = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const ACCOUNT = '001234567890';

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  const hrUser = await owner(async (c) => {
    const email = `hr-filings.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(
        `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
         select $1, 'Harini HR', password_hash, mfa_enabled, mfa_secret_enc from iam.users where id = $2 returning id`,
        [email, w.users.instAdminA.id],
      )
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id,
      await w.roleId('hr_admin'),
      w.groups.g1,
      w.institutions.a,
    ]);
    return { id, email, totpSecret: w.users.instAdminA.totpSecret };
  });
  hr = await Client.signIn(t, hrUser);
  await owner(async (c) => {
    const neha = (await c.query(`insert into iam.users (email, display_name, password_hash) values ($1, 'Neha Kulkarni', 'x') returning id`, [`neha-f.${w.suffix.toLowerCase()}@example.test`])).rows[0].id;
    const staff = async (user: string, code: string) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
           values ($1, $2, $3, $4, 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
          [w.groups.g1, w.institutions.a, user, code],
        )
      ).rows[0].id as string;
    ids.faculty = await staff(w.users.facultyA.id, 'EMP-1');
    ids.neha = await staff(neha, 'EMP-2');
  });
  const add = async (body: Record<string, unknown>) => (await instA.post('/payroll/components', { institutionId: w.institutions.a, ...body })).body.id as string;
  const basic = await add({ code: 'BASIC', name: 'Basic pay', kind: 'earning', calc: 'fixed', seq: 1 });
  const da = await add({ code: 'DA', name: 'Dearness allowance', kind: 'earning', calc: 'percent', percent: 50, baseCodes: ['BASIC'], seq: 2 });
  const pf = await add({ code: 'EPF', name: 'Provident fund', kind: 'deduction', calc: 'percent', percent: 12, baseCodes: ['BASIC'], seq: 1 });
  const esi = await add({ code: 'ESI', name: 'ESI', kind: 'deduction', calc: 'percent', percent: 0.75, baseCodes: ['BASIC', 'DA'], seq: 2 });
  const tds = await add({ code: 'TDS', name: 'Income tax', kind: 'deduction', calc: 'fixed', prorate: false, seq: 3 });
  const structure = (staff: string, lines: { componentId: string; amount?: number }[]) => instA.post(`/payroll/staff/${staff}/structures`, { effectiveFrom: '2024-04-01', lines });
  expect((await structure(ids.faculty, [{ componentId: basic, amount: 30000 }, { componentId: da }, { componentId: pf }, { componentId: tds, amount: 1000 }])).status).toBe(201);
  expect((await structure(ids.neha, [{ componentId: basic, amount: 15000 }, { componentId: da }, { componentId: pf }, { componentId: esi }])).status).toBe(201);
  const run = await hr.post('/payroll/runs', { institutionId: w.institutions.a, month: MONTH });
  expect(run.status, JSON.stringify(run.body)).toBe(201);
  ids.run = run.body.id;
});
afterAll(() => t?.close());

describe('PF, ESI and TDS details', () => {
  it('takes the college codes and the rates it enters, and checks the components named', async () => {
    const s = await hr.get(`/payroll/statutory?institutionId=${w.institutions.a}`);
    expect(s.body).toMatchObject({ version: 0, pfEstablishmentCode: null, pfWageCeiling: null, epsPercent: null });
    expect(s.body.components.map((c: { code: string }) => c.code)).toEqual(['BASIC', 'DA', 'EPF', 'ESI', 'TDS']);
    const body = {
      institutionId: w.institutions.a,
      pfEstablishmentCode: 'MHPUN0012345000',
      pfWageCodes: ['BASIC'],
      pfEmployeeCode: 'EPF',
      pfEmployerPercent: 12,
      epsPercent: 8.33,
      pfWageCeiling: 15000,
      pfEmployerOnCeiling: false,
      esiEmployerCode: '31000123450001001',
      esiWageCodes: ['BASIC', 'DA'],
      esiEmployeeCode: 'ESI',
      tan: 'pnea12345b',
      tdsCode: 'TDS',
    };
    expect((await hr.putIf('/payroll/statutory', 0, { ...body, pfWageCodes: ['EPF'] })).status).toBe(422);
    expect((await hr.putIf('/payroll/statutory', 0, { ...body, tdsCode: 'BASIC' })).status).toBe(422);
    expect((await hr.putIf('/payroll/statutory', 0, { ...body, epsPercent: 13 })).status).toBe(422);
    expect((await hr.putIf('/payroll/statutory', 0, { ...body, esiEmployerCode: '123' })).status).toBe(422);
    expect((await instC.putIf('/payroll/statutory', 0, body)).status).toBe(404);
    const saved = await hr.putIf('/payroll/statutory', 0, body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ version: 1, tan: 'PNEA12345B', epsPercent: 8.33 });
    expect((await hr.putIf('/payroll/statutory', 0, body)).status).toBe(412);
  });

  it("keeps each person's numbers, and only the last four digits of a bank account are shown", async () => {
    expect((await hr.putIf(`/payroll/staff/${ids.faculty}/account`, 0, { uan: '1234', esiIp: null, pan: null })).status).toBe(422);
    expect((await hr.putIf(`/payroll/staff/${ids.faculty}/account`, 0, { uan: null, esiIp: null, pan: null, bank: { holder: 'A', number: '1', ifsc: 'x' } })).status).toBe(422);
    const f = await hr.putIf(`/payroll/staff/${ids.faculty}/account`, 0, {
      uan: '100200300400',
      esiIp: null,
      pan: 'abcde1234f',
      bank: { holder: 'Faculty A', number: ACCOUNT, ifsc: 'sbin0001234' },
    });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body).toMatchObject({ version: 1, uan: '100200300400', pan: 'ABXXX1234X', accountLast4: '7890', ifsc: 'SBIN0001234' });
    expect(JSON.stringify(f.body)).not.toContain(ACCOUNT);
    // Changing the numbers without sending the account again keeps the account.
    const again = await hr.putIf(`/payroll/staff/${ids.faculty}/account`, 1, { uan: '100200300400', esiIp: null });
    expect(again.body).toMatchObject({ version: 2, accountLast4: '7890', pan: 'ABXXX1234X' });
    expect((await hr.putIf(`/payroll/staff/${ids.neha}/account`, 0, { uan: '100200300401', esiIp: '3100012345', pan: null })).status).toBe(200);
    const list = await hr.get(`/payroll/staff-accounts?institutionId=${w.institutions.a}`);
    expect(JSON.stringify(list.body)).not.toContain(ACCOUNT);
    expect(list.body.data.find((r: { staffId: string }) => r.staffId === ids.neha)).toMatchObject({ esiIp: '3100012345', accountLast4: null });
    const enc = await owner((c) => c.query('select bank_account_enc from pay.staff_accounts where staff_id = $1', [ids.faculty]));
    expect(enc.rows[0].bank_account_enc).not.toContain(ACCOUNT);
    expect((await instC.putIf(`/payroll/staff/${ids.faculty}/account`, 2, { uan: null, esiIp: null, pan: null })).status).toBe(404);
  });
});

describe('files from a finalised payroll', () => {
  it('makes nothing from a draft, and says what is missing', async () => {
    const s = await hr.get(`/payroll/runs/${ids.run}/filings`);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ status: 'draft', canDownloadBank: false });
    expect(s.body.pf).toMatchObject({ ready: false, people: 2, total: 5400 + 5400, missing: [] });
    expect(s.body.esi).toMatchObject({ people: 1, missing: [] });
    expect(s.body.tds).toMatchObject({ people: 1, total: 1000, missing: [] });
    expect(s.body.bank.missing).toEqual([expect.objectContaining({ name: 'Neha Kulkarni', what: 'bank account' })]);
    expect((await raw(hr, `/payroll/runs/${ids.run}/filings/pf`)).status).toBe(409);
  });

  it('writes the PF return, ESI contributions and the TDS list from the issued payslips', async () => {
    const run = await instA.get(`/payroll/runs/${ids.run}`);
    expect((await instA.postIf(`/payroll/runs/${ids.run}/finalise`, run.body.version)).status).toBe(200);

    const pf = await raw(hr, `/payroll/runs/${ids.run}/filings/pf`);
    expect(pf.status).toBe(200);
    expect(pf.headers['content-type']).toContain('text/plain');
    const lines = pf.body.toString('utf8').trim().split('\n');
    const fac = lines.find((l: string) => l.startsWith('100200300400'));
    // Gross 45,000; PF wages 30,000; pension wages capped at 15,000; employee 3,600; pension 1,250; the rest 2,350.
    expect(fac?.split('#~#').slice(2)).toEqual(['45000', '30000', '15000', '15000', '3600', '1250', '2350', '0', '0']);
    expect(lines.find((l: string) => l.startsWith('100200300401'))?.split('#~#').slice(1)).toEqual(['Neha Kulkarni', '22500', '15000', '15000', '15000', '1800', '1250', '550', '0', '0']);

    const esi = (await raw(hr, `/payroll/runs/${ids.run}/filings/esi?format=csv`)).body.toString('utf8');
    expect(esi).toContain('IP Number,IP Name');
    expect(esi).toContain(`3100012345,Neha Kulkarni,`);
    expect(esi).toMatch(/3100012345,Neha Kulkarni,\d+,22500,,/);
    const tds = (await raw(hr, `/payroll/runs/${ids.run}/filings/tds`)).body.toString('utf8');
    expect(tds).toContain(`EMP-1,`);
    expect(tds).toContain('ABCDE1234F');
    expect(tds).toContain('1000.00');
    expect((await raw(hr, `/payroll/runs/${ids.run}/filings/tds?format=xlsx`)).headers['content-type']).toContain('spreadsheetml');
    expect((await raw(hr, `/payroll/runs/${ids.run}/filings/nope`)).status).toBe(422);
    expect((await raw(instC, `/payroll/runs/${ids.run}/filings/pf`)).status).toBe(404);
  });

  it('makes the bank file only for someone who can finalise payroll, and only once every account is in', async () => {
    expect((await raw(hr, `/payroll/runs/${ids.run}/filings/bank`)).status).toBe(403);
    const missing = await raw(instA, `/payroll/runs/${ids.run}/filings/bank`);
    expect(missing.status).toBe(409);
    expect(JSON.parse(missing.body.toString()).detail).toContain('Neha Kulkarni (bank account)');
    expect((await hr.putIf(`/payroll/staff/${ids.neha}/account`, 1, { uan: '100200300401', esiIp: '3100012345', pan: null, bank: { holder: 'Neha Kulkarni', number: '55667788', ifsc: 'HDFC0000123' } })).status).toBe(200);
    expect((await instA.get(`/payroll/runs/${ids.run}/filings`)).body).toMatchObject({ canDownloadBank: true, bank: { ready: true, people: 2 } });
    const bank = (await raw(instA, `/payroll/runs/${ids.run}/filings/bank`)).body.toString('utf8');
    expect(bank).toContain(`Faculty A,${ACCOUNT},SBIN0001234,40400.00,Salary ${MONTH},EMP-1`);
    expect(bank).toContain(`Neha Kulkarni,55667788,HDFC0000123,`);
    const log = await owner((c) => c.query(`select after as details from ops.audit_logs where action = 'pay.filing_downloaded' and entity_id = $1`, [ids.run]));
    expect(log.rows.map((r) => r.details.kind).sort()).toEqual(['bank', 'esi', 'pf', 'tds', 'tds']);
  });
});
