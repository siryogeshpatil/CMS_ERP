import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hr: Client;
let faculty: Client;

const EM = [
  'Employee Code', 'Full Name', 'Email', 'Mobile', 'Category', 'Employment Type', 'Designation', 'Department', 'Joining Date', 'Approval Ref',
  'Weekly Hours', 'Prior Experience Months', 'Role',
  'Qualification Level', 'Qualification', 'Qualification Subject', 'Awarded By', 'Qualification Year', 'Qualification Grade',
];
const row = (v: Record<string, Cell>) => EM.map((h) => v[h] ?? null);
const ok = { Category: 'Teaching', 'Employment Type': 'Permanent', Designation: 'Assistant Professor', 'Joining Date': '2026-06-15' };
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
const upload = (c: Client, query: string, body: Buffer) =>
  c.agent
    .post(`/api/v1/imports/check?${query}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'staff.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Staff' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/EM-v1?institutionId=${w.institutions.a}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const q = () => `template=EM-v1&institutionId=${w.institutions.a}`;
const mail = (s: string) => `${s}.${w.suffix.toLowerCase()}@example.test`;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  const hrUser = await owner(async (c) => {
    const email = mail('hr-imp');
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Harini HR', password_hash from iam.users where id = $2 returning id`, [email, w.users.facultyA.id])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('hr_admin'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  hr = await Client.signIn(t, hrUser);
});

afterAll(() => t?.close());

describe('faculty and staff (EM-v1)', () => {
  it('makes a template for one institution, for people who manage staff there', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Staff', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(EM);
    const guide = wb.sheets[1].rows.map((r) => r.join(' '));
    expect(guide.find((g) => g.startsWith('Department'))).toContain('COM (Commerce)');
    expect(guide.find((g) => g.startsWith('Role'))).toContain('faculty');
    expect(guide.join(' ')).not.toContain('student (');
    // Faculty cannot manage staff; another college cannot see this one.
    expect((await binary(faculty, `/imports/templates/EM-v1?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await binary(instB, `/imports/templates/EM-v1?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('checks every column, existing accounts and who may give which role', async () => {
    const wb = await template(instA);
    const rows: Cell[][] = [
      EM,
      row({ ...ok, 'Employee Code': 'E-1', 'Full Name': 'Fine Person', Email: mail('fine'), Role: 'faculty', Department: 'com' }),
      row({ ...ok, 'Employee Code': 'bad code!', 'Full Name': 'X', Email: 'nope', Category: 'Both', 'Employment Type': 'Forever', 'Joining Date': '31-02-2026', Department: 'ZZ' }),
      row({ ...ok, 'Employee Code': 'e-1', 'Full Name': 'No Role', Email: mail('norole') }),
      row({ ...ok, 'Employee Code': 'E-3', 'Full Name': 'Student Person', Email: mail('fine'), Role: 'faculty', 'Weekly Hours': 61, 'Prior Experience Months': 2.5 }),
      row({ ...ok, 'Employee Code': 'E-4', 'Full Name': 'Faculty A', Email: w.users.facultyA.email, Role: 'faculty', Department: 'COM', 'Qualification Level': 'PhD' }),
      row({ ...ok, 'Employee Code': 'E-5', 'Full Name': 'Big Boss', Email: mail('boss'), Role: 'super_admin' }),
    ];
    const r = await upload(instA, q(), refill(wb, rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.issues as Issue[]).map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`)).toEqual([
      '3 error Employee Code: Letters, digits, / _ or -, up to 32 characters',
      '3 error Full Name: 2 to 200 characters',
      '3 error Email: Not an email address',
      '3 error Category: Teaching or Non-teaching',
      '3 error Employment Type: Permanent, Probation, Contract, Visiting or Adhoc',
      '3 error Department: "ZZ" is not a department of this institution',
      '3 error Joining Date: A date such as 2026-07-01 or 01-07-2026',
      '4 error Employee Code: e-1 appears again (row 2)',
      '4 error Role: Required: this email has no account yet, and a new account needs a role',
      `5 error Email: ${mail('fine')} appears again (row 2)`,
      '5 error Weekly Hours: From 0 to 60, in half hours',
      '5 error Prior Experience Months: Whole months, 0 to 600',
      '6 error Qualification: Required with a qualification, 2 to 120 characters',
      '6 error Awarded By: Required with a qualification: the university or body, 2 to 200 characters',
      '6 error Qualification Year: A year such as 2015, not in the future',
      '6 warning Role: Already has Faculty in this department',
      '7 error Role: "super_admin" is not a role you can give here',
    ]);

    // HR can add profiles but not create accounts or give roles.
    const hrWb = await template(hr);
    const h = await upload(hr, q(), refill(hrWb, [EM, row({ ...ok, 'Employee Code': 'H-1', 'Full Name': 'New Hire', Email: mail('newhire'), Role: 'faculty' })]));
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    expect((h.body.issues as Issue[]).map((i) => i.message)).toEqual(['You cannot create user accounts here']);
  });

  it('imports staff: new accounts get an invite and a role, existing accounts are linked', async () => {
    const wb = await template(instA);
    const sent = t.mailer.outbox.length;
    const rows: Cell[][] = [
      EM,
      row({
        ...ok, 'Employee Code': 'COM/101', 'Full Name': 'Priya Kulkarni', Email: mail('priya').toUpperCase(), Mobile: 9876500011, Department: 'COM', Role: 'faculty',
        'Joining Date': 46188, 'Weekly Hours': 16.5, 'Prior Experience Months': 36, 'Approval Ref': 'UNI/APP/2026/17',
        'Qualification Level': 'Doctorate', Qualification: 'PhD', 'Qualification Subject': 'Commerce', 'Awarded By': 'Savitribai Phule Pune University', 'Qualification Year': 2019,
      }),
      row({ ...ok, 'Employee Code': 'ADM-7', 'Full Name': 'Faculty A', Email: w.users.facultyA.email, Category: 'Non-teaching', 'Employment Type': 'Contract', Designation: 'Office Assistant' }),
    ];
    const r = await upload(instA, q(), refill(wb, rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.issues as Issue[]).map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`)).toEqual([
      '3 warning Email: This email\'s account is named "faculty-a"; the profile is linked to that account and the name is not changed',
    ]);
    expect(t.mailer.outbox.length).toBe(sent);

    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(2);
    expect(t.mailer.outbox.slice(sent)).toMatchObject([{ to: mail('priya'), template: 'account_invite' }]);

    const staff = (await instA.get(`/staff?institutionId=${w.institutions.a}`)).body.data as { employeeCode: string; name: string; email: string; departmentName: string | null; category: string; employment: string; joinedOn: string; expectedWeeklyHours: number | null; priorExperienceMonths: number }[];
    const priya = staff.find((s) => s.employeeCode === 'COM/101')!;
    expect(priya).toMatchObject({ name: 'Priya Kulkarni', email: mail('priya'), departmentName: 'Commerce', category: 'teaching', employment: 'permanent', joinedOn: '2026-06-15', expectedWeeklyHours: 16.5, priorExperienceMonths: 36 });
    expect(staff.find((s) => s.employeeCode === 'ADM-7')).toMatchObject({ email: w.users.facultyA.email, category: 'non_teaching', employment: 'contract', departmentName: null });

    const facts = await owner(async (c) => ({
      roles: (
        await c.query(
          `select r.code::text as role, a.scope_type::text as scope, a.scope_id = $2 as dept from iam.user_role_assignments a join iam.roles r on r.id = a.role_id join iam.users u on u.id = a.user_id where u.email = $1`,
          [mail('priya'), w.departments.a],
        )
      ).rows,
      quals: (await c.query(`select q.level::text, q.degree, q.awarded_by, q.year, q.verified_at from hrm.qualifications q join hrm.staff s on s.id = q.staff_id where s.employee_code = 'COM/101' and s.institution_id = $1`, [w.institutions.a])).rows,
      audit: (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'hrm.staff' and institution_id = $1 and action = 'insert'`, [w.institutions.a])).rows[0].n,
    }));
    expect(facts.roles).toEqual([{ role: 'faculty', scope: 'department', dept: true }]);
    expect(facts.audit).toBeGreaterThanOrEqual(2);
    expect(facts.quals).toEqual([{ level: 'doctorate', degree: 'PhD', awarded_by: 'Savitribai Phule Pune University', year: 2019, verified_at: null }]);

    // The same file again: every code and person is already there.
    const again = await upload(instA, q(), refill(wb, rows));
    expect((again.body.issues as Issue[]).map((i) => `${i.row} ${i.column}: ${i.message}`)).toEqual([
      '2 Employee Code: COM/101 is already used in this institution',
      '2 Email: This person already has a staff profile here (COM/101)',
      '2 Role: Already has Faculty in this department',
      '3 Employee Code: ADM-7 is already used in this institution',
      '3 Email: This person already has a staff profile here (ADM-7)',
    ]);
  });

  it('refuses a file made for another institution', async () => {
    const wb = await template(instA);
    const r = await upload(instB, `template=EM-v1&institutionId=${w.institutions.b}`, refill(wb, [EM, row({ ...ok, 'Employee Code': 'B-1', 'Full Name': 'Someone', Email: mail('b1'), Role: 'faculty' })]));
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('another mark sheet, subject, batch, institution or programme version');
  });
});
