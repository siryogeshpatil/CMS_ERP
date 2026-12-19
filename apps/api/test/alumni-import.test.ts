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
const YEAR = new Date().getFullYear();

const AL = [
  'Enrolment No', 'Graduation Year', 'First Name', 'Middle Name', 'Last Name', 'Date of Birth', 'Gender', 'Admission Date', 'Consent Notice Version',
  'Email', 'Mobile', 'City', 'Country', 'Occupation', 'Organisation', 'Designation', 'LinkedIn URL',
];
const row = (v: Record<string, Cell>) => AL.map((h) => v[h] ?? null);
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
    .post(`/api/v1/imports/check?template=AL-v1&batchId=${ids.batch}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'alumni.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Alumni' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/AL-v1?batchId=${ids.batch}`);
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
  ids = await seedClass(t, w);
  await owner(async (c) => {
    for (const n of ['Asha', 'Bala', 'Chitra']) no[n] = (await c.query('select enrolment_no from stu.enrolments where id = $1', [ids[n]])).rows[0].enrolment_no;
    await c.query(`update stu.enrolments set status = 'completed' where id = any ($1::uuid[])`, [[ids.Asha, ids.Bala]]);
  });
  const conv = await instA.post('/alumni/convert', { enrolmentIds: [ids.Bala], graduationYear: YEAR });
  expect(conv.status, JSON.stringify(conv.body)).toBe(201);
});

afterAll(() => t?.close());

describe('alumni (AL-v1)', () => {
  it('makes a template listing the batch’s enrolments and what happens to each', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Alumni', 'Enrolments', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(AL);
    const listed = wb.sheets[1].rows.slice(1).map((r) => `${r[0]} ${r[2]}: ${r[3]}`);
    expect(listed).toEqual(
      expect.arrayContaining([
        `${no.Asha} completed: Completed: becomes an alumnus`,
        `${no.Bala} alumni: Alumnus: the file updates the details it gives`,
        `${no.Chitra} active: Active: refused until completed`,
      ]),
    );
    expect((await binary(instB, `/imports/templates/AL-v1?batchId=${ids.batch}`)).status).toBe(404);
    expect((await binary(faculty, `/imports/templates/AL-v1?batchId=${ids.batch}`)).status).toBe(403);
  });

  it('checks each row against the enrolment and, for a graduate not on record, the person', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      AL,
      row({ 'Enrolment No': no.Chitra, 'Graduation Year': YEAR }),
      row({ 'Enrolment No': no.Asha, 'Graduation Year': 1990, Email: 'nope', Mobile: '123', Occupation: 'Astronaut', 'LinkedIn URL': 'http://x' }),
      row({ 'Enrolment No': no.Asha.toLowerCase(), 'Graduation Year': YEAR }),
      row({ 'Enrolment No': 'OLD-001', 'Graduation Year': YEAR, 'Date of Birth': '31/02/1999', Gender: 'x', 'Admission Date': '2099-01-01' }),
      row({ 'Enrolment No': 'OLD-002', 'Graduation Year': YEAR, 'First Name': 'Kid', 'Date of Birth': `${YEAR - 10}-01-01`, Gender: 'F', 'Admission Date': '2026-07-01', 'Consent Notice Version': 'v1' }),
      row({ 'Enrolment No': '!', 'Graduation Year': '' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      `2 error Enrolment No: ${no.Chitra} is active; only a completed enrolment becomes an alumnus`,
      `3 error Graduation Year: A year from 2026 (admission) to ${YEAR}`,
      '3 error Email: Not an email address',
      '3 error Mobile: 10 to 15 digits, optional +',
      '3 error Occupation: Employed, Self-employed, Higher studies, Preparing, Not working or Other',
      '3 error LinkedIn URL: A link starting with https://',
      `4 error Enrolment No: ${no.Asha.toLowerCase()} appears again (row 3)`,
      '5 error First Name: OLD-001 is not on record: give the first name',
      '5 error Date of Birth: A date, such as 2001-07-31 or 31/07/2001',
      '5 error Gender: Female, Male, Transgender or Undisclosed',
      '5 error Admission Date: Cannot be in the future',
      '5 error Consent Notice Version: OLD-001 is not on record: give the version of the privacy notice they were given (DPDP Act)',
      '6 error Date of Birth: A graduate under 18 cannot be added this way',
      '7 error Enrolment No: Letters, digits, / _ or -, 2 to 40 characters',
      '7 error Graduation Year: Missing',
    ]);
  });

  it('converts, updates and creates alumni in one go, without giving any consent', async () => {
    const wb = await template(instA);
    const r = await upload(instA, refill(wb, [
      AL,
      row({ 'Enrolment No': no.Asha, 'Graduation Year': YEAR, City: 'Pune', Occupation: 'Employed', Organisation: 'Infosys' }),
      row({ 'Enrolment No': no.Bala, 'Graduation Year': YEAR, Occupation: 'Higher studies', 'LinkedIn URL': 'https://www.linkedin.com/in/bala' }),
      row({
        'Enrolment No': 'OLD-001', 'Graduation Year': YEAR, 'First Name': 'Meera', 'Last Name': 'Joshi', 'Date of Birth': '15/08/1998', Gender: 'Female',
        'Admission Date': '2026-07-01', 'Consent Notice Version': 'privacy-2019', Email: 'meera@example.test', Mobile: '98765 43210', Occupation: 'Self-employed',
      }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual(['4 warning Enrolment No: OLD-001 is not on record: a student record, a completed enrolment and an alumni record will be created']);
    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(3);

    const facts = await owner(async (c) => ({
      alumni: (
        await c.query(
          `select e.enrolment_no as no, e.status, a.graduation_year as y, a.city, a.occupation, a.organisation, a.linkedin_url as li, a.email, a.mobile,
                  a.contact_consent as cc, a.directory_consent as dc
             from alu.alumni a join stu.enrolments e on e.id = a.enrolment_id where e.batch_id = $1 order by e.enrolment_no`,
          [ids.batch],
        )
      ).rows,
      history: (
        await c.query(
          `select h.to_status from stu.enrolment_status_history h join stu.enrolments e on e.id = h.enrolment_id where e.enrolment_no = 'OLD-001' and e.batch_id = $1 order by h.changed_at, h.id`,
          [ids.batch],
        )
      ).rows.map((x) => x.to_status),
      student: (
        await c.query(
          `select s.first_name, s.last_name, s.date_of_birth::text as dob, s.gender, c.notice_version from stu.students s join stu.enrolments e on e.student_id = s.id
             join stu.consents c on c.student_id = s.id where e.enrolment_no = 'OLD-001' and e.batch_id = $1`,
          [ids.batch],
        )
      ).rows[0],
    }));
    const by = Object.fromEntries(facts.alumni.map((a) => [a.no, a]));
    expect(by[no.Asha]).toMatchObject({ status: 'alumni', y: YEAR, city: 'Pune', occupation: 'employed', organisation: 'Infosys', cc: false, dc: false });
    expect(by[no.Bala]).toMatchObject({ status: 'alumni', occupation: 'higher_studies', li: 'https://www.linkedin.com/in/bala' });
    expect(by['OLD-001']).toMatchObject({ status: 'alumni', occupation: 'self_employed', email: 'meera@example.test', mobile: '9876543210', cc: false, dc: false });
    expect(facts.history).toEqual(['admitted', 'active', 'completed', 'alumni']);
    expect(facts.student).toEqual({ first_name: 'Meera', last_name: 'Joshi', dob: '1998-08-15', gender: 'female', notice_version: 'privacy-2019' });

    const again = await upload(instA, refill(await template(instA), [AL, row({ 'Enrolment No': 'OLD-001', 'Graduation Year': YEAR, Designation: 'Founder' })]));
    expect(issues(again.body)).toEqual([]);
    expect((await instA.postIf(`/imports/${again.body.id}/confirm`, again.body.version)).status).toBe(200);
    const meera = await owner(async (c) => (await c.query(`select a.designation, a.occupation from alu.alumni a join stu.enrolments e on e.id = a.enrolment_id where e.enrolment_no = 'OLD-001'`)).rows[0]);
    expect(meera).toEqual({ designation: 'Founder', occupation: 'self_employed' });
  });
});
