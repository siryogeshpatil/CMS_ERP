import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let ids: Record<string, string>;
let CAT = '';

const FS = ['Structure Code', 'Structure Name', 'Batch', 'Academic Year', 'Due Date', 'Fee Head Code', 'Fee Head Name', 'Refundable', 'Category', 'Amount'];
const row = (v: Record<string, Cell>) => FS.map((h) => v[h] ?? null);
type Issue = { row: number; column: string; message: string; level: string };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const binary = (c: Client, url: string) =>
  c.agent
    .get(`/api/v1${url}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const ctx = () => `institutionId=${w.institutions.a}`;
const upload = (c: Client, body: Buffer) =>
  c.agent
    .post(`/api/v1/imports/check?template=FS-v1&${ctx()}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'fees.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Fee structures' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/FS-v1?${ctx()}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);
const structure = async (code: string) => {
  const list = (await instA.get(`/fee-structures?institutionId=${w.institutions.a}`)).body.data as { id: string; code: string }[];
  const s = list.find((x) => x.code === code);
  return s ? (await instA.get(`/fee-structures/${s.id}`)).body : null;
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  CAT = `C${w.suffix}`.slice(0, 12).toUpperCase();
  ids.cat = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: CAT, name: 'Test category' })).body.id;
  const head = async (code: string, name: string) => (await instA.post('/fee-heads', { institutionId: w.institutions.a, code, name })).body;
  ids.tui = (await head('TUI', 'Tuition')).id;
  const old = await head('OLD', 'Old levy');
  await instA.patch(`/fee-heads/${old.id}`, { active: false }, old.version);
  const make = async (code: string, publish: boolean) => {
    const s = await instA.post('/fee-structures', { institutionId: w.institutions.a, code, name: `${code} fees`, batchId: ids.batch, academicYearId: ids.year, dueDate: day(30) });
    const l = await instA.postIf(`/fee-structures/${s.body.id}/lines`, s.body.version, { lines: [{ headId: ids.tui, amount: 1000 }] });
    if (publish) await instA.postIf(`/fee-structures/${s.body.id}/publish`, l.body.version);
  };
  await make('PUB1', true);
  await make('DRAFT1', false);
});

afterAll(() => t?.close());

describe('fee structures (FS-v1)', () => {
  it('makes a template with the fee heads and what happens to each structure', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Fee structures', 'Fee heads', 'Structures', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(FS);
    expect(wb.sheets[1].rows.slice(1)).toEqual(expect.arrayContaining([['OLD', 'Old levy', 'Yes', 'No'], ['TUI', 'Tuition', 'Yes', 'Yes']]));
    expect(wb.sheets[2].rows.slice(1).map((r) => `${r[0]} ${r[2]}: ${r[3]}`)).toEqual(expect.arrayContaining([
      'DRAFT1 draft: Replaces its details and all its lines',
      'PUB1 published: Refused: a published or archived structure is frozen; use a new code',
    ]));
    expect((await binary(instB, `/imports/templates/FS-v1?${ctx()}`)).status).toBe(404);
    expect((await binary(faculty, `/imports/templates/FS-v1?${ctx()}`)).status).toBe(403);
  });

  it('checks each row, the structure details and the fee heads', async () => {
    const wb = await template(instA);
    const base = { 'Structure Name': 'New fees', Batch: 'BCW-26', 'Academic Year': 'AY-W', 'Due Date': day(40) };
    const r = await upload(instA, refill(wb, [
      FS,
      row({ 'Structure Code': 'bad code', Batch: 'NOPE', 'Academic Year': 'AY-X', 'Due Date': '31/02/2027', 'Fee Head Code': 'NEW', Refundable: 'maybe', Category: 'ZZ', Amount: 1.234 }),
      row({ 'Structure Code': 'PUB1', 'Fee Head Code': 'TUI', Amount: 10 }),
      row({ 'Structure Code': 'NEW1', ...base, 'Fee Head Code': 'OLD', Amount: 5 }),
      row({ 'Structure Code': 'NEW1', ...base, 'Fee Head Code': 'TUI', Amount: 30000 }),
      row({ 'Structure Code': 'NEW1', 'Structure Name': 'Other name', 'Fee Head Code': 'TUI', Category: CAT, Amount: 1 }),
      row({ 'Structure Code': 'new1', 'Fee Head Code': 'tui', Amount: 2 }),
      row({ 'Structure Code': 'NEW2', 'Fee Head Code': 'TUI', Category: CAT, Amount: '' }),
      row({ 'Structure Code': 'NEW3', 'Structure Name': 'Third', 'Fee Head Code': 'TUI', Category: CAT, Amount: 3 }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 error Structure Code: Letters, digits, _ or -, up to 30',
      '2 error Batch: NOPE is not a batch of this institution',
      '2 error Academic Year: AY-X is not an academic year of this institution',
      '2 error Due Date: A date, such as 2026-07-31 or 31/07/2026',
      '2 error Refundable: Yes or No',
      '2 error Fee Head Name: NEW is a new fee head: give its name',
      `2 error Category: Use one of ${CAT}, or leave it blank for every student`,
      '2 error Amount: At most two decimal places',
      '3 error Structure Code: PUB1 is published, and frozen; use a new code for a new structure',
      '4 error Fee Head Code: OLD is inactive; make it active on the fee heads page first',
      '6 error Structure Name: NEW1 has a different structure name in row 5',
      '7 error Fee Head Code: TUI appears again in NEW1 (row 5)',
      '8 error Amount: Missing',
      '9 error Batch: NEW3 is a new fee structure: give its batch in one of its rows',
      '9 error Academic Year: NEW3 is a new fee structure: give its academic year in one of its rows',
      '9 error Due Date: NEW3 is a new fee structure: give its due date in one of its rows',
      '9 warning Category: NEW3 has no amount for every student (a row with Category blank); it cannot be published until it does',
    ]);
    expect((await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version)).status).toBe(409);
  });

  it('creates new structures and fee heads, and replaces a draft, all as drafts', async () => {
    const wb = await template(instA);
    const base = { 'Structure Name': 'BCom first year fees', Batch: 'bcw-26', 'Academic Year': 'AY-W', 'Due Date': day(40) };
    const r = await upload(instA, refill(wb, [
      FS,
      row({ 'Structure Code': 'BCW-Y1', ...base, 'Fee Head Code': 'TUI', 'Fee Head Name': 'Tuition fee', Amount: 30000 }),
      row({ 'Structure Code': 'BCW-Y1', 'Fee Head Code': 'TUI', Category: CAT.toLowerCase(), Amount: 15000.5 }),
      row({ 'Structure Code': 'BCW-Y1', 'Fee Head Code': 'exm', 'Fee Head Name': 'Exam fee', Refundable: 'No', Amount: 1500 }),
      row({ 'Structure Code': 'DRAFT1', 'Structure Name': 'Draft one, revised', 'Fee Head Code': 'EXM', 'Fee Head Name': 'Exam fee', Refundable: 'No', Amount: 700 }),
      row({ 'Structure Code': 'DRAFT1', 'Fee Head Code': 'TUI', Amount: 0 }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 warning Fee Head Name: TUI exists as Tuition; it is used as it is',
      '4 warning Fee Head Code: EXM (Exam fee) is a new fee head and will be created, not refundable',
      '5 warning Structure Code: DRAFT1 is a draft: the file replaces its 1 line(s)',
    ]);
    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(3);

    const y1 = await structure('BCW-Y1');
    expect(y1).toMatchObject({ name: 'BCom first year fees', batchId: ids.batch, academicYearId: ids.year, dueDate: day(40), status: 'draft' });
    expect(y1.lines.map((l: { headCode: string; categoryCode: string | null; amount: number }) => `${l.headCode} ${l.categoryCode ?? 'all'} ${l.amount}`)).toEqual([
      'EXM all 1500',
      'TUI all 30000',
      `TUI ${CAT} 15000.5`,
    ]);
    const d1 = await structure('DRAFT1');
    expect(d1.name).toBe('Draft one, revised');
    expect(d1.lines.map((l: { headCode: string; amount: number }) => `${l.headCode} ${l.amount}`)).toEqual(['EXM 700', 'TUI 0']);
    const exm = await owner(async (c) => (await c.query(`select refundable from fin.fee_heads where institution_id = $1 and code = 'EXM'`, [w.institutions.a])).rows[0]);
    expect(exm.refundable).toBe(false);
    expect((await instA.postIf(`/fee-structures/${y1.id}/publish`, y1.version)).body.status).toBe('published');
    const again = await upload(instA, refill(await template(instA), [FS, row({ 'Structure Code': 'BCW-Y1', 'Fee Head Code': 'TUI', Amount: 1 })]));
    expect(issues(again.body)).toEqual(['2 error Structure Code: BCW-Y1 is published, and frozen; use a new code for a new structure']);
  });
});
