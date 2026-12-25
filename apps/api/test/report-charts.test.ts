import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Column } from '../src/rpt/catalogue';
import { buildCharts } from '../src/rpt/charts';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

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
});
