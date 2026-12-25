import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toCsv, toPdf, toXlsx } from '../src/rpt/export';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
let ids: Record<string, string>;

type Rows = Record<string, unknown>[];
const run = async (c: Client, key: string, q = '') => {
  const r = await c.get(`/reports/${key}${q ? `?${q}` : ''}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as {
    rows: Rows;
    total: number;
    truncated: boolean;
    filters: { label: string; value: string }[];
  };
};
const download = (c: Client, key: string, q: string) =>
  c.agent
    .get(`/api/v1/reports/${key}?${q}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

/** Reads one entry of a zip archive (as an .xlsx is). */
function unzipEntry(zip: Buffer, name: string): string {
  for (let i = 0; i + 30 < zip.length; ) {
    if (zip.readUInt32LE(i) !== 0x04034b50) break;
    const size = zip.readUInt32LE(i + 18);
    const nameLen = zip.readUInt16LE(i + 26);
    const extra = zip.readUInt16LE(i + 28);
    const entry = zip.toString('utf8', i + 30, i + 30 + nameLen);
    const start = i + 30 + nameLen + extra;
    if (entry === name) return inflateRawSync(zip.subarray(start, start + size)).toString('utf8');
    i = start + size;
  }
  throw new Error(`${name} not in the archive`);
}

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
});

afterAll(() => t?.close());

describe('reports (RPT-01)', () => {
  it('lists only the reports the user may run, with their filters', async () => {
    const keys = async (c: Client) => ((await c.get('/reports')).body.data as { key: string }[]).map((r) => r.key);
    expect(await keys(instA)).toEqual(['students', 'attendance', 'fee-collection', 'fee-dues', 'fee-reimbursements', 'results', 'early-warning', 'library-overdue']);
    expect(await keys(faculty)).not.toContain('fee-collection');
    expect(await keys(faculty)).not.toContain('students');
    const students = (await instA.get('/reports')).body.data.find((r: { key: string }) => r.key === 'students');
    expect(students.filters).toEqual(['date', 'institutionId', 'campusId', 'departmentId', 'programmeId', 'batchId', 'period']);
    expect((await faculty.get('/reports/fee-collection')).status).toBe(404);
    expect((await instA.get('/reports/nothing')).status).toBe(404);
  });

  it("offers filter choices only from within the user's reach", async () => {
    type Opt = { id: string; name: string };
    const a = (await instA.get('/reports/options')).body as Record<string, Opt[]>;
    expect(a.institutions.map((x) => x.id)).toEqual([w.institutions.a]);
    expect(a.batches.find((x) => x.id === ids.batch)?.name).toMatch(/^BCW-26 · /);
    expect(a.academicYears.map((x) => x.id)).toContain(ids.year);
    const b = (await instB.get('/reports/options')).body as Record<string, Opt[]>;
    expect(b.institutions.map((x) => x.id)).not.toContain(w.institutions.a);
    expect(b.batches.map((x) => x.id)).not.toContain(ids.batch);
    const h = (await hod.get('/reports/options')).body as Record<string, Opt[]>;
    expect(h.institutions.map((x) => x.id)).toEqual([w.institutions.a]);
  });

  it('filters by the standard filters and rejects ones a report does not have', async () => {
    const all = await run(instA, 'students', `institutionId=${w.institutions.a}`);
    expect(all.rows.map((r) => r.name)).toEqual(['Asha Rao', 'Bala Rao', 'Chitra Rao']);
    expect(all.rows[0]).toMatchObject({
      gender: 'female',
      batch: 'BCW-26',
      status: 'active',
      admittedOn: '2026-07-01',
      period: 1,
    });
    expect(Object.keys(all.rows[0]).some((k) => k.startsWith('_'))).toBe(false);
    expect(all.filters).toEqual([
      {
        key: 'institutionId',
        label: 'Institution',
        value: expect.stringContaining('College A'),
      },
    ]);
    expect((await run(instA, 'students', `batchId=${ids.batch}&departmentId=${w.departments.a}&period=1`)).total).toBe(3);
    expect((await run(instA, 'students', `departmentId=${w.departments.b}`)).total).toBe(0);
    expect((await run(instA, 'students', 'from=2026-07-02')).total).toBe(0);
    expect((await instA.get(`/reports/library-overdue?programmeId=${ids.pv}`)).status).toBe(422);
    expect((await instA.get('/reports/students?academicYearId=' + ids.year)).status).toBe(422);
    expect((await instA.get('/reports/students?from=2026-08-01&to=2026-07-01')).status).toBe(422);
    expect((await instA.get('/reports/students?from=yesterday')).status).toBe(422);
  });

  it('keeps every user to their own scope, down to the department', async () => {
    expect((await run(hod, 'students')).total).toBe(0 + 3);
    expect((await run(instB, 'students')).total).toBe(0);
    expect((await run(instB, 'students', `institutionId=${w.institutions.a}`)).total).toBe(0);
    expect((await run(instB, 'fee-dues')).total).toBe(0);
  });

  it('works out attendance, dues, collections and results from live data', async () => {
    const att = await run(instA, 'attendance', `batchId=${ids.batch}`);
    expect(att.rows.map((r) => [r.name, r.held, r.present, Number(r.percent)])).toEqual([
      ['Asha Rao', 4, 4, 100],
      ['Bala Rao', 4, 1, 25],
    ]);
    const recent = await run(instA, 'attendance', `from=${day(-2)}&period=1&academicYearId=${ids.year}`);
    expect(recent.rows.find((r) => r.name === 'Bala Rao')).toMatchObject({
      held: 2,
      present: 1,
    });

    const dues = await run(instA, 'fee-dues');
    expect(dues.rows).toHaveLength(1);
    expect(dues.rows[0]).toMatchObject({
      name: 'Chitra Rao',
      daysOverdue: 30,
      dueDate: day(-30),
    });
    expect(Number(dues.rows[0].balance)).toBe(5000);

    await owner(async (c) => {
      const inv = (await c.query(`select id from fin.invoices where enrolment_id = $1`, [ids.Chitra])).rows[0].id;
      await c.query(
        `insert into fin.payments (group_id, institution_id, invoice_id, receipt_no, amount, mode, paid_on, received_by) values ($1, $2, $3, $4, 3000, 'cash', $5, $6)`,
        [w.groups.g1, w.institutions.a, inv, `RCPT-${w.suffix}`, day(0), w.users.instAdminA.id],
      );
    });
    const paid = await run(instA, 'fee-collection', `from=${day(0)}&to=${day(0)}`);
    expect(paid.rows.map((r) => [r.name, Number(r.amount), r.mode])).toEqual([['Chitra Rao', 3000, 'cash']]);
    expect(Number((await run(instA, 'fee-dues')).rows[0].balance)).toBe(2000);
    expect((await run(instA, 'fee-collection', `from=${day(1)}`)).total).toBe(0);

    const results = await run(instA, 'results', 'period=1');
    expect(results.rows.map((r) => [r.name, r.status, r.backlogs])).toEqual([
      ['Asha Rao', 'pass', 0],
      ['Chitra Rao', 'atkt', 2],
    ]);
  });

  it('exports to CSV, Excel and PDF with the filters in the heading, and audits each run', async () => {
    const q = `batchId=${ids.batch}`;
    const csv = await download(instA, 'students', `${q}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="students-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = (csv.body as Buffer)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe('Enrolment no.,Student,Gender,Category,Programme,Batch,Division,Period,Status,Admitted on');
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain(',Bala Rao,female,');

    const xlsx = await download(instA, 'students', `${q}&format=xlsx`);
    expect(xlsx.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const body = xlsx.body as Buffer;
    expect(body.subarray(0, 2).toString()).toBe('PK');
    const sheet = unzipEntry(body, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<t xml:space="preserve">Student register</t>');
    expect(sheet).toContain('Batch: BCW-26');
    expect(sheet).toContain('<t xml:space="preserve">Bala Rao</t>');
    // Dates are real dates (Excel serial numbers with a date format).
    expect(sheet).toMatch(/<c r="J\d+" s="2"><v>46204<\/v><\/c>/);
    expect(unzipEntry(body, '[Content_Types].xml')).toContain('spreadsheetml.sheet.main+xml');

    const pdf = await download(instA, 'fee-dues', 'format=pdf');
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = (pdf.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('(Fees outstanding) Tj');
    expect(text).toContain('(Chitra Rao) Tj');
    expect(text).toContain('(Page 1 of 2) Tj'); // the table, then the charts
    expect(text).toContain('(Outstanding by batch) Tj');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);

    const runs = await owner(
      async (c) =>
        (await c.query(`select count(*)::int as n from ops.audit_logs where action = 'rpt.report_run' and actor_id = $1`, [w.users.instAdminA.id])).rows[0].n,
    );
    expect(runs).toBeGreaterThanOrEqual(10);
  });
});

describe('export writers', () => {
  const table = {
    title: 'T',
    subtitle: ['Filters: none'],
    columns: [
      { key: 'a', label: 'Name', type: 'text' as const },
      { key: 'b', label: 'Amount', type: 'money' as const },
      { key: 'c', label: 'On', type: 'date' as const },
    ],
    rows: [
      { a: '=HYPERLINK("http://x")', b: 1234.5, c: '2026-01-31' },
      { a: 'Shah, "Ravi"', b: null, c: null },
      { a: 'Fee ₹500 — paid', b: 0, c: '2026-02-01' },
    ],
  };

  it('keeps CSV cells from running as formulas and quotes them properly', () => {
    const lines = toCsv(table)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines).toEqual(['Name,Amount,On', `"'=HYPERLINK(""http://x"")",1234.50,2026-01-31`, '"Shah, ""Ravi""",,', 'Fee ₹500 — paid,0.00,2026-02-01']);
  });

  it('writes an Excel workbook with typed cells and escaped text', () => {
    const sheet = unzipEntry(toXlsx(table), 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<t xml:space="preserve">=HYPERLINK(&quot;http://x&quot;)</t>');
    expect(sheet).toContain('<v>1234.5</v>');
    expect(sheet).toContain('<v>46053</v>');
  });

  it('writes a PDF the standard fonts can show, across pages', () => {
    const many = {
      ...table,
      rows: Array.from({ length: 120 }, (_, i) => ({
        a: `Row ${i + 1}`,
        b: i,
        c: '2026-01-01',
      })),
    };
    const pdf = toPdf(many).toString('latin1');
    expect(pdf).toContain('/Count 4');
    expect(pdf).toContain('(Page 4 of 4) Tj');
    expect(toPdf(table).toString('latin1')).toContain('(Fee Rs 500 - paid) Tj');
  });
});
