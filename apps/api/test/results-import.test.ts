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
const no: Record<string, string> = {};

const AR = [
  'Enrolment No', 'Period No', 'Academic Year', 'Subject Code', 'Subject Name', 'Credits', 'Marks Obtained', 'Marks Max', 'Grade', 'Grade Points', 'Passed',
  'Period Result', 'SGPA', 'CGPA',
];
const row = (v: Record<string, Cell>) => AR.map((h) => v[h] ?? null);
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
const upload = (c: Client, body: Buffer) =>
  c.agent
    .post(`/api/v1/imports/check?template=AR-v1&batchId=${ids.batch}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'results.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Results' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/AR-v1?batchId=${ids.batch}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);
const runs = () =>
  owner(
    async (c) =>
      (await c.query(`select id, period_seq as p, revision, status, source, note, version from exm.result_runs where batch_id = $1 order by period_seq, revision`, [ids.batch])).rows,
  );
const asha = (v: Record<string, Cell> = {}) =>
  row({ 'Enrolment No': no.Asha, 'Period No': 2, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'A', 'Grade Points': 8, Passed: 'Yes', 'Period Result': 'ATKT', SGPA: 6.5, CGPA: 6.5, ...v });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  await owner(async (c) => {
    for (const n of ['Asha', 'Bala', 'Chitra']) no[n] = (await c.query('select enrolment_no from stu.enrolments where id = $1', [ids[n]])).rows[0].enrolment_no;
  });
});

afterAll(() => t?.close());

describe('historical results (AR-v1)', () => {
  it('makes a template with the periods, the curriculum and what an import will do', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Results', 'Periods', 'Subjects', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(AR);
    expect(wb.sheets[1].rows.slice(1).map((r) => `${r[0]} ${r[2]}`)).toContain('2 No results yet: a new imported draft');
    expect(wb.sheets[1].rows[1][2]).toBe('Period 1 has results computed from marks; correct them with Revise');
    expect(wb.sheets[1].rows.length).toBe(7);
    expect(wb.sheets[2].rows.slice(1).map((r) => `${r[0]} ${r[1]} ${r[3]}`)).toEqual(['1 COM101 4']);
    expect((await binary(instB, `/imports/templates/AR-v1?batchId=${ids.batch}`)).status).toBe(404);
    expect((await binary(faculty, `/imports/templates/AR-v1?batchId=${ids.batch}`)).status).toBe(403);
  });

  it('checks each row and that a student’s period result agrees across rows', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      AR,
      row({ 'Enrolment No': 'NOPE', 'Period No': 9, 'Academic Year': 'AY-X', 'Subject Code': '!', Grade: 'TOOLONG', 'Grade Points': 'x', Passed: 'maybe', 'Period Result': 'Great' }),
      asha({ 'Subject Code': 'OLD9', 'Marks Obtained': 30 }),
      asha({ 'Marks Obtained': 120, 'Marks Max': 100, SGPA: 100 }),
      asha(),
      asha({ 'Subject Code': 'com101', Grade: 'b' }),
      asha({ 'Subject Code': 'OLD8', 'Subject Name': 'Old paper', Credits: 2, Passed: 'No', SGPA: 7 }),
      asha({ 'Period No': 1 }),
      row({ 'Enrolment No': no.Bala, 'Period No': 2, 'Academic Year': '2019-20', 'Subject Code': 'COM101', Grade: 'A', 'Grade Points': 8, Passed: 'Yes', 'Period Result': 'Pass' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 error Enrolment No: NOPE is not enrolled in this batch',
      '2 error Period No: 9 is not a period of this programme (see the Periods sheet)',
      '2 error Academic Year: AY-X is not an academic year of this institution',
      '2 error Subject Code: 2 to 40 letters, digits, dot, dash or underscore',
      '2 error Subject Name: Needed for a subject that is not in this period’s curriculum',
      '2 error Credits: Needed for a subject that is not in this period’s curriculum',
      '2 error Grade: 1 to 4 letters, digits, + or -',
      '2 error Grade Points: A number from 0 to 100',
      '2 error Passed: Yes or No',
      '2 error Period Result: Pass, ATKT, Fail or Withheld',
      '3 error Subject Name: Needed for a subject that is not in this period’s curriculum',
      '3 error Credits: Needed for a subject that is not in this period’s curriculum',
      '3 error Marks Max: Give both marks obtained and the maximum, or neither',
      '4 error Marks Obtained: More than the maximum, 100',
      '4 error SGPA: A number from 0 to 99.999',
      '5 warning Subject Code: COM101 is not in period 2 of this programme’s curriculum; kept as written',
      '6 error Subject Code: com101 appears again for ' + no.Asha + ' in period 2 (row 5)',
      '7 error SGPA: Differs from row 5 for ' + no.Asha + ' in period 2',
      '8 error Period No: Period 1 has results computed from marks; correct them with Revise',
      '9 error Academic Year: 2019-20 is not an academic year of this institution',
    ]);
  });

  it('loads results as an imported draft that is never recomputed, then publishes it', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      AR,
      asha({ 'Marks Obtained': 72, 'Marks Max': 100 }),
      asha({ 'Subject Code': 'OLD8', 'Subject Name': 'Old paper', Credits: 2, Grade: 'F', 'Grade Points': 0, Passed: 'No' }),
      row({ 'Enrolment No': no.Bala, 'Period No': 2, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'b+', 'Grade Points': 7, Passed: 'Yes', 'Period Result': 'Pass', SGPA: 7, CGPA: 7 }),
      row({ 'Enrolment No': no.Chitra, 'Period No': 4, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'C', 'Grade Points': 5, Passed: 'No', 'Period Result': 'Pass' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 warning Subject Code: COM101 is not in period 2 of this programme’s curriculum; kept as written',
      '3 warning Subject Code: OLD8 is not in period 2 of this programme’s curriculum; kept as written',
      '5 warning Subject Code: COM101 is not in period 4 of this programme’s curriculum; kept as written',
      '5 warning Period Result: Pass, though a subject of this student in period 4 is not passed',
    ]);
    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(3);

    const made = await runs();
    expect(made.map((x) => `${x.p} r${x.revision} ${x.status} ${x.source}`)).toEqual(['1 r1 published computed', '2 r1 draft imported', '4 r1 draft imported']);
    const run = await instA.get(`/result-runs/${made[1].id}`);
    expect(run.body.source).toBe('imported');
    const a = run.body.results.find((x: { enrolmentNo: string }) => x.enrolmentNo === no.Asha);
    expect(a).toMatchObject({ status: 'atkt', sgpa: 6.5, cgpa: 6.5, creditsAttempted: 6, creditsEarned: 4, backlogs: 1 });
    expect(a.subjects.map((s: { code: string; subjectId: string | null; grade: string; percent: number; passed: boolean }) => [s.code, s.subjectId, s.grade, s.percent, s.passed])).toEqual([
      ['COM101', ids.subject, 'A', 72, true],
      ['OLD8', null, 'F', 0, false],
    ]);
    expect(run.body.results.find((x: { enrolmentNo: string }) => x.enrolmentNo === no.Bala).subjects[0].grade).toBe('B+');

    expect((await instA.post(`/result-runs/${made[1].id}/compute`)).status).toBe(409);
    expect((await instA.post('/result-runs', { batchId: ids.batch, periodSeq: 1, academicYearId: ids.year })).status).toBe(409);

    const pub = await instA.postIf(`/result-runs/${made[1].id}/publish`, made[1].version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const mine = await instA.get(`/enrolments/${ids.Asha}/results`);
    expect(mine.body.data.map((x: { periodSeq: number; status: string }) => `${x.periodSeq} ${x.status}`)).toEqual(['1 pass', '2 atkt']);
    expect((await instA.post(`/result-runs/${made[1].id}/revise`, { note: 'Fix a grade from the ledger' })).status).toBe(409);
  });

  it('turns a corrected file into a new revision of a published imported result', async () => {
    const wb = await template(instA);
    expect(wb.sheets[1].rows.slice(1).map((r) => `${r[0]} ${r[2]}`)).toEqual(
      expect.arrayContaining(['2 Published imported results: the file becomes revision 2', '4 Imported draft: the file replaces it']),
    );
    const r = await upload(instA, refill(wb, [AR, asha({ 'Period Result': 'Pass', SGPA: 7.25, CGPA: 7.25 })]));
    expect(issues(r.body)).toEqual([
      '2 warning Subject Code: COM101 is not in period 2 of this programme’s curriculum; kept as written',
      `2 warning Enrolment No: 1 student(s) in the published result for period 2 are not in this file and will not be in revision 2`]);
    expect((await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version)).status).toBe(200);
    const made = (await runs()).filter((x) => x.p === 2);
    expect(made.map((x) => `r${x.revision} ${x.status} ${x.source} ${x.note}`)).toEqual(['r1 published imported Imported from results.xlsx', 'r2 draft imported Imported from results.xlsx']);
    expect((await instA.postIf(`/result-runs/${made[1].id}/publish`, made[1].version, undefined, 'Corrected from the old ledger')).status).toBe(200);
    expect((await runs()).filter((x) => x.p === 2).map((x) => x.status)).toEqual(['superseded', 'published']);
    const mine = await instA.get(`/enrolments/${ids.Asha}/results`);
    expect(mine.body.data).toMatchObject([{ periodSeq: 1 }, { periodSeq: 2, revision: 2, status: 'pass', sgpa: 7.25 }]);
  });

  it('replaces an imported draft, and leaves results computed from marks alone', async () => {
    await owner((c) =>
      c.query(
        `insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id) select group_id, institution_id, id, 3, $2 from acad.batches where id = $1`,
        [ids.batch, ids.year],
      ),
    );
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      AR,
      row({ 'Enrolment No': no.Chitra, 'Period No': 4, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'B', 'Grade Points': 7, Passed: 'Yes', 'Period Result': 'Pass' }),
      row({ 'Enrolment No': no.Chitra, 'Period No': 3, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'B', 'Grade Points': 7, Passed: 'Yes', 'Period Result': 'Pass' }),
    ]));
    expect(issues(r.body)).toEqual([
      '2 warning Subject Code: COM101 is not in period 4 of this programme’s curriculum; kept as written',
      '3 error Period No: Period 3 has results computed from marks in draft; publish them first',
    ]);
    const ok = await upload(instA, refill(wb, [AR, row({ 'Enrolment No': no.Chitra, 'Period No': 4, 'Academic Year': 'AY-W', 'Subject Code': 'COM101', Grade: 'B', 'Grade Points': 7, Passed: 'Yes', 'Period Result': 'Pass' })]));
    expect((await instA.postIf(`/imports/${ok.body.id}/confirm`, ok.body.version)).status).toBe(200);
    const p2 = (await runs()).filter((x) => x.p === 4);
    expect(p2.map((x) => `r${x.revision} ${x.status}`)).toEqual(['r1 draft']);
    const run = await instA.get(`/result-runs/${p2[0].id}`);
    expect(run.body.results.map((x: { subjects: { grade: string }[] }) => x.subjects[0].grade)).toEqual(['B']);
  });
});
