import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instB: Client;
let faculty: Client;
let hod: Client;
let ids: Record<string, string>;
const no: Record<string, string> = {};
const lec: Record<string, string> = {};
let P = '';
let A = '';

const AT = ['Lecture ID', 'Enrolment No', 'Status', 'Reason', 'Topic Covered'];
const row = (v: Record<string, Cell>) => AT.map((h) => v[h] ?? null);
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
const upload = (c: Client, body: Buffer) =>
  c.agent
    .post(`/api/v1/imports/check?template=AT-v1&batchId=${ids.batch}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'attendance.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Attendance' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/AT-v1?batchId=${ids.batch}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  ids = await seedClass(t, w);
  P = `P${w.suffix}`.slice(0, 8);
  A = `A${w.suffix}`.slice(0, 8);
  await owner(async (c) => {
    for (const n of ['Asha', 'Bala', 'Chitra']) no[n] = (await c.query('select enrolment_no from stu.enrolments where id = $1', [ids[n]])).rows[0].enrolment_no;
    const base = (await c.query(`select * from tt.lectures where lecture_no = $1`, [`EW${w.suffix}-1`])).rows[0];
    const add = async (key: string, d: number, status: string) => {
      lec[key] = `${key}${w.suffix}`;
      return (
        await c.query(
          `insert into tt.lectures (group_id, institution_id, lecture_no, assignment_id, term_id, batch_id, subject_id, kind, faculty_user_id,
                                    scheduled_faculty_user_id, lecture_date, start_time, end_time, status, topic_covered)
           values ($1, $2, $3, $4, $5, $6, $7, 'lecture', $8, $8, $9, '11:00', '12:00', $10, $11) returning id`,
          [base.group_id, base.institution_id, lec[key], base.assignment_id, base.term_id, base.batch_id, base.subject_id, base.faculty_user_id, day(d), status, status === 'completed' ? 'Ledgers' : null],
        )
      ).rows[0].id as string;
    };
    lec.recent = `EW${w.suffix}-1`;
    await add('OPEN', -1, 'scheduled');
    const old = await add('OLD', -40, 'completed');
    await add('LOST', -41, 'scheduled');
    await add('SOON', 2, 'scheduled');
    // New lectures start as scheduled; complete the two that were taught.
    await c.query(`update tt.lectures set status = 'completed', topic_covered = 'Ledgers' where lecture_no = any($1)`, [[lec.recent, lec.OLD]]);
    await c.query('begin');
    await c.query(`select set_config('app.att_correction', 'on', true)`);
    for (const n of ['Asha', 'Bala', 'Chitra']) {
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) select group_id, institution_id, $1, $2, (select id from att.status_codes where code = $3) from tt.lectures where id = $1`, [
        old, ids[n], A,
      ]);
    }
    await c.query('commit');
  });
});

afterAll(() => t?.close());

describe('attendance back-entry (AT-v1)', () => {
  it('makes a template listing the lectures the teacher can mark', async () => {
    const wb = await template(faculty);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Attendance', 'Lectures', 'How to fill', '_meta']);
    const listed = wb.sheets[1].rows.slice(1).map((r) => `${r[0]} ${r[5]}`);
    expect(listed).toContain(`${lec.OPEN} Not marked yet; window open`);
    expect(listed).toContain(`${lec.OLD} Marked; window closed (correction request)`);
    expect(listed).toContain(`${lec.LOST} Not marked; window closed`);
    expect(listed).toContain(`${lec.recent} Marked; window open`);
    expect(listed.some((l) => l.startsWith(lec.SOON))).toBe(false);
    expect((await binary(instB, `/imports/templates/AT-v1?batchId=${ids.batch}`)).status).toBe(404);
  });

  it('checks every row against the lecture, the class and the marking window', async () => {
    const wb = await template(faculty);
    const r = await upload(faculty, refill(wb, [
      AT,
      row({ 'Lecture ID': lec.SOON, 'Enrolment No': no.Asha, Status: P }),
      row({ 'Lecture ID': lec.recent, 'Enrolment No': 'NOPE', Status: 'X' }),
      row({ 'Lecture ID': lec.recent, 'Enrolment No': no.Chitra, Status: P }),
      row({ 'Lecture ID': lec.recent, 'Enrolment No': no.Chitra.toLowerCase(), Status: A }),
      row({ 'Lecture ID': lec.OLD, 'Enrolment No': no.Asha, Status: P }),
      row({ 'Lecture ID': lec.OLD, 'Enrolment No': no.Bala, Status: A }),
      row({ 'Lecture ID': lec.LOST, 'Enrolment No': no.Asha, Status: P }),
      row({ 'Lecture ID': lec.OPEN, 'Enrolment No': no.Asha, Status: P }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      `2 error Lecture ID: ${lec.SOON} is not a lecture of this batch that you can mark and that has started`,
      '3 error Enrolment No: NOPE is not enrolled in this batch',
      `3 error Status: Use one of ${A}, ${P}`,
      `5 error Enrolment No: ${no.Chitra.toLowerCase()} appears again for ${lec.recent} (row 4)`.replace(no.Chitra.toLowerCase(), no.Chitra),
      `6 error Reason: The marking window for ${lec.OLD} has closed: give a reason for the correction, 5 to 500 characters`,
      '7 warning Status: Already marked ' + A.toUpperCase() + '; skipped',
      `8 error Lecture ID: ${lec.LOST} was never marked and its marking window has closed; it cannot be back-entered`,
      `9 error Enrolment No: ${lec.OPEN} is not marked yet: every student needs a row (missing ${[no.Bala, no.Chitra].sort().join(', ')})`,
      `9 error Topic Covered: ${lec.OPEN} is not marked yet: give the topic covered in one of its rows`,
    ]);
  });

  it('marks open lectures, completes an unmarked one and sends closed ones for approval', async () => {
    const wb = await template(faculty);
    const r = await upload(faculty, refill(wb, [
      AT,
      row({ 'Lecture ID': lec.recent, 'Enrolment No': no.Chitra, Status: P }),
      row({ 'Lecture ID': lec.OPEN, 'Enrolment No': no.Asha, Status: P, 'Topic Covered': 'Trial balance' }),
      row({ 'Lecture ID': lec.OPEN, 'Enrolment No': no.Bala, Status: A }),
      row({ 'Lecture ID': lec.OPEN, 'Enrolment No': no.Chitra, Status: P }),
      row({ 'Lecture ID': lec.OLD, 'Enrolment No': no.Asha, Status: P, Reason: 'Was at the practical exam duty, register sheet attached' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    const done = await faculty.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(5);

    const facts = await owner(async (c) => ({
      marks: (
        await c.query(
          `select l.lecture_no as l, e.enrolment_no as e, s.code, m.source from att.marks m join tt.lectures l on l.id = m.lecture_id join stu.enrolments e on e.id = m.enrolment_id
             join att.status_codes s on s.id = m.status_code_id where l.lecture_no = any($1) order by 1, 2`,
          [[lec.recent, lec.OPEN, lec.OLD]],
        )
      ).rows.map((x) => `${x.l} ${x.e} ${x.code} ${x.source}`),
      open: (await c.query('select status, topic_covered from tt.lectures where lecture_no = $1', [lec.OPEN])).rows[0],
    }));
    expect(facts.open).toEqual({ status: 'completed', topic_covered: 'Trial balance' });
    expect(facts.marks).toContain(`${lec.recent} ${no.Chitra} ${P} import`);
    expect(facts.marks).toContain(`${lec.OPEN} ${no.Bala} ${A} import`);
    // The closed lecture is unchanged until the correction is approved by someone else.
    expect(facts.marks).toContain(`${lec.OLD} ${no.Asha} ${A} manual`);
    const pending = (await hod.get(`/attendance-corrections?status=pending`)).body.data as { id: string; version: number; lectureNo: string; enrolmentNo: string; canDecide: boolean }[];
    const corr = pending.find((p) => p.lectureNo === lec.OLD)!;
    expect(corr).toMatchObject({ enrolmentNo: no.Asha, canDecide: true });

    // The same correction again waits for the first one.
    const again = await upload(faculty, refill(wb, [AT, row({ 'Lecture ID': lec.OLD, 'Enrolment No': no.Asha, Status: P, Reason: 'Asking a second time' })]));
    expect(issues(again.body)).toEqual([`2 error Enrolment No: A correction for ${no.Asha} in ${lec.OLD} is already waiting for a decision`]);
  });
});
