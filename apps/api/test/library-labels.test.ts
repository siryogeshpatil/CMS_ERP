import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { code128 } from '../src/library/code128';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let titleId: string;
let copies: { id: string; accessionNo: string }[];

const pdf = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

/** Reads Code 128 set B module widths back into text, checking the start, check and stop symbols. */
function decode(widths: number[]): string {
  const sym: string[] = [];
  for (let i = 0; i + 6 <= widths.length - 7; i += 6) sym.push(widths.slice(i, i + 6).join(''));
  const table = code128(' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~');
  const lookup = new Map<string, number>();
  for (let v = 0; v < 95; v++) lookup.set(table.slice(6 + v * 6, 12 + v * 6).join(''), v);
  expect(sym[0]).toBe('211214');
  expect(widths.slice(-7).join('')).toBe('2331112');
  const values = sym.slice(1, -1).map((s) => lookup.get(s)!);
  const check = values.reduce((sum, v, i) => sum + v * (i + 1), 104) % 103;
  expect(lookup.get(sym[sym.length - 1])).toBe(check);
  return values.map((v) => String.fromCharCode(v + 32)).join('');
}

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  const title = await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'book', title: 'Principles of Accounting', authors: ['R. Grewal'], callNumber: '657 GRE' });
  expect(title.status, JSON.stringify(title.body)).toBe(201);
  titleId = title.body.id;
  const c = await instA.post(`/library-titles/${titleId}/copies`, { count: 3 });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  copies = c.body.copies;
});
afterAll(() => t?.close());

describe('library barcode labels', () => {
  it('encodes Code 128 with a check symbol', () => {
    const w1 = code128('ACC-000001');
    expect(w1.length).toBe(6 * 12 + 7);
    for (let i = 0; i < 12; i++) expect(w1.slice(i * 6, i * 6 + 6).reduce((a, b) => a + b, 0)).toBe(11);
    expect(decode(w1)).toBe('ACC-000001');
    // The check symbol for "PJJ123C" is 55 ("W"): (104 + 48 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7) % 103.
    const w2 = code128('PJJ123C');
    expect(w2.slice(-13, -7)).toEqual(code128('W').slice(6, 12));
    expect(() => code128('café')).toThrow();
  });

  it("prints a title's copies, chosen copies or a day's, on A4 sheets, inside the institution only", async () => {
    const base = `/library-copies/labels?institutionId=${w.institutions.a}`;
    const byTitle = await pdf(instA, `${base}&titleId=${titleId}`);
    expect(byTitle.status).toBe(200);
    expect(byTitle.headers['content-type']).toBe('application/pdf');
    const text = (byTitle.body as Buffer).toString('latin1');
    for (const c of copies) expect(text).toContain(`(${c.accessionNo}) Tj`);
    expect(text).toContain('657 GRE  Principles of Accounting');
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');

    const one = ((await pdf(instA, `${base}&ids=${copies[0].id}&skip=23`)).body as Buffer).toString('latin1');
    expect(one).toContain(`(${copies[0].accessionNo}) Tj`);
    expect(one).not.toContain(`(${copies[1].accessionNo}) Tj`);
    const today = (await owner((c) => c.query("select (now() at time zone 'Asia/Kolkata')::date::text as d"))).rows[0].d;
    const day = await pdf(instA, `${base}&addedOn=${today}&skip=22`);
    expect(day.status).toBe(200);
    expect(pages(day.body as Buffer)).toBe(2);

    expect((await instA.get(`${base}`)).status).toBe(422);
    expect((await instA.get(`${base}&titleId=${titleId}&addedOn=${today}`)).status).toBe(422);
    expect((await instA.get(`${base}&titleId=${titleId}&skip=24`)).status).toBe(422);
    expect((await instA.get(`${base}&addedOn=2001-01-01`)).status).toBe(404);
    expect((await instB.get(`${base}&titleId=${titleId}`)).status).toBe(404);
    expect((await instB.get(`/library-copies/labels?institutionId=${w.institutions.b}&ids=${copies[0].id}`)).status).toBe(404);
    expect((await faculty.get(`${base}&titleId=${titleId}`)).status).toBe(403);
    const logged = (await owner((c) => c.query("select count(*)::int as n from ops.audit_logs where action = 'lib.labels_printed' and entity_id = $1", [w.institutions.a]))).rows[0].n;
    expect(logged).toBe(3);
  });

  it('prints on other ready-made sheets or on a sheet given by its measurements', async () => {
    const base = `/library-copies/labels?institutionId=${w.institutions.a}&titleId=${titleId}`;
    const list = await instA.get('/library-copies/label-sheets');
    expect(list.status).toBe(200);
    expect(list.body.data.map((x: { key: string; perSheet: number }) => `${x.key}:${x.perSheet}`)).toEqual(['a4-21:21', 'a4-24:24', 'a4-40:40', 'a4-65:65', 'letter-30:30']);
    expect((await faculty.get('/library-copies/label-sheets')).status).toBe(403);

    // A sheet of 65 small labels: the barcode and number stay; the institution's name is left out to make room.
    const small = ((await pdf(instA, `${base}&sheet=a4-65&skip=60`)).body as Buffer).toString('latin1');
    for (const c of copies) expect(small).toContain(`(${c.accessionNo}) Tj`);
    expect(pages(Buffer.from(small, 'latin1'))).toBe(copies.length > 5 ? 2 : 1);
    // US Letter pages for the American sheet.
    const letter = ((await pdf(instA, `${base}&sheet=letter-30`)).body as Buffer).toString('latin1');
    expect(letter).toContain('/MediaBox [0 0 612 792]');
    // Skipping is limited by the sheet's own size.
    expect((await instA.get(`${base}&sheet=a4-21&skip=21`)).status).toBe(422);
    expect((await instA.get(`${base}&sheet=a4-65&skip=64`)).status).toBe(200);
    expect((await instA.get(`${base}&sheet=a4-99`)).status).toBe(422);

    // A custom sheet: two columns of 99 x 57 mm, four down.
    const custom = `${base}&sheet=custom&columns=2&rows=4&labelWidth=99&labelHeight=57&top=15&left=4.5&gapX=3`;
    const c = await pdf(instA, custom);
    expect(c.status).toBe(200);
    expect((c.body as Buffer).toString('latin1')).toContain(`(${copies[0].accessionNo}) Tj`);
    // It must be complete and fit on the page.
    expect((await instA.get(`${base}&sheet=custom&columns=2&rows=4&labelWidth=99&labelHeight=57&top=15`)).status).toBe(422);
    const wide = await instA.get(`${base}&sheet=custom&columns=3&rows=4&labelWidth=99&labelHeight=57&top=15&left=4.5`);
    expect(wide.status).toBe(422);
    expect(JSON.stringify(wide.body)).toContain('wider than the page');
    expect((await instA.get(`${base}&sheet=custom&columns=2&rows=6&labelWidth=99&labelHeight=57&top=15&left=4.5`)).status).toBe(422);
    expect((await instA.get(`${base}&sheet=custom&page=letter&columns=2&rows=4&labelWidth=99&labelHeight=57&top=15&left=4.5&skip=8`)).status).toBe(422);
  });
});
