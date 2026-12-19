import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseScale } from '../src/imp/templates';
import { type Cell, readXlsx, type Workbook, writeWorkbook } from '../src/imp/xlsx';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;

const FB = ['Form Code', 'Form Name', 'Form Kind', 'Question Code', 'Question Text', 'Question Type', 'Mandatory', 'Rating Scale', 'Options', 'Help Text'];
const row = (v: Record<string, Cell>) => FB.map((h) => v[h] ?? null);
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
    .post(`/api/v1/imports/check?template=FB-v1&institutionId=${w.institutions.a}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', 'feedback.xlsx')
    .send(body);
const refill = (wb: Workbook, rows: Cell[][]) => writeWorkbook(wb.sheets.map((s) => ({ name: s.name, hidden: s.name === '_meta', rows: s.name === 'Questions' ? rows : s.rows })));
async function template(c: Client) {
  const r = await binary(c, `/imports/templates/FB-v1?institutionId=${w.institutions.a}`);
  expect(r.status, String(r.body)).toBe(200);
  return readXlsx(r.body as Buffer);
}
const issues = (body: { issues: Issue[] }) => body.issues.map((i) => `${i.row} ${i.level} ${i.column}: ${i.message}`);
async function confirm(r: { body: { id: string; version: number } }) {
  const done = await instA.postIf(`/imports/${r.body.id}/confirm`, r.body.version);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return done.body;
}
const formByCode = async (code: string) => {
  const list = (await instA.get(`/feedback/forms?institutionId=${w.institutions.a}`)).body.data as { id: string; code: string }[];
  return (await instA.get(`/feedback/forms/${list.find((f) => f.code === code)!.id}`)).body;
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
});

afterAll(() => t?.close());

describe('feedback questions (FB-v1)', () => {
  it('reads rating scales', () => {
    expect(parseScale(null)).toHaveLength(5);
    expect(parseScale('Likert-5')).toHaveLength(5);
    expect(parseScale('3=Agree | 2=Neutral | 1=Disagree')).toEqual([
      { value: 3, label: 'Agree' },
      { value: 2, label: 'Neutral' },
      { value: 1, label: 'Disagree' },
    ]);
    expect(parseScale('1=Yes')).toBe('A scale has 2 to 11 points');
    expect(parseScale('1=A | 1=B')).toBe('Each point needs its own value');
    expect(parseScale('Agree')).toMatch(/5=Excellent/);
  });

  it('makes a template for people who manage feedback forms in the institution', async () => {
    const wb = await template(instA);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Questions', 'How to fill', '_meta']);
    expect(wb.sheets[0].rows[0]).toEqual(FB);
    expect((await binary(faculty, `/imports/templates/FB-v1?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await binary(instB, `/imports/templates/FB-v1?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('checks every column', async () => {
    const wb = await template(instA);
    const ok = { 'Form Code': 'SUBJ', 'Form Name': 'End of term', 'Form Kind': 'Subject', 'Question Type': 'RATING', Mandatory: 'Yes' };
    const r = await upload(instA, refill(wb, [
      FB,
      row({ ...ok, 'Question Code': 'Q1', 'Question Text': 'Pace of teaching' }),
      row({ ...ok, 'Question Code': 'q1', 'Question Text': 'Again', 'Form Name': 'Other name' }),
      row({ ...ok, 'Question Code': 'Q2', 'Question Text': 'Which?', 'Question Type': 'MCQ', Options: 'Only one' }),
      row({ ...ok, 'Question Code': 'Q3', 'Question Text': 'Say', 'Question Type': 'TEXT', 'Rating Scale': '1=a | 2=b', Options: 'x | y', Mandatory: 'Maybe' }),
      row({ ...ok, 'Question Code': 'Q4', 'Question Text': 'Scale', 'Rating Scale': '5 stars' }),
      row({ 'Form Code': 'NEWF', 'Form Name': 'New one', 'Question Code': 'A1', 'Question Text': 'Hi', 'Question Type': 'Essay', Mandatory: 'No' }),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(issues(r.body)).toEqual([
      '3 error Form Name: Row 2 names SUBJ "End of term"',
      '3 error Question Code: q1 appears again in SUBJ (row 2)',
      '4 error Options: 2 to 20 options separated by |',
      '5 error Mandatory: Yes or No',
      '5 error Rating Scale: Only for RATING questions',
      '5 error Options: Only for MCQ and MULTI questions',
      '6 error Rating Scale: "5 stars": write points as 5=Excellent | 4=Good, values from -10 to 10',
      '7 error Form Kind: Required: NEWF is a new form',
      '7 error Question Type: RATING, MCQ, MULTI, YESNO, TEXT or SHORT',
    ]);
  });

  it('imports new forms as drafts, then changes a published form by starting a new version', async () => {
    const wb = await template(instA);
    const base = { 'Form Code': 'EOT', 'Form Name': 'End of term survey', 'Form Kind': 'Subject', Mandatory: 'Yes' };
    const rows: Cell[][] = [
      FB,
      row({ ...base, 'Question Code': 'R1', 'Question Text': 'The subject was well taught', 'Question Type': 'RATING', 'Rating Scale': '3=Agree | 2=Neutral | 1=Disagree' }),
      row({ ...base, 'Question Code': 'M1', 'Question Text': 'What helped most?', 'Question Type': 'MULTI', Options: 'Notes | Examples | Practicals' }),
      row({ ...base, 'Question Code': 'Y1', 'Question Text': 'Would you recommend it?', 'Question Type': 'YESNO' }),
      row({ ...base, 'Question Code': 'T1', 'Question Text': 'Anything else?', 'Question Type': 'TEXT', Mandatory: 'No', 'Help Text': 'Stays anonymous' }),
      row({ 'Form Code': 'INST', 'Form Name': 'Campus survey', 'Form Kind': 'Institutional', 'Question Code': 'C1', 'Question Text': 'Library facilities', 'Question Type': 'RATING', Mandatory: 'Yes' }),
    ];
    const r = await upload(instA, refill(wb, rows));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    expect(r.body.rowsValid).toBe(5);
    expect((await confirm(r)).createdCount).toBe(2);

    const eot = await formByCode('EOT');
    expect(eot).toMatchObject({ name: 'End of term survey', kind: 'subject', confidential: true });
    expect(eot.versions).toHaveLength(1);
    expect(eot.versions[0]).toMatchObject({ versionNo: 1, status: 'draft' });
    expect(eot.versions[0].questions).toEqual([
      { code: 'R1', text: 'The subject was well taught', type: 'rating', mandatory: true, scale: [{ value: 3, label: 'Agree' }, { value: 2, label: 'Neutral' }, { value: 1, label: 'Disagree' }] },
      { code: 'M1', text: 'What helped most?', type: 'multi', mandatory: true, options: ['Notes', 'Examples', 'Practicals'] },
      { code: 'Y1', text: 'Would you recommend it?', type: 'yesno', mandatory: true },
      { code: 'T1', text: 'Anything else?', type: 'long', mandatory: false, help: 'Stays anonymous' },
    ]);
    const inst = await formByCode('INST');
    expect(inst.versions[0].questions[0].scale).toHaveLength(5);

    // Publish EOT, then import it again with one question changed: version 2 starts as a draft.
    const pub = await instA.postIf(`/feedback/versions/${eot.versions[0].id}/publish`, eot.versions[0].version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const again = await upload(instA, refill(wb, [FB, row({ ...base, 'Question Code': 'R1', 'Question Text': 'The subject was taught well', 'Question Type': 'RATING' })]));
    expect(issues(again.body)).toEqual(['2 warning Form Code: EOT is published: version 2 starts as a draft with the questions in this file']);
    await confirm(again);
    const after = await formByCode('EOT');
    expect(after.versions.map((v: { versionNo: number; status: string }) => `${v.versionNo} ${v.status}`).sort()).toEqual(['1 published', '2 draft']);
    const v1 = after.versions.find((v: { versionNo: number }) => v.versionNo === 1);
    expect(v1.questions).toHaveLength(4);

    // A third import replaces the draft's questions and does not start version 3.
    const third = await upload(instA, refill(wb, [FB, row({ ...base, 'Form Kind': 'Lecture', 'Question Code': 'R1', 'Question Text': 'x', 'Question Type': 'RATING' })]));
    expect(issues(third.body)).toEqual(['2 error Form Kind: EOT is a subject form; its kind cannot change']);
    const fourth = await upload(instA, refill(wb, [FB, row({ ...base, 'Form Name': 'Renamed', 'Question Code': 'Z1', 'Question Text': 'Only question', 'Question Type': 'YESNO' })]));
    expect(issues(fourth.body)).toEqual([
      '2 warning Form Code: EOT has a draft: its questions are replaced by the questions in this file',
      '2 warning Form Name: EOT is named "End of term survey"; the name is not changed',
    ]);
    await confirm(fourth);
    const last = await formByCode('EOT');
    expect(last.versions).toHaveLength(2);
    expect(last.versions.find((v: { versionNo: number }) => v.versionNo === 2).questions.map((q: { code: string }) => q.code)).toEqual(['Z1']);
  });
});
