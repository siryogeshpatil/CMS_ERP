import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let existing: { id: string };

const LB = ['Accession No', 'Title', 'Subtitle', 'Authors', 'Publisher', 'Edition', 'Year', 'ISBN', 'Call Number', 'Subjects', 'Language', 'Material', 'Shelf', 'Acquired On', 'Source', 'Price'];
const row = (v: Record<string, Cell>) => LB.map((h) => v[h] ?? null);
type Issue = { row: number; column: string; message: string; level: string };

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
    .post(`/api/v1/imports/check?template=LB-v1&${ctx()}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'catalogue.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Catalogue' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/LB-v1?${ctx()}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  const r = await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'book', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'], isbn: '978-81-7371-146-6' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  existing = r.body;
  expect((await instA.post(`/library-titles/${existing.id}/copies`, { accessionNo: 'OLD-1' })).status).toBe(201);
  const d = await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'ebook', title: 'Open Economics', url: 'https://example.org/econ' });
  expect(d.status, JSON.stringify(d.body)).toBe(201);
});
afterAll(() => t?.close());

describe('importing the library catalogue from Excel', () => {
  it('gives a template for the institution, to those who manage the catalogue there', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(expect.arrayContaining(['Catalogue', 'How to fill']));
    expect(wb.sheets[0].rows[0]).toEqual(LB);
    expect((await binary(instB, `/imports/templates/LB-v1?${ctx()}`)).status).toBe(404);
    expect((await binary(faculty, `/imports/templates/LB-v1?${ctx()}`)).status).toBe(403);
  });

  it('checks each row', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      LB,
      row({ 'Accession No': 'OLD-1', Title: 'A', ISBN: '978-81-7371-146-7', Year: 3000, Material: 'E-book', 'Acquired On': '31/02/2024', Price: 1.234 }),
      row({ 'Accession No': 'bad no!', Title: '' }),
      row({ 'Accession No': 'N-1', Title: 'Book one' }),
      row({ 'Accession No': 'n-1', Title: 'Book two', Material: 'Scroll' }),
      row({ Title: 'Open Economics' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 error Accession No: OLD-1 is already used by a copy in the catalogue',
      `2 error Year: A year up to ${new Date().getFullYear() + 1}`,
      '2 error ISBN: Not a valid ISBN-10 or ISBN-13',
      '2 error Material: Add e-books, e-journals and online databases on the catalogue page, with their link',
      '2 error Acquired On: A date, such as 2024-07-01 or 01/07/2024',
      '2 error Price: Rupees, 0 or more, up to two decimals',
      '3 error Accession No: Letters, digits, /, _ or -, up to 30 characters',
      '3 error Title: Missing',
      '5 error Accession No: n-1 appears again (row 4)',
      '5 error Material: Book, Journal, Magazine, Thesis, Report, CD or DVD, Map or Other',
      '6 error Title: "Open Economics" is a digital resource in the catalogue and has no copies',
    ]);
    expect((await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version)).status).toBe(409);
  });

  it('creates titles and copies, adds copies to a title already catalogued, and numbers copies left blank', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      LB,
      row({ 'Accession No': 'IMP-1', Title: 'Indian Polity', Authors: 'M. Laxmikanth', Edition: '6th', Year: 2019, Publisher: 'McGraw Hill', 'Call Number': '320.954 LAX', Subjects: 'Polity; Constitution', Shelf: 'R1', 'Acquired On': '01/07/2024', Price: 750.5 }),
      row({ 'Accession No': 'IMP-2', Title: 'indian  polity', Authors: 'm. laxmikanth', Edition: '6TH', Shelf: 'R1' }),
      row({ Title: 'Wings of Fire (any spelling)', ISBN: '9788173711466', Source: 'Donation' }),
      row({ Title: 'A thesis on rural credit', Material: 'Thesis', Authors: 'S. Patil' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual(['4 warning Title: "Wings of Fire" is already in the catalogue: the copies are added to it']);
    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const polity = (await instA.get(`/library-titles?institutionId=${w.institutions.a}&q=laxmikanth`)).body.data;
    expect(polity).toHaveLength(1);
    const p = (await instA.get(`/library-titles/${polity[0].id}`)).body;
    expect(p).toMatchObject({ title: 'Indian Polity', authors: ['M. Laxmikanth'], edition: '6th', year: 2019, callNumber: '320.954 LAX', subjects: ['Polity', 'Constitution'] });
    expect(p.copies.map((c: { accessionNo: string; price: number | null }) => `${c.accessionNo} ${c.price}`).sort()).toEqual(['IMP-1 750.5', 'IMP-2 null']);
    const wings = (await instA.get(`/library-titles/${existing.id}`)).body;
    expect(wings.title).toBe('Wings of Fire');
    expect(wings.copies.map((c: { accessionNo: string; source: string | null }) => c.source)).toEqual(expect.arrayContaining([null, 'Donation']));
    expect(wings.copies).toHaveLength(2);
    expect(wings.copies.find((c: { source: string | null }) => c.source === 'Donation').accessionNo).toMatch(/^ACC-\d+$/);
    const thesis = (await instA.get(`/library-titles?institutionId=${w.institutions.a}&q=rural credit`)).body.data[0];
    expect(thesis).toMatchObject({ material: 'thesis' });

    // Audited, and the other college sees none of it.
    expect((await instB.get(`/library-titles?q=laxmikanth`)).body.data).toEqual([]);
    const audit = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'lib.copies' and action = 'insert' and institution_id = $1`, [w.institutions.a])).rows[0].n);
    expect(audit).toBe(5);
  });
});
