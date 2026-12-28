import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const qid: string[] = [];
const users: Record<string, { id: string; email: string }> = {};
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.res.${w.suffix}@example.test`.toLowerCase();

/** College A: BCOM with COM101, a batch, two students with portal access, and a 10-mark online quiz in an approved scheme. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University R') returning id`, [`UR${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RR', name: 'Regulation R' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  ids.COM101 = (
    await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 })
  ).body.id;
  ids.COM102 = (
    await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM102', name: 'Economics', subjectType: 'theory', credits: 4 })
  ).body.id;
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids.COM101 });
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids.COM102 });
  ids.unit1 = (await hod.post(`/subjects/${ids.COM101}/units`, { seqNo: 1, title: 'Journal entries' })).body.id;
  ids.co1 = (await hod.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.COM101, code: 'CO1', statement: 'Record business transactions in journals' })).body.id;
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-R', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });

  // An online quiz (internal) and an offline end exam (external), each in an approved scheme.
  const online = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'RQ', name: 'Resumable quiz', head: 'internal', mode: 'online' });
  const offline = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'RESE', name: 'End exam R', head: 'external' });
  const scheme = await instA.post('/assessment-schemes', {
    programmeVersionId: ids.pv, subjectId: ids.COM101, academicYearId: ids.year,
    heads: { internal: { formula: 'sum', outOf: 10 }, external: { formula: 'sum', outOf: 90 } },
  });
  expect(scheme.status).toBe(201);
  await instA.post(`/assessment-schemes/${scheme.body.id}/components`, { examTypeId: online.body.id, seq: 1, name: 'Online quiz 1', maxMarks: 10 });
  const s = (await instA.post(`/assessment-schemes/${scheme.body.id}/components`, { examTypeId: offline.body.id, seq: 2, name: 'End exam', maxMarks: 90 })).body;
  const ok = await instA.postIf(`/assessment-schemes/${scheme.body.id}/approve`, s.version);
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  ids.quiz = ok.body.components.find((c: { name: string }) => c.name === 'Online quiz 1').id;
  ids.endExam = ok.body.components.find((c: { name: string }) => c.name === 'End exam').id;

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala']] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, admittedOn: day(-90) });
    ids[k] = e.body.id;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    users[k] = { id: g.body.userId, email: emailOf(k) };
    students[k] = await Client.signIn(t, users[k], PASSWORD);
  }
});
afterAll(() => t.close());

describe('resume codes from the invigilator', () => {
  let phone: Client;
  const mine = () => `/me/enrolments/${ids.s1}/attempts/${ids.a1}`;
  const start = (c: Client, resumeCode?: string) => c.post(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}/attempts`, resumeCode ? { resumeCode } : {});
  const code = async () => {
    const r = await faculty.post(`/online-exams/${ids.exam}/attempts/${ids.a1}/resume-code`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { code: string; expiresAt: string };
  };

  it('sets an exam that continues only where it started', async () => {
    await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: true, questionApprovalRequired: false });
    for (const body of ['Cash is an asset.', 'Drawings increase capital.']) {
      qid.push((await faculty.post('/questions', { subjectId: ids.COM101, type: 'tf', body, answer: body.startsWith('Cash'), marks: 5, difficulty: 'easy' })).body.id);
    }
    const e = await faculty.post('/online-exams', {
      componentId: ids.quiz, batchId: ids.batch, title: 'Invigilated quiz', opensAt: at(-1), closesAt: at(24), durationMinutes: 30,
      resumeCodeRequired: true, paper: qid.map((questionId) => ({ questionId })),
    });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    expect(e.body.resumeCodeRequired).toBe(true);
    ids.exam = e.body.id;
    expect((await faculty.postIf(`/online-exams/${ids.exam}/publish`, e.body.version)).status).toBe(200);
  });

  it('refuses the attempt on another sign-in until the student gives a code', async () => {
    const s = await start(students.s1);
    expect(s.status).toBe(200);
    ids.a1 = s.body.attemptId;
    expect((await students.s1.put(`${mine()}/answers`, { answers: [{ questionId: qid[0], response: true }] })).status).toBe(200);
    // The same student signs in on another phone.
    phone = await Client.signIn(t, users.s1, PASSWORD);
    for (const r of [
      await phone.get(mine()),
      await phone.put(`${mine()}/answers`, { answers: [{ questionId: qid[1], response: false }] }),
      await phone.post(`${mine()}/events`, { kind: 'blur' }),
      await phone.post(`${mine()}/submit`),
      await start(phone),
    ]) {
      expect(r.status).toBe(409);
      expect(r.body.type).toMatch(/resume-code-required$/);
    }
    expect((await start(phone, '12345')).status).toBe(422);
    // The answer from the other phone was not saved; the first phone carries on.
    expect((await students.s1.get(mine())).body.questions.find((q: { id: string }) => q.id === qid[1]).response).toBeNull();
  });

  it('lets the exam’s teacher give a code, which works once', async () => {
    expect((await instB.post(`/online-exams/${ids.exam}/attempts/${ids.a1}/resume-code`)).status).toBe(404);
    expect((await students.s1.post(`/online-exams/${ids.exam}/attempts/${ids.a1}/resume-code`)).status).toBe(403);
    const c = await code();
    expect(c.code).toMatch(/^\d{6}$/);
    expect(Date.parse(c.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    const wrong = c.code === '000000' ? '111111' : '000000';
    const bad = await start(phone, wrong);
    expect(bad.status).toBe(409);
    expect(bad.body.type).toMatch(/resume-code-wrong$/);
    const ok = await start(phone, c.code);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.attemptId).toBe(ids.a1);
    expect((await phone.get(mine())).status).toBe(200);
    expect((await phone.put(`${mine()}/answers`, { answers: [{ questionId: qid[1], response: false }] })).status).toBe(200);
    // The attempt has moved: now the first phone needs a code, and the used one does not work again.
    expect((await students.s1.get(mine())).status).toBe(409);
    expect((await start(students.s1, c.code)).body.type).toMatch(/resume-code-wrong$/);
  });

  it('spends a code after five wrong tries, and a new code replaces the old', async () => {
    const first = await code();
    const second = await code();
    expect((await start(students.s1, first.code === second.code ? '999999' : first.code)).status).toBe(409);
    const wrong = second.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) expect((await start(students.s1, wrong)).status).toBe(409);
    expect((await start(students.s1, second.code)).body.type).toMatch(/resume-code-wrong$/);
    const third = await code();
    expect((await start(students.s1, third.code)).status).toBe(200);
    expect((await students.s1.get(mine())).status).toBe(200);
  });

  it('logs codes given, used and refused, and stops asking when turned off', async () => {
    const view = (await faculty.get(`/online-exams/${ids.exam}/attempts/${ids.a1}`)).body;
    const kinds = view.events.map((e: { kind: string }) => e.kind);
    expect(kinds.filter((k: string) => k === 'resume_code_issued')).toHaveLength(4);
    expect(kinds.filter((k: string) => k === 'resume_code_used')).toHaveLength(2);
    expect(kinds.filter((k: string) => k === 'resume_code_refused').length).toBeGreaterThanOrEqual(7);
    // Codes are kept only as hashes.
    const stored = await owner(async (c) => (await c.query('select code_hash from onl.resume_codes where attempt_id = $1', [ids.a1])).rows);
    expect(stored).toHaveLength(4);
    for (const r of stored) expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
    // The setting can change while the exam is open.
    const e = await faculty.get(`/online-exams/${ids.exam}`);
    expect((await faculty.patch(`/online-exams/${ids.exam}`, { resumeCodeRequired: false }, e.body.version)).status).toBe(200);
    expect((await phone.get(mine())).status).toBe(200);
    expect((await faculty.post(`/online-exams/${ids.exam}/attempts/${ids.a1}/resume-code`)).status).toBe(409);
    expect((await phone.post(`${mine()}/submit`)).status).toBe(200);
  });
});
