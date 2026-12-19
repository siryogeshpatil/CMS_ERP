import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseOutcome, parseUnit } from '../src/imp/templates';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let ids: Record<string, string>;
let draft: string;

const SB = [
  'Period No', 'Subject Code', 'Subject Name', 'Subject Type', 'Credits', 'Lecture Hours', 'Tutorial Hours', 'Practical Hours', 'Department',
  'Elective', 'Elective Group', 'Credits Override', 'Units', 'Course Outcomes',
];
const row = (v: Record<string, Cell>) => SB.map((h) => v[h] ?? null);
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
    .set('X-File-Name', 'curriculum.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Curriculum' ? rows : s.rows })));
async function template(c: Client, pv = draft) {
  const r = await binary(c, `/imports/templates/SB-v1?programmeVersionId=${pv}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const q = (pv = draft) => `template=SB-v1&programmeVersionId=${pv}`;
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  const pv = (await instA.get(`/programme-versions/${ids.pv}`)).body;
  const v = await instA.post('/programme-versions', {
    programmeId: pv.programmeId,
    versionLabel: '2027',
    regulationVersionId: pv.regulationVersionId,
    structureType: 'semester',
    periodCount: 4,
    durationValue: 2,
    durationUnit: 'years',
    appliesFromBatch: 2027,
  });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  draft = v.body.id;
});

afterAll(() => t?.close());

describe('subjects and curriculum (SB-v1)', () => {
  it('reads units and outcomes written in a cell', () => {
    expect(parseUnit('Basics of accounting (12)')).toEqual({ title: 'Basics of accounting', plannedHours: 12 });
    expect(parseUnit('Final accounts (7.5 h)')).toEqual({ title: 'Final accounts', plannedHours: 7.5 });
    expect(parseUnit('Ledgers')).toEqual({ title: 'Ledgers', plannedHours: null });
    expect(parseOutcome('CO1: Records business transactions [Apply]')).toEqual({ code: 'CO1', statement: 'Records business transactions', bloomLevel: 'apply' });
    expect(parseOutcome('CO2 - Prepares final accounts')).toEqual({ code: 'CO2', statement: 'Prepares final accounts', bloomLevel: null });
    expect(parseOutcome('Prepares accounts')).toMatch(/CO1: statement/);
    expect(parseOutcome('CO3: Explains [Guess]')).toMatch(/not a Bloom level/);
  });

  it('makes a template for a draft programme version, for people who manage programmes there', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Curriculum', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(SB);
    const guide = wb.sheets[1].rows.map((r) => r.join(' '));
    expect(guide[0]).toContain('BCW · BCom, version 2027 (4 semesters)');
    expect(guide.find((g) => g.startsWith('Period No'))).toContain('"Semester N"');
    expect((await binary(faculty, `/imports/templates/SB-v1?programmeVersionId=${draft}`)).status).toBe(403);
    expect((await binary(instB, `/imports/templates/SB-v1?programmeVersionId=${draft}`)).status).toBe(404);
    // The seeded version is published: its curriculum is fixed.
    const pub = await template(instA, ids.pv);
    const r = await upload(instA, q(ids.pv), refill(pub, [SB, row({ 'Period No': 1, 'Subject Code': 'COM101' })]));
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/published; only a draft/);
  });

  it('checks every column, existing subjects and outcomes', async () => {
    const wb = await template(instA);
    const rows: Cell[][] = [
      SB,
      row({ 'Period No': 1, 'Subject Code': 'COM101', 'Subject Name': 'Accounting', Units: 'Basics (10)' }),
      row({ 'Period No': 5, 'Subject Code': 'X', 'Subject Type': 'Lecture', Credits: 61, 'Lecture Hours': 41, Department: 'ZZ', Elective: 'Maybe' }),
      row({ 'Period No': 1, 'Subject Code': 'NEW201', 'Elective Group': 'G1' }),
      row({ 'Period No': 2, 'Subject Code': 'NEW202', 'Subject Name': 'Economics', 'Subject Type': 'Theory', 'Course Outcomes': 'CO1: Explains demand | CO1: Explains supply | Bad one' }),
      row({ 'Period No': 1, 'Subject Code': 'com101' }),
    ];
    const r = await upload(instA, q(), refill(wb, rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '2 warning Subject Code: COM101 already exists as "Accounts"; it is used as it is, without changing its name, type or credits',
      '3 error Period No: A whole number from 1 to 4',
      '3 error Subject Code: Letters, digits, _ . or -, 2 to 40 characters',
      '3 error Subject Type: Theory, Practical, Theory and practical, Project, Internship, Seminar, Fieldwork or Other',
      '3 error Credits: From 0 to 60',
      '3 error Lecture Hours: From 0 to 40 hours a week',
      '3 error Department: "ZZ" is not a department of this institution',
      '3 error Elective: Yes or No',
      '4 error Subject Name: Required for a new subject, 2 to 300 characters',
      '4 error Subject Type: Required for a new subject: Theory, Practical, Theory and practical, Project, Internship, Seminar, Fieldwork or Other',
      '4 error Elective Group: Only for electives',
      '5 error Course Outcomes: CO1 is already an outcome of NEW202 in this version (row 5)',
      '5 error Course Outcomes: "Bad one": write it as CO1: statement',
      '6 error Subject Code: com101 is already in period 1 (row 2)',
    ]);
  });

  it('imports periods, new subjects, units and outcomes in one go', async () => {
    const wb = await template(instA);
    const rows: Cell[][] = [
      SB,
      row({ 'Period No': 1, 'Subject Code': 'COM101' }),
      row({
        'Period No': 1, 'Subject Code': 'ECO101', 'Subject Name': 'Business Economics', 'Subject Type': 'Theory', Credits: 4, 'Lecture Hours': 3, 'Tutorial Hours': 1, Department: 'com',
        Units: '1. Demand and supply (12)\n2. Market structures (10 h)', 'Course Outcomes': 'CO1: Explains demand and supply [Understand] | CO2: Compares market structures [Analyze]',
      }),
      row({ 'Period No': 2, 'Subject Code': 'ELE201', 'Subject Name': 'Digital marketing', 'Subject Type': 'Theory and practical', Credits: 3, Elective: 'Yes', 'Elective Group': 'Skill', 'Credits Override': 2 }),
      row({ 'Period No': 2, 'Subject Code': 'ELE202', 'Subject Name': 'Tally lab', 'Subject Type': 'Practical', 'Practical Hours': 4, Elective: 'Y', 'Elective Group': 'Skill' }),
      row({ 'Period No': 3, 'Subject Code': 'ECO101', Units: 'Again (5)' }),
    ];
    const r = await upload(instA, q(), refill(wb, rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual(['6 warning Units: Units for ECO101 are taken from row 3; these are not added']);
    const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.createdCount).toBe(5);

    const st = (await instA.get(`/programme-versions/${draft}/structure`)).body;
    expect(st.periods.map((p: { seqNo: number; label: string; subjects: { code: string; isElective: boolean; electiveGroup: string | null; effectiveCredits: number }[] }) => [
      p.seqNo, p.label, p.subjects.map((s) => `${s.code}${s.isElective ? ` (${s.electiveGroup})` : ''} ${s.effectiveCredits}`),
    ])).toEqual([
      [1, 'Semester 1', ['COM101 4', 'ECO101 4']],
      [2, 'Semester 2', ['ELE201 (Skill) 2', 'ELE202 (Skill) 0']],
      [3, 'Semester 3', ['ECO101 4']],
    ]);
    const eco = (await instA.get(`/subjects?institutionId=${w.institutions.a}&q=ECO101`)).body.data[0];
    expect(eco).toMatchObject({ name: 'Business Economics', subjectType: 'theory', credits: 4, ltpHours: { lecture: 3, tutorial: 1 }, departmentId: w.departments.a });
    const syllabus = (await instA.get(`/subjects/${eco.id}/syllabus`)).body;
    expect(syllabus.units.map((u: { seqNo: number; title: string; plannedHours: number }) => [u.seqNo, u.title, u.plannedHours])).toEqual([
      [1, 'Demand and supply', 12],
      [2, 'Market structures', 10],
    ]);
    const cos = await owner(async (c) => (await c.query(`select code, statement, bloom_level::text as bloom from acad.course_outcomes where subject_id = $1 and programme_version_id = $2 order by code`, [eco.id, draft])).rows);
    expect(cos).toEqual([
      { code: 'CO1', statement: 'Explains demand and supply', bloom: 'understand' },
      { code: 'CO2', statement: 'Compares market structures', bloom: 'analyse' },
    ]);

    // The same file again: everything is already there.
    const again = await upload(instA, q(), refill(wb, rows));
    expect(issues(again.body)).toContain('3 error Course Outcomes: CO1 is already an outcome of ECO101 in this version');
    expect(issues(again.body)).toContain('2 error Subject Code: COM101 is already in period 1');
  });
});
