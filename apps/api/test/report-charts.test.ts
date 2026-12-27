import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Column } from '../src/rpt/catalogue';
import { inflateRawSync } from 'node:zlib';
import { readXlsx } from '../src/imp/xlsx';
import { buildCharts } from '../src/rpt/charts';
import { toXlsx } from '../src/rpt/export';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

/** The names and contents of the entries of a zip archive (as an .xlsx is). */
function unzip(zip: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i + 30 < zip.length; ) {
    if (zip.readUInt32LE(i) !== 0x04034b50) break;
    const size = zip.readUInt32LE(i + 18);
    const nameLen = zip.readUInt16LE(i + 26);
    const start = i + 30 + nameLen + zip.readUInt16LE(i + 28);
    out.set(zip.toString('utf8', i + 30, i + 30 + nameLen), inflateRawSync(zip.subarray(start, start + size)).toString('utf8'));
    i = start + size;
  }
  return out;
}
const download = (c: Client, url: string) =>
  c.agent
    .get(url)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

const cols: Column[] = [
  { key: 'name', label: 'Student', type: 'text' },
  { key: 'batch', label: 'Batch', type: 'text' },
  { key: 'percent', label: 'Attendance', type: 'percent' },
  { key: 'amount', label: 'Amount', type: 'money' },
  { key: 'paidOn', label: 'Paid on', type: 'date' },
];

describe('building charts', () => {
  it('counts, sums and averages by a column, largest first', () => {
    const rows = [
      { batch: 'B1', percent: 80, amount: 100 },
      { batch: 'B2', percent: 60, amount: 50 },
      { batch: 'B1', percent: 70, amount: 25.5 },
      { batch: null, percent: null, amount: 10 },
    ];
    const [count, sum, avg] = buildCharts(
      [
        { key: 'c', title: 'Count', by: 'batch', measure: 'count', unit: 'students' },
        { key: 's', title: 'Sum', by: 'batch', measure: 'sum', of: 'amount', unit: '₹' },
        { key: 'a', title: 'Average', by: 'batch', measure: 'avg', of: 'percent', unit: '%' },
      ],
      cols,
      rows,
    );
    expect(count.bars).toEqual([
      { label: 'B1', value: 2, rows: 2 },
      { label: 'B2', value: 1, rows: 1 },
      { label: 'Not recorded', value: 1, rows: 1 },
    ]);
    expect(sum).toMatchObject({ valueType: 'money', bars: [{ label: 'B1', value: 125.5 }, { label: 'B2', value: 50 }, { label: 'Not recorded', value: 10 }] });
    expect(avg).toMatchObject({ valueType: 'percent' });
    expect(avg.bars.find((b) => b.label === 'B1')!.value).toBe(75);
    expect(avg.bars.find((b) => b.label === 'Not recorded')!.value).toBe(0); // no values to average
  });

  it('puts numbers into bands in order and dates into months', () => {
    const [bands, months] = buildCharts(
      [
        { key: 'b', title: 'Bands', by: 'percent', bands: [0, 50, 75], measure: 'count', unit: 'students' },
        { key: 'm', title: 'Months', by: 'paidOn', byMonth: true, measure: 'sum', of: 'amount', unit: '₹' },
      ],
      cols,
      [
        { percent: 90, paidOn: '2026-08-03', amount: 10 },
        { percent: 74.99, paidOn: '2026-07-31', amount: 5 },
        { percent: 10, paidOn: new Date('2026-07-01T00:00:00Z'), amount: 1 },
        { percent: 75, paidOn: null, amount: 100 },
      ],
    );
    expect(bands.bars).toEqual([
      { label: '0 to under 50%', value: 1, rows: 1 },
      { label: '50 to under 75%', value: 1, rows: 1 },
      { label: '75% or more', value: 2, rows: 2 },
    ]);
    expect(months.bars).toEqual([
      { label: 'Jul 2026', value: 6, rows: 2 },
      { label: 'Aug 2026', value: 10, rows: 1 },
    ]);
  });

  it('keeps at most 12 bars, summing the rest into Other', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ name: `S${String(i).padStart(2, '0')}`, amount: 20 - i }));
    const [c] = buildCharts([{ key: 'x', title: 'X', by: 'name', measure: 'sum', of: 'amount', unit: '₹' }], cols, rows);
    expect(c.bars).toHaveLength(12);
    expect(c.bars[0]).toEqual({ label: 'S00', value: 20, rows: 1 });
    expect(c.bars[11]).toEqual({ label: 'Other (9)', value: 45, rows: 9 });
  });
});

describe('charts on a report run', () => {
  let t: TestApp;
  let w: World;
  let instA: Client;
  beforeAll(async () => {
    t = await startApp();
    w = await seedWorld();
    instA = await Client.signIn(t, w.users.instAdminA);
    await seedClass(t, w);
  });
  afterAll(() => t.close());

  it('charts every row of the run, and draws the charts in the PDF', async () => {
    const cat = (await instA.get('/reports')).body.data.find((r: { key: string }) => r.key === 'students');
    expect(cat.charts.map((c: { key: string }) => c.key)).toEqual(['by-programme', 'by-category', 'by-status']);
    const r = await instA.get(`/reports/students?institutionId=${w.institutions.a}`);
    expect(r.status).toBe(200);
    const byStatus = r.body.charts.find((c: { key: string }) => c.key === 'by-status');
    const total = byStatus.bars.reduce((a: number, b: { value: number }) => a + b.value, 0);
    expect(total).toBe(r.body.total);

    const pdf = await instA.agent
      .get(`/api/v1/reports/students?institutionId=${w.institutions.a}&format=pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (x: Buffer) => chunks.push(x));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const text = Buffer.from(pdf.body).toString('latin1');
    expect(text).toContain('(Students by status) Tj');
    expect(text).toMatch(/0\.169 0\.365 0\.71 rg [\d.]+ [\d.]+ [\d.]+ 11 re f/);
  });

  it('puts the charts on a Charts sheet in Excel, each drawn from its own numbers', async () => {
    const r = await instA.get(`/reports/students?institutionId=${w.institutions.a}`);
    const x = await download(instA, `/api/v1/reports/students?institutionId=${w.institutions.a}&format=xlsx`);
    expect(x.status).toBe(200);
    const book = readXlsx(Buffer.from(x.body));
    expect(book.sheets.map((s) => s.name)).toEqual(['Student register', 'Charts']);

    // Each chart's title, its unit and one row a bar, with the same numbers as on screen.
    const cells = book.sheets[1].rows.map((row) => row.map((c) => c ?? null));
    const files = unzip(Buffer.from(x.body));
    let at = 0;
    r.body.charts.forEach((c: { title: string; unit: string; bars: { label: string; value: number }[] }, i: number) => {
      while (cells[at]?.[0] !== c.title) at += 1;
      expect(cells[at + 1].slice(0, 2)).toEqual(['Group', c.unit.charAt(0).toUpperCase() + c.unit.slice(1)]);
      expect(cells.slice(at + 2, at + 2 + c.bars.length).map((row) => row.slice(0, 2))).toEqual(c.bars.map((b) => [b.label, b.value]));
      const xml = files.get(`xl/charts/chart${i + 1}.xml`)!;
      expect(xml).toContain('<c:barDir val="bar"/>');
      expect(xml).toContain(`<a:t>${c.title}</a:t>`);
      expect(xml).toContain(`<c:f>'Charts'!$B$${at + 3}:$B$${at + 2 + c.bars.length}</c:f>`);
      expect(xml).toContain(`<c:f>'Charts'!$A$${at + 3}:$A$${at + 2 + c.bars.length}</c:f>`);
    });
    expect(files.get('xl/drawings/drawing1.xml')).toContain('descr="Bar chart: Students by status, in students.');
    expect(files.get('[Content_Types].xml')).toContain('/xl/charts/chart3.xml');
  });

  it('adds no Charts sheet to a file without charts', () => {
    const plain = unzip(toXlsx({ title: 'Payroll', subtitle: [], columns: [{ key: 'n', label: 'Name', type: 'text' }] as Column[], rows: [{ n: 'A' }] }));
    expect([...plain.keys()].some((k) => k.includes('chart') || k.includes('sheet2'))).toBe(false);
    const empty = toXlsx({ title: 'Charts', subtitle: [], columns: [], rows: [], charts: [{ key: 'k', title: 'None', unit: 'x', valueType: 'number', bars: [] }] });
    expect(readXlsx(empty).sheets.map((s) => s.name)).toEqual(['Charts']);
    const named = toXlsx({ title: 'Charts', subtitle: [], columns: [], rows: [], charts: [{ key: 'k', title: 'One', unit: 'x', valueType: 'number', bars: [{ label: 'a', value: 1, rows: 1 }] }] });
    expect(readXlsx(named).sheets.map((s) => s.name)).toEqual(['Charts', 'Bar charts']);
  });
});
