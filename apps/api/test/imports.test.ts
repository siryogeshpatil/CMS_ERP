import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zip } from '../src/rpt/export';
import { isoDate } from '../src/imp/templates';
import { verhoeffDigit } from '../src/stu/identity';
import { readCsv, writeCsv } from '../src/imp/csv';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
let ids: Record<string, string>;
let sheetId: string;

const binary = (c: Client, url: string) =>
  c.agent
    .get(`/api/v1${url}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

const upload = (c: Client, query: string, body: Buffer, name = 'filled.xlsx') =>
  c.agent
    .post(`/api/v1/imports/check?${query}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .send(body);

/** The downloaded workbook with the rows of one sheet replaced, as a person filling it in would save it. */
function refill(wb: Workbook, sheet: string, rows: Cell[][]): Buffer {
  return writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === sheet ? rows : s.rows })));
}

async function template(c: Client, url: string) {
  const r = await binary(c, url);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}

type Issue = { row: number; column: string; message: string; level: string };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  // The seeded unit test is approved; reopen it so marks can be entered again.
  sheetId = await owner(async (c) => {
    const id = (await c.query('select id from exm.mark_sheets where batch_id = $1', [ids.batch])).rows[0].id as string;
    await c.query(`select set_config('app.reason', 'Reopened for the import test', false)`);
    await c.query(`update exm.mark_sheets set status = 'open' where id = $1`, [id]);
    return id;
  });
  const u1 = await hod.post(`/subjects/${ids.subject}/units`, { seqNo: 1, title: 'Basics', plannedHours: 10 });
  await hod.post(`/subjects/${ids.subject}/units`, { seqNo: 2, title: 'Final accounts', plannedHours: 10 });
  await hod.post(`/syllabus-units/${u1.body.id}/topics`, { seqNo: 1, title: 'Journal entries', plannedHours: 2 });
  // The seeded programme version is already published, which locks its outcomes; add one directly.
  await owner(async (c) => {
    await c.query('begin');
    await c.query('alter table acad.course_outcomes disable trigger require_draft');
    await c.query(
      `insert into acad.course_outcomes (group_id, institution_id, programme_version_id, subject_id, code, statement) values ($1, $2, $3, $4, 'CO1', 'Records transactions in the journal')`,
      [w.groups.g1, w.institutions.a, ids.pv, ids.subject],
    );
    await c.query('alter table acad.course_outcomes enable trigger require_draft');
    await c.query('commit');
  });
});

afterAll(() => t?.close());

describe('spreadsheet reader and writer', () => {
  it('reads back what it writes, and keeps row positions', () => {
    const rows: Cell[][] = [['Name', 'Marks', 'Flag'], ['Asha & "Co" <ok>', 12.5, true], [], ['मराठी नाव', 0, false], [null, null, 'x']];
    const wb = readXlsx(writeWorkbook([{ name: 'Data', header: true, rows }, { name: '_meta', hidden: true, rows: [['template', 'MK-v1']] }]));
    expect(wb.sheets.map((s) => s.name)).toEqual(['Data', '_meta']);
    expect(wb.sheets[0].rows[1]).toEqual(['Asha & "Co" <ok>', 12.5, true]);
    expect(wb.sheets[0].rows[2]).toEqual([]);
    expect(wb.sheets[0].rows[3]).toEqual(['मराठी नाव', 0, false]);
    expect(wb.sheets[0].rows[4]).toEqual([null, null, 'x']);
  });

  it('refuses macros, damaged files and things that are not workbooks', () => {
    const good = writeWorkbook([{ name: 'A', rows: [['x']] }]);
    expect(() => readXlsx(good.subarray(0, good.length - 30))).toThrow();
    const macro = zip([
      { name: '[Content_Types].xml', data: Buffer.from('<Types><Default ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>') },
      { name: 'xl/workbook.xml', data: Buffer.from('<workbook/>') },
      { name: 'xl/vbaProject.bin', data: Buffer.from('x') },
    ]);
    expect(() => readXlsx(macro)).toThrow(/macros/);
    expect(() => readXlsx(Buffer.from('not a zip at all'))).toThrow();
  });

  it('reads CSV saved by Excel, LibreOffice or Google Sheets, with any of the usual separators', () => {
    const rows = (s: string | Buffer) => readCsv(Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8'), 'Marks').sheets[0].rows;
    expect(readCsv(Buffer.from('a,b'), 'Marks').sheets.map((x) => x.name)).toEqual(['Marks']);
    expect(rows('\uFEFFName,Marks\r\n"Rao, Asha",12.5\r\n\r\n"She said ""hi""\nthen left", 7 \r\n')).toEqual([
      ['Name', 'Marks'],
      ['Rao, Asha', '12.5'],
      [],
      ['She said "hi"\nthen left', '7'],
    ]);
    expect(rows('Name;Marks\nमराठी नाव;3,5\n')).toEqual([['Name', 'Marks'], ['मराठी नाव', '3,5']]);
    expect(rows('Name\tMarks\nAsha\t\n')).toEqual([['Name', 'Marks'], ['Asha', null]]);
    expect(rows('a,b,c\r1,,3')).toEqual([['a', 'b', 'c'], ['1', null, '3']]);
    expect(() => rows('a,b\n"open,2\n')).toThrow(/never closed/);
    expect(() => rows(Buffer.from([0x4e, 0x61, 0x6d, 0xe9, 0x0a]))).toThrow(/CSV UTF-8/);
    expect(() => rows('a\n'.repeat(10002))).toThrow(/10,000 rows/);
    // What we write comes back the same; formula-like text is kept as text and read back without the guard.
    const written = writeCsv([['Name', 'Note', 'Marks'], ['=1+2', '-5 marks', -5], ['a;b', ' padded ', 12.5], [null, '@x', true]]);
    expect(written.toString('utf8')).toContain("'=1+2,'-5 marks,-5");
    expect(rows(written)).toEqual([['Name', 'Note', 'Marks'], ['=1+2', '-5 marks', '-5'], ['a;b', ' padded ', '12.5'], [null, '@x', 'true']]);
  });
});

describe('offline marks (MK-v1)', () => {
  it('offers templates by permission, and only for mark sheets the user teaches', async () => {
    const codes = (await faculty.get('/imports/templates')).body.map((x: { code: string }) => x.code);
    expect(codes).toEqual(['MK-v1', 'QB-v1', 'AT-v1']);
    expect((await instB.get(`/imports/templates/MK-v1?sheetId=${sheetId}`)).status).toBe(404);
    expect((await faculty.get('/imports/templates/MK-v1')).status).toBe(422);
    expect((await faculty.get(`/imports/templates/XX-v1?sheetId=${sheetId}`)).status).toBe(404);
  });

  it('fills the template from the roster, with a hidden sheet naming the mark sheet', async () => {
    const wb = await template(faculty, `/imports/templates/MK-v1?sheetId=${sheetId}`);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Marks', 'How to fill', '_meta']);
    const [head, ...rows] = wb.sheets[0].rows;
    expect(head).toEqual(['Enrolment No', 'Student Name', 'Division', 'Subject Code', 'Assessment', 'Max Marks', 'Attendance', 'Total Marks', 'Remarks']);
    expect(rows.map((r) => [r[1], r[6], r[7] ?? null])).toEqual([
      ['Asha Rao', 'P', 18],
      ['Bala Rao', 'P', 5],
      ['Chitra Rao', 'EX', null],
    ]);
    expect(rows[0][3]).toBe('COM101');
    expect(rows[0][5]).toBe(20);
    expect(wb.sheets[2].rows).toEqual([['template', 'MK-v1'], ['sheetId', sheetId]]);
  });

  it('shows every error by row and column, writes nothing, and gives an error report', async () => {
    const wb = await template(faculty, `/imports/templates/MK-v1?sheetId=${sheetId}`);
    const [head, asha, bala] = wb.sheets[0].rows;
    const rows: Cell[][] = [
      head,
      [asha[0], asha[1], '', '', '', 20, 'P', 25, ''],
      [bala[0], bala[1], '', '', '', 20, 'AB', 4, ''],
      [],
      ['NOPE-1', 'Someone', '', '', '', 20, 'P', 10, ''],
      [asha[0], asha[1], '', '', '', 20, 'P', 10.555, ''],
    ];
    const r = await upload(faculty, `template=MK-v1&sheetId=${sheetId}`, refill(wb, 'Marks', rows), 'unit test 1.xlsx');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('checked');
    expect(r.body.rowsTotal).toBe(4);
    expect(r.body.rowsError).toBe(4);
    const issues = r.body.issues as Issue[];
    expect(issues.map((i) => [i.row, i.column])).toEqual([
      [0, 'Enrolment No'],
      [2, 'Total Marks'],
      [3, 'Total Marks'],
      [5, 'Enrolment No'],
      [6, 'Enrolment No'],
    ]);
    expect(issues[0].message).toMatch(/is missing from the file/);
    expect(issues[1].message).toBe('Must be from 0 to 20');
    expect(issues[4].message).toMatch(/appears again \(row 2\)/);
    expect(r.body.preview.map((p: { row: number }) => p.row)).toEqual([2, 3, 5, 6]);
    expect(r.body.preview[0].values[7]).toBe(25);

    const confirm = await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(confirm.status).toBe(409);
    const marks = (await faculty.get(`/mark-sheets/${sheetId}`)).body.roster.map((x: { marks: number | null }) => x.marks);
    expect(marks).toEqual([18, 5, null]);

    const report = await binary(faculty, `/imports/${r.body.id}/errors`);
    expect(report.status).toBe(200);
    expect(report.headers['content-disposition']).toContain('unit%20test%201-errors.xlsx');
    const back = readXlsx(report.body as Buffer);
    expect(back.sheets[0].rows[0][9]).toBe('Errors');
    expect(back.sheets[0].rows[1][9]).toBe('Total Marks: Must be from 0 to 20');
    expect(back.sheets[1].rows[1][0]).toMatch(/Enrolment No: .* is missing from the file/);
    const original = await binary(faculty, `/imports/${r.body.id}/file`);
    expect(Buffer.compare(original.body as Buffer, refill(wb, 'Marks', rows))).toBe(0);
  });

  it('confirms a clean file in one step, once, and records it', async () => {
    const wb = await template(faculty, `/imports/templates/MK-v1?sheetId=${sheetId}`);
    const [head, asha, bala, chitra] = wb.sheets[0].rows;
    // Columns in another order and the optional ones left out are fine.
    const rows: Cell[][] = [
      ['Total Marks', 'Attendance', 'Enrolment No', 'Remarks'],
      [19, 'p', asha[0], ''],
      ['', 'AB', bala[0], 'Unwell'],
      ['12.5', 'P', chitra[0], ''],
    ];
    expect(head.length).toBe(9);
    const r = await upload(faculty, `template=MK-v1&sheetId=${sheetId}`, refill(wb, 'Marks', rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    expect(r.body.rowsValid).toBe(3);
    expect((await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version + 1)).status).toBe(412);
    expect((await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version)).status).toBe(403);
    expect((await hod.postIf(`/imports/${r.body.id}/confirm`, r.body.version)).status).toBe(404);
    const ok = await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('imported');
    expect(ok.body.importedAt).toBeTruthy();
    expect((await faculty.postIf(`/imports/${r.body.id}/confirm`, ok.body.version)).status).toBe(409);
    const roster = (await faculty.get(`/mark-sheets/${sheetId}`)).body.roster as { attendance: string; marks: number | null }[];
    expect(roster.map((x) => [x.attendance, x.marks === null ? null : Number(x.marks)])).toEqual([
      ['present', 19],
      ['absent', null],
      ['present', 12.5],
    ]);
    const events = await owner(
      async (c) => (await c.query(`select action from ops.audit_logs where entity_id = $1 order by at`, [r.body.id])).rows.map((x) => x.action),
    );
    expect(events).toEqual(['imp.checked', 'imp.imported']);
    expect(bala[0]).toBeTruthy();
  });

  it('takes the marks sheet saved as CSV, checked against the page it is uploaded on', async () => {
    const t = await binary(faculty, `/imports/templates/MK-v1?sheetId=${sheetId}&format=csv`);
    expect(t.status).toBe(200);
    expect(t.headers['content-type']).toMatch(/^text\/csv/);
    expect(t.headers['content-disposition']).toMatch(/marks-.*\.csv/);
    const [head, asha, bala, chitra] = readCsv(t.body as Buffer, 'Marks').sheets[0].rows;
    expect(head).toEqual(['Enrolment No', 'Student Name', 'Division', 'Subject Code', 'Assessment', 'Max Marks', 'Attendance', 'Total Marks', 'Remarks']);
    expect([asha[1], asha[5], asha[7]]).toEqual(['Asha Rao', '20', '19']);
    const q = `template=MK-v1&sheetId=${sheetId}`;

    // Excel in a European locale saves with semicolons; a bad row is reported against its line.
    const bad = `Enrolment No;Attendance;Total Marks;Remarks\r\n${asha[0]};P;21;\r\n${bala[0]};P;4;\r\n`;
    const r = await upload(faculty, q, Buffer.from(bad, 'utf8'), 'marks.xlsx');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.fileName).toBe('marks.csv');
    expect((r.body.issues as Issue[]).map((i) => [i.row, i.column, i.message])).toEqual([
      [0, 'Enrolment No', expect.stringMatching(/is missing from the file/)],
      [2, 'Total Marks', 'Must be from 0 to 20'],
    ]);
    const original = await binary(faculty, `/imports/${r.body.id}/file`);
    expect(original.headers['content-type']).toMatch(/^text\/csv/);
    expect((original.body as Buffer).toString('utf8')).toBe(bad);
    const report = await binary(faculty, `/imports/${r.body.id}/errors`);
    expect(report.headers['content-disposition']).toContain('marks-errors.xlsx');
    const back = readXlsx(report.body as Buffer);
    expect([...back.sheets[0].rows[1].slice(0, 3), back.sheets[0].rows[1].at(-1)]).toEqual([asha[0], "P", "21", "Total Marks: Must be from 0 to 20"]);

    const good = writeCsv([head, [...asha.slice(0, 7), '17', ''], [...bala.slice(0, 6), 'P', '6', 'Recovered'], chitra]);
    const ok = await upload(faculty, q, good, 'marks.csv');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.issues).toEqual([]);
    expect((await faculty.postIf(`/imports/${ok.body.id}/confirm`, ok.body.version)).status).toBe(200);
    const roster = (await faculty.get(`/mark-sheets/${sheetId}`)).body.roster as { marks: number | null }[];
    expect(roster.map((x) => (x.marks === null ? null : Number(x.marks)))).toEqual([17, 6, 12.5]);
    // Another teacher's college cannot use the page at all, CSV or not.
    expect((await upload(instB, q, good, 'marks.csv')).status).toBe(404);
    // Binary that is neither a workbook nor UTF-8 text is refused.
    expect((await upload(faculty, q, Buffer.from([0x4e, 0x61, 0x6d, 0xe9, 0x0a]))).body.detail).toBe('Not an Excel workbook or a CSV file');
  });

  it('refuses files that are not this template, damaged files and closed mark sheets', async () => {
    const wb = await template(faculty, `/imports/templates/MK-v1?sheetId=${sheetId}`);
    const q = `template=MK-v1&sheetId=${sheetId}`;
    const noMeta = writeWorkbook([{ name: 'Marks', rows: wb.sheets[0].rows }]);
    expect((await upload(faculty, q, noMeta)).body.detail).toBe('Not a UCMAQS template');
    const otherSheet = writeWorkbook([{ name: 'Marks', rows: wb.sheets[0].rows }, { name: '_meta', hidden: true, rows: [['template', 'MK-v1'], ['sheetId', ids.batch]] }]);
    expect((await upload(faculty, q, otherSheet)).body.detail).toBe('Wrong template');
    expect((await upload(faculty, `template=QB-v1&subjectId=${ids.subject}`, refill(wb, 'Marks', wb.sheets[0].rows))).body.detail).toBe('Wrong template');
    const extra = await upload(faculty, q, refill(wb, 'Marks', [[...wb.sheets[0].rows[0], 'Grace Marks'], ...wb.sheets[0].rows.slice(1)]));
    expect(extra.status).toBe(422);
    expect(extra.body.errors[0].message).toBe('"Grace Marks" is not a column of this template');
    const missing = await upload(faculty, q, refill(wb, 'Marks', [['Enrolment No', 'Attendance', 'Remarks']]));
    expect(missing.body.errors.map((e: { message: string }) => e.message)).toEqual(['the "Total Marks" column is missing']);
    const pdf = await upload(faculty, q, Buffer.from('%PDF-1.4 hello'));
    expect([pdf.status, pdf.body.detail]).toEqual([422, 'Not an Excel workbook or a CSV file']);
    const good = refill(wb, 'Marks', wb.sheets[0].rows);
    const cut = await upload(faculty, q, good.subarray(0, good.length - 40));
    expect(cut.status).toBe(422);
    const big = await upload(faculty, q, Buffer.concat([good, Buffer.alloc(10 * 1024 * 1024)]));
    expect([big.status, big.body.detail]).toEqual([422, 'File too large']);
    expect((await upload(instB, q, good)).status).toBe(404);

    await owner(async (c) => c.query(`update exm.mark_sheets set status = 'submitted' where id = $1`, [sheetId]));
    const closed = await upload(faculty, q, good);
    expect(closed.status).toBe(409);
    expect(closed.body.detail).toMatch(/marks are submitted/);
  });
});

describe('question bank (QB-v1)', () => {
  const HEAD = ['Unit No', 'Topic', 'Question Text', 'Question Type', 'Option A', 'Option B', 'Option C', 'Option D', 'Correct Answer', 'Maximum Marks', 'Negative Marks', 'Difficulty Level', 'Bloom Level', 'Course Outcomes', 'Explanation'];
  const q = () => `template=QB-v1&subjectId=${ids.subject}`;
  const good: Cell[][] = [
    [1, 'Journal entries', 'Which account is debited when cash is received?', 'MCQ', 'Cash', 'Capital', 'Sales', '', 'A', 1, 0.25, 'Easy', 'Remember', 'CO1', 'Cash comes in'],
    [1, '', 'Which of these are assets?', 'MSQ', 'Cash', 'Debtors', 'Creditors', 'Stock', 'A, B, D', 2, '', 'Medium', 'Understand', '', ''],
    [1, '', 'Every debit has an equal credit.', 'TF', '', '', '', '', 'TRUE', 1, '', 'Easy', '', '', ''],
    [2, '', 'Gross profit = sales minus ____ of goods sold.', 'FIB', '', '', '', '', 'cost | Cost', 1, '', 'Easy', '', '', ''],
    [2, '', 'Sales 1000, cost 750: gross profit percentage?', 'NUMERICAL', '', '', '', '', '25±0.5', 2, '', 'Medium', 'Apply', 'co1', ''],
    [2, 'Trading account', 'Explain the purpose of a trading account.', 'LONG', '', '', '', '', '', 5, '', 'Hard', 'Analyze', 'CO1', ''],
  ];

  it('lists the syllabus units, topics and course outcomes to choose from', async () => {
    const wb = await template(faculty, `/imports/templates/QB-v1?subjectId=${ids.subject}`);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Questions', 'Allowed values', '_meta']);
    expect(wb.sheets[0].rows[0]).toContain('Option F');
    const guide = wb.sheets[1].rows.map((r) => r.join(' / '));
    expect(guide).toContain('1 / Basics / Journal entries');
    expect(guide.some((g) => g.startsWith('CO1 / Records transactions'))).toBe(true);
    expect((await instB.get(`/imports/templates/QB-v1?subjectId=${ids.subject}`)).status).toBe(404);
  });

  it('checks answers against the question type, units, outcomes and duplicates', async () => {
    const wb = await template(faculty, `/imports/templates/QB-v1?subjectId=${ids.subject}`);
    const rows: Cell[][] = [
      HEAD,
      ...good,
      [9, '', 'A question in a unit that does not exist?', 'TF', '', '', '', '', 'TRUE', 1, '', 'Easy', '', '', ''],
      [1, '', 'Pick one', 'MCQ', 'X', 'Y', '', '', 'G', 1, '', 'Easy', '', '', ''],
      [1, '', 'Every debit has an equal credit.', 'TF', '', '', '', '', 'FALSE', 1, '', 'Easy', '', '', ''],
      [1, '', 'Only one option?', 'MCQ', 'X', '', '', '', 'A', 1, '', 'Easy', '', 'CO9', ''],
      [1, '', 'Essay with an answer', 'LONG', '', '', '', '', 'yes', 5, '', 'Extreme', '', '', ''],
      [1, '', 'Which account is debited when the cash is received?', 'MCQ', 'Cash', 'Capital', 'Sales', '', 'A', 1, '', 'Easy', '', '', ''],
    ];
    const r = await upload(faculty, q(), refill(wb, 'Questions', rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const issues = (r.body.issues as Issue[]).map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);
    expect(issues).toEqual([
      '7 warning Topic: "Trading account" is not a topic of unit 2; the question is saved without a topic',
      "8 error Unit No: Unit 9 is not in this subject's syllabus",
      '9 error Correct Answer: One letter, A to F',
      '10 error Question Text: The same question appears in row 4',
      '11 error Course Outcomes: CO9 is not a course outcome of this subject',
      '12 error Correct Answer: Leave empty: a teacher marks this type',
      '12 error Difficulty Level: Easy, Medium or Hard',
      '13 warning Question Text: Nearly the same as the question in row 2',
    ]);
    expect(r.body.rowsError).toBe(5);
    expect((await faculty.postIf(`/imports/${r.body.id}/discard`, r.body.version)).status).toBe(200);
    expect((await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version + 1)).status).toBe(409);
  });

  it('imports the good rows as draft questions, and then sees them as duplicates', async () => {
    const wb = await template(faculty, `/imports/templates/QB-v1?subjectId=${ids.subject}`);
    const file = refill(wb, 'Questions', [HEAD, ...good]);
    const r = await upload(faculty, q(), file, 'unit 1 and 2.xlsx');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues.filter((i: Issue) => i.level === 'error')).toEqual([]);
    const ok = await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.createdCount).toBe(6);
    const created = await owner(
      async (c) =>
        (
          await c.query(
            `select q.type::text, q.answer, q.status::text, q.created_by = $2 as mine, cardinality(q.co_ids) as cos, t.title as topic
               from qbk.questions q left join acad.topics t on t.id = q.topic_id
              where q.id in (select unnest(created_ids) from imp.batches where id = $1) order by q.created_at, q.id`,
            [r.body.id, w.users.facultyA.id],
          )
        ).rows,
    );
    expect(created.map((x) => x.type).sort()).toEqual(['fib', 'long', 'mcq', 'msq', 'numerical', 'tf']);
    expect(created.every((x) => x.mine && x.status === 'draft')).toBe(true);
    const by = Object.fromEntries(created.map((x) => [x.type, x]));
    expect(by.mcq.answer).toBe('A');
    expect(by.mcq.topic).toBe('Journal entries');
    expect(by.msq.answer).toEqual(['A', 'B', 'D']);
    expect(by.numerical.answer).toEqual({ value: 25, tolerance: 0.5 });
    expect(by.fib.answer).toEqual(['cost', 'Cost']);
    expect(by.long.cos).toBe(1);

    const again = await upload(faculty, q(), file);
    expect(again.body.rowsError).toBe(6);
    expect((again.body.issues as Issue[])[0].message).toBe('The same question is already in the bank');
    // A rewording of a question now in the bank is only a warning; the row can still be imported.
    const near = await upload(faculty, q(), refill(wb, 'Questions', [HEAD, [1, '', 'Explain the purpose of the trading account.', 'LONG', '', '', '', '', '', 5, '', 'Hard', '', '', '']]));
    expect(near.body.rowsError).toBe(0);
    expect((near.body.issues as Issue[]).map((i) => `${i.level}: ${i.message}`)).toEqual([
      'warning: Nearly the same as a question already in the bank: "Explain the purpose of a trading account."',
    ]);
    expect((await faculty.postIf(`/imports/${near.body.id}/discard`, near.body.version)).status).toBe(200);
  });
});

describe('import history', () => {
  it("shows people their own imports, and admins every import in their institution only", async () => {
    const mine = (await faculty.get('/imports')).body;
    expect(mine.items.length).toBe(8);
    expect(mine.canSeeAll).toBe(false);
    expect(new Set(mine.items.map((x: { templateTitle: string }) => x.templateTitle))).toEqual(new Set(['Offline marks', 'Question bank']));
    const admin = (await instA.get('/imports')).body;
    expect(admin.items.length).toBe(8);
    expect(admin.canSeeAll).toBe(true);
    expect((await instA.get('/imports?mine=true')).body.items).toEqual([]);
    expect((await instA.get('/imports?status=imported')).body.items.length).toBe(3);
    expect((await hod.get('/imports')).body.items).toEqual([]);
    expect((await instB.get('/imports')).body.items).toEqual([]);
    const id = mine.items[0].id;
    expect((await instA.get(`/imports/${id}`)).status).toBe(200);
    expect((await binary(instA, `/imports/${id}/file`)).status).toBe(200);
    expect((await hod.get(`/imports/${id}`)).status).toBe(404);
    expect((await instB.get(`/imports/${id}`)).status).toBe(404);
    expect((await binary(instB, `/imports/${id}/errors`)).status).toBe(404);
    const one = (await faculty.get(`/imports/${id}`)).body;
    expect(one.createdByName).toBe('faculty-a');
  });
});

describe('students (ST-v1)', () => {
  const aadhaar = (n: number) => {
    const base = `8${String(Date.now() % 1e7).padStart(7, '0')}${String(n).padStart(3, '0')}`;
    return base + verhoeffDigit(base);
  };
  const ST = [
    'First Name', 'Middle Name', 'Last Name', 'Date of Birth', 'Gender', 'Category', 'Email', 'Mobile', 'Aadhaar', 'ABC ID', 'Division', 'Admission Date', 'Enrolment No', 'PRN',
    'Guardian Relation', 'Guardian Name', 'Guardian Mobile', 'Guardian Email', 'Previous Level', 'Previous Qualification', 'Previous Board or University',
    'Previous Institution', 'Previous Year of Passing', 'Previous Marks Obtained', 'Previous Marks Max', 'Consent Given By', 'Consent Notice Version',
  ];
  const row = (v: Record<string, Cell>) => ST.map((h) => v[h] ?? null);
  const q = () => `template=ST-v1&batchId=${ids.batch}`;
  const a1 = aadhaar(1);
  const a2 = aadhaar(2);

  beforeAll(async () => {
    await owner(async (c) => {
      await c.query(`insert into stu.reservation_categories (group_id, code, name) values ($1, $2, 'Open category')`, [w.groups.g1, `OP${w.suffix}`.slice(0, 16)]);
      await c.query(`insert into acad.divisions (group_id, institution_id, batch_id, code) values ($1, $2, $3, 'A')`, [w.groups.g1, w.institutions.a, ids.batch]);
    });
  });

  it('reads dates typed either way or stored by Excel', () => {
    expect(isoDate('2007-08-15')).toBe('2007-08-15');
    expect(isoDate('15/08/2007')).toBe('2007-08-15');
    expect(isoDate(39309)).toBe('2007-08-15');
    expect(isoDate('31-02-2007')).toBeNull();
    expect(isoDate('soon')).toBeNull();
  });

  it('makes a template for one batch, for people who manage students there', async () => {
    const wb = await template(instA, `/imports/templates/ST-v1?batchId=${ids.batch}`);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Students', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(ST);
    const guide = wb.sheets[1].rows.map((r) => r.join(' '));
    expect(guide[0]).toContain('BCW-26');
    expect(guide.find((g) => g.startsWith('Division'))).toContain('A');
    expect((await faculty.get(`/imports/templates/ST-v1?batchId=${ids.batch}`)).status).toBe(403);
    expect((await instB.get(`/imports/templates/ST-v1?batchId=${ids.batch}`)).status).toBe(404);
  });

  it('checks every column and warns about people who may already have a record', async () => {
    const wb = await template(instA, `/imports/templates/ST-v1?batchId=${ids.batch}`);
    const ok = { 'Date of Birth': '2008-03-01', Gender: 'Female', 'Admission Date': '2026-07-01', 'Consent Given By': 'Self', 'Consent Notice Version': 'N1' };
    const rows: Cell[][] = [
      ST,
      row({ ...ok, 'First Name': 'Asha', 'Last Name': 'Rao', 'Date of Birth': '10-01-2006' }),
      row({ ...ok, 'First Name': 'Bad', 'Date of Birth': '31-02-2008', Gender: 'X', Division: 'Z', Aadhaar: '123412341234' }),
      row({ ...ok, 'First Name': 'Kid', 'Consent Given By': 'Guardian', 'Previous Level': 'HSC', 'Previous Marks Obtained': 400 }),
      row({ ...ok, 'First Name': 'Num', 'Enrolment No': 'X-1', Email: 'not-an-email' }),
      row({ ...ok, 'First Name': 'Num2', 'Enrolment No': 'x-1' }),
      row({ ...ok, 'First Name': 'Young', 'Date of Birth': '2012-01-01' }),
    ];
    const r = await upload(instA, q(), refill(wb, 'Students', rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const issues = (r.body.issues as Issue[]).map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);
    expect(issues).toEqual([
      '2 warning First Name: Student ' + issues[0].split('Student ')[1],
      '3 error Date of Birth: A date such as 2007-08-15 or 15-08-2007',
      '3 error Gender: Female, Male, Transgender or Undisclosed',
      '3 error Division: "Z" is not a division of this batch',
      '3 error Aadhaar: Not a valid Aadhaar number (12 digits with a valid check digit)',
      '4 error Guardian Name: Give the guardian’s name when a guardian consents, and only then',
      '4 error Previous Qualification: Required with previous education, at least 2 characters',
      '4 error Previous Board or University: Required with previous education, at least 2 characters',
      '4 error Previous Year of Passing: A year such as 2025',
      '4 error Previous Marks Max: Give both marks obtained and maximum marks, or neither',
      '5 error Email: Invalid email address',
      '6 error Enrolment No: x-1 appears again (row 5)',
      '7 error Consent Given By: Under 18: consent must come from a guardian (DPDP Act)',
    ]);
    expect(issues[0]).toMatch(/same name and date of birth; check this is a different person$/);
  });

  it('imports new students with guardian, education and consent, keeping Aadhaar encrypted and masked', async () => {
    const wb = await template(instA, `/imports/templates/ST-v1?batchId=${ids.batch}`);
    const rows: Cell[][] = [
      ST,
      row({
        'First Name': 'Meera', 'Last Name': 'Joshi', 'Date of Birth': 39309, Gender: 'F', Category: `OP${w.suffix}`.slice(0, 16), Mobile: 9876500001, Aadhaar: Number(a1),
        Division: 'a', 'Admission Date': 46204, 'Guardian Relation': 'Mother', 'Guardian Name': 'Sunita Joshi', 'Guardian Mobile': '9876500002',
        'Previous Level': 'Higher secondary', 'Previous Qualification': 'HSC Commerce', 'Previous Board or University': 'Maharashtra Board', 'Previous Year of Passing': 2026,
        'Previous Marks Obtained': 480, 'Previous Marks Max': 600, 'Consent Given By': 'Guardian', 'Consent Notice Version': 'N1',
      }),
      row({ 'First Name': 'Kabir', 'Date of Birth': '2007-11-02', Gender: 'Male', Aadhaar: `${a2.slice(0, 4)} ${a2.slice(4, 8)} ${a2.slice(8)}`, 'Admission Date': '2026-07-01', 'Enrolment No': 'IMP/26/1', 'Consent Given By': 'Self', 'Consent Notice Version': 'N1' }),
    ];
    const r = await upload(instA, q(), refill(wb, 'Students', rows), 'new students.xlsx');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    const col = r.body.columns.indexOf('Aadhaar');
    expect(r.body.preview[0].values[col]).toBe(`XXXXXXXX${a1.slice(-4)}`);
    const stored = await owner(async (c) => JSON.stringify((await c.query('select payload from imp.batches where id = $1', [r.body.id])).rows[0].payload));
    expect(stored).not.toContain(a1);
    expect(stored).not.toContain(a2.slice(0, 8));

    const ok = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.createdCount).toBe(2);
    const made = await owner(
      async (c) =>
        (
          await c.query(
            `select s.first_name, s.date_of_birth::text as dob, s.aadhaar_last4, e.enrolment_no, e.admitted_on::text as admitted, d.code as division, e.batch_id,
                    (select count(*)::int from stu.guardians g where g.student_id = s.id and g.is_primary) as guardians,
                    (select count(*)::int from stu.education_history h where h.student_id = s.id) as education,
                    (select given_by from stu.consents k where k.student_id = s.id) as consent
               from stu.students s join stu.enrolments e on e.student_id = s.id left join acad.divisions d on d.id = e.division_id
              where s.id in (select unnest(created_ids) from imp.batches where id = $1) order by s.first_name`,
            [r.body.id],
          )
        ).rows,
    );
    expect(made.map((m) => [m.first_name, m.dob, m.aadhaar_last4, m.admitted, m.division, m.batch_id === ids.batch, m.guardians, m.education, m.consent])).toEqual([
      ['Kabir', '2007-11-02', a2.slice(-4), '2026-07-01', null, true, 0, 0, 'self'],
      ['Meera', '2007-08-15', a1.slice(-4), '2026-07-01', 'A', true, 1, 1, 'guardian'],
    ]);
    expect(made[0].enrolment_no).toBe('IMP/26/1');

    const report = readXlsx((await binary(instA, `/imports/${r.body.id}/errors`)).body as Buffer);
    expect(report.sheets[0].rows[1][8]).toBe(`XXXXXXXX${a1.slice(-4)}`);
    expect((await binary(instA, `/imports/${r.body.id}/file`)).status).toBe(200);

    const again = await upload(instA, q(), refill(wb, 'Students', rows));
    const msgs = (again.body.issues as Issue[]).filter((i) => i.level === 'error').map((i) => `${i.row} ${i.column}: ${i.message}`);
    expect(msgs[0]).toMatch(/^2 Aadhaar: Student .* in your group has this Aadhaar number; enrol that record instead$/);
    expect(msgs).toContain('3 Enrolment No: IMP/26/1 is already used in this institution');
  });
});
