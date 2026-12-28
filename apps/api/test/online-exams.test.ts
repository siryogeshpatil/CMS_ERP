import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SIMILAR_AT, similarity } from '../src/qbk/similarity';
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
const qid: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.onl.${w.suffix}@example.test`.toLowerCase();

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const putImage = (c: Client, id: string, body: Buffer, version: number, alt?: string) => {
  const r = c.agent
    .post(`/api/v1/questions/${id}/image`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent('ledger.png'))
    .set('If-Match', `"${version}"`);
  return alt === undefined ? r.send(body) : r.set('X-Image-Alt', encodeURIComponent(alt)).send(body);
};
const picture = (c: Client, path: string) => c.agent.get(`/api/v1${path}`).buffer(true).parse((res, cb) => {
  const chunks: Buffer[] = [];
  res.on('data', (d: Buffer) => chunks.push(d));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
});

const opts = (...texts: string[]) => texts.map((text, i) => ({ key: 'ABCDEF'[i], text }));
const Q = () => ({ subjectId: ids.COM101, ...C() });
const C = () => ({ unitId: ids.unit1, difficulty: 'medium', coIds: [ids.co1] });

/** College A: BCOM with COM101, a batch, two students with portal access, and an online exam type in an approved scheme. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University O') returning id`, [`UO${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RO', name: 'Regulation O' });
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
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-O', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });

  // An online quiz (internal) and an offline end exam (external), each in an approved scheme.
  const online = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'OQ', name: 'Online quiz', head: 'internal', mode: 'online' });
  const offline = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'ESE', name: 'End exam', head: 'external' });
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
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
});
afterAll(() => t.close());

describe('question bank', () => {
  it('checks each type\'s options and answer', async () => {
    const bad = [
      { type: 'mcq', body: 'x', marks: 1, options: opts('a', 'b'), answer: 'C' },
      { type: 'mcq', body: 'x', marks: 1, options: opts('only one'), answer: 'A' },
      { type: 'msq', body: 'x', marks: 1, options: opts('a', 'b'), answer: 'A' },
      { type: 'tf', body: 'x', marks: 1, answer: 'yes' },
      { type: 'numerical', body: 'x', marks: 1, answer: { value: 3 } },
      { type: 'descriptive', body: 'x', marks: 5, answer: 'model answer' },
      { type: 'descriptive', body: 'x', marks: 5, negativeMarks: 1 },
      { type: 'mcq', body: 'x', marks: 1, negativeMarks: 2, options: opts('a', 'b'), answer: 'A' },
      { type: 'mcq', body: 'x', marks: 1.255, options: opts('a', 'b'), answer: 'A' },
    ];
    for (const b of bad) expect((await faculty.post('/questions', { ...Q(), ...b })).status, JSON.stringify(b)).toBe(422);
  });

  it('lets the subject\'s teacher write questions, which wait for approval', async () => {
    const add = async (k: string, b: Record<string, unknown>) => {
      const r = await faculty.post('/questions', { ...Q(), ...b });
      expect(r.status, `${k} ${JSON.stringify(r.body)}`).toBe(201);
      qid[k] = r.body.id;
      return r;
    };
    const q1 = await add('mcq', { type: 'mcq', body: 'Which account is debited when goods are bought for cash?', options: opts('Cash', 'Purchases', 'Sales'), answer: 'B', marks: 2, negativeMarks: 0.5 });
    expect(q1.body).toMatchObject({ status: 'draft', versionNo: 1, subjectCode: 'COM101', unitNo: 1, coCodes: ['CO1'], marks: 2, negativeMarks: 0.5 });
    await add('msq', { type: 'msq', body: 'Which of these are real accounts?', options: opts('Machinery', 'Salary', 'Cash', 'Commission'), answer: ['A', 'C'], marks: 2 });
    await add('num', { type: 'numerical', body: 'Depreciation at 10% on 125: how much?', answer: { value: 12.5, tolerance: 0.1 }, marks: 2 });
    await add('desc', { type: 'descriptive', body: 'Explain the dual aspect concept with an example.', marks: 2 });
    await add('tf1', { type: 'tf', body: 'Every debit has an equal credit.', answer: true, marks: 1, difficulty: 'easy' });
    await add('tf2', { type: 'tf', body: 'Drawings increase capital.', answer: false, marks: 1, difficulty: 'easy' });
    await add('fib', { type: 'fib', body: 'The left side of an account is called the ____ side.', answer: ['debit', 'Dr'], marks: 1, difficulty: 'easy' });

    // Same subject, type and wording (case and punctuation aside) is a duplicate.
    const dup = await faculty.post('/questions', { ...Q(), type: 'tf', body: 'every debit has an equal credit', answer: true, marks: 1, difficulty: 'easy' });
    expect(dup.status).toBe(409);
    expect(dup.body.detail).toMatch(/already in the bank/);
    // The teacher does not teach COM102; other colleges and students cannot see the bank.
    expect((await faculty.post('/questions', { ...Q(), subjectId: ids.COM102, unitId: null, coIds: [], type: 'tf', body: 'x', answer: true, marks: 1 })).status).toBe(403);
    expect((await instB.get(`/questions/${qid.mcq}`)).status).toBe(404);
    expect((await instB.get(`/questions?subjectId=${ids.COM101}`)).body.data).toEqual([]);
    expect((await students.s1.get(`/questions?subjectId=${ids.COM101}`)).status).toBe(403);
  });

  it('is approved by the head of department, not the author', async () => {
    const cur = await faculty.get(`/questions/${qid.mcq}`);
    expect(cur.body.canApprove).toBe(false);
    expect((await faculty.postIf(`/questions/${qid.mcq}/approve`, cur.body.version)).status).toBe(403);
    for (const k of Object.keys(qid)) {
      const q = await hod.get(`/questions/${qid[k]}`);
      const r = await hod.postIf(`/questions/${qid[k]}/approve`, q.body.version);
      expect(r.status, k).toBe(200);
      expect(r.body).toMatchObject({ status: 'approved', approvedBy: 'hod-a' });
    }
    // Editing an approved question sends it back for approval.
    const q = await faculty.get(`/questions/${qid.tf2}`);
    const e = await faculty.patch(`/questions/${qid.tf2}`, { ...C(), type: 'tf', body: 'Drawings increase the capital.', answer: false, marks: 1, difficulty: 'easy' }, q.body.version);
    expect(e.body.status).toBe('draft');
    await hod.postIf(`/questions/${qid.tf2}/approve`, e.body.version);
  });

  it('approves on creation when the college does not ask for approval', async () => {
    expect((await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: true, questionApprovalRequired: false })).body.questionApprovalRequired).toBe(false);
    const r = await faculty.post('/questions', { ...Q(), type: 'short', body: 'Define a ledger.', marks: 2 });
    expect(r.body.status).toBe('approved');
    await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: true, questionApprovalRequired: true });
    const cur = await hod.get(`/questions/${r.body.id}`);
    expect((await hod.postIf(`/questions/${r.body.id}/retire`, cur.body.version)).body.status).toBe('retired');
  });

  it('warns about questions nearly the same as one being written', async () => {
    // How alike: small rewordings stay above the warning level, different questions on a topic below it.
    expect(similarity('What is the capital of India?', 'What is the capital city of India?')).toBeGreaterThanOrEqual(SIMILAR_AT);
    expect(similarity('State any four objectives of financial accounting.', 'State four objectives of financial accounting')).toBeGreaterThanOrEqual(SIMILAR_AT);
    expect(similarity('Explain the accrual concept of accounting.', 'Explain the going concern concept of accounting.')).toBeLessThan(SIMILAR_AT);
    expect(similarity('What is a balance sheet?', 'What is a trial balance?')).toBeLessThan(SIMILAR_AT);
    expect(similarity('', 'x')).toBe(0);

    const find = (c: Client, body: string, extra: Record<string, unknown> = {}) => c.post('/questions/similar', { subjectId: ids.COM101, body, ...extra });
    const r = await find(faculty, 'Which account is debited when goods are purchased for cash?');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ id: qid.mcq, type: 'mcq', body: 'Which account is debited when goods are bought for cash?' });
    expect(r.body.data[0].similarity).toBeGreaterThanOrEqual(SIMILAR_AT);
    // Editing that question does not warn about itself or its own versions; other wording finds nothing; retired questions are left out.
    expect((await find(faculty, 'Which account is debited when goods are purchased for cash?', { excludeId: qid.mcq })).body.data).toEqual([]);
    expect((await find(faculty, 'Explain the going concern concept.')).body.data).toEqual([]);
    expect((await find(faculty, 'Define a ledger account.')).body.data).toEqual([]);
    // Only those who can see the subject's bank.
    expect((await find(instB, 'Which account is debited when goods are purchased for cash?')).status).toBe(404);
    expect((await students.s1.post('/questions/similar', { subjectId: ids.COM101, body: 'x' })).status).toBe(403);
    expect((await find(faculty, '')).status).toBe(422);
  });

  it('puts a picture in a question, which goes back for approval', async () => {
    let q = await faculty.get(`/questions/${qid.mcq}`);
    expect(q.body).toMatchObject({ status: 'approved', imageId: null, imageAlt: null });
    // Only a PNG or JPEG, checked by its bytes, of at most 2 MB; and only by someone who may change the question.
    expect((await putImage(faculty, qid.mcq, PDF, q.body.version)).status).toBe(422);
    expect((await putImage(faculty, qid.mcq, Buffer.from('just text'), q.body.version)).status).toBe(422);
    expect((await putImage(faculty, qid.mcq, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]), q.body.version)).status).toBe(422);
    const stale = await putImage(faculty, qid.mcq, PNG, q.body.version + 1);
    expect(stale.status, JSON.stringify(stale.body)).toBe(412);
    expect((await putImage(instB, qid.mcq, PNG, q.body.version)).status).toBe(404);
    const put = await putImage(faculty, qid.mcq, PNG, q.body.version, 'A cash book page with a purchase entry');
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ status: 'draft', imageAlt: 'A cash book page with a purchase entry' });
    expect(put.body.imageId).toBeTruthy();

    const img = await picture(faculty, `/questions/${qid.mcq}/image`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['content-security-policy']).toContain('sandbox');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(img.body as Buffer, PNG)).toBe(0);
    expect((await picture(hod, `/questions/${qid.mcq}/image`)).status).toBe(200);
    expect((await picture(instB, `/questions/${qid.mcq}/image`)).status).toBe(404);
    expect((await picture(students.s1, `/questions/${qid.mcq}/image`)).status).toBe(403);
    expect((await picture(faculty, `/questions/${qid.tf1}/image`)).status).toBe(404);

    // Editing keeps the picture and can change its description; taking it away clears both.
    q = await faculty.get(`/questions/${qid.mcq}`);
    const kept = await faculty.patch(`/questions/${qid.mcq}`, { ...C(), type: 'mcq', body: q.body.body, options: q.body.options, answer: 'B', marks: 2, negativeMarks: 0.5, imageAlt: 'A cash book page' }, q.body.version);
    expect(kept.body).toMatchObject({ imageId: put.body.imageId, imageAlt: 'A cash book page' });
    const off = await faculty.del(`/questions/${qid.mcq}/image`, kept.body.version);
    expect(off.body).toMatchObject({ imageId: null, imageAlt: null });
    expect((await faculty.del(`/questions/${qid.mcq}/image`, off.body.version)).status).toBe(404);
    const again = await putImage(faculty, qid.mcq, PNG, off.body.version, 'A cash book page');
    expect(again.status).toBe(200);
    expect((await hod.postIf(`/questions/${qid.mcq}/approve`, again.body.version)).body.status).toBe('approved');
    ids.image = again.body.imageId;
  });
});

describe('setting an online exam', () => {
  const paper = () => [
    { questionId: qid.mcq }, { questionId: qid.msq }, { questionId: qid.num }, { questionId: qid.desc },
    { draw: { count: 2, marks: 1, difficulty: 'easy' } },
  ];

  it('is only for an online component, by its teacher', async () => {
    const base = { batchId: ids.batch, title: 'Quiz 1: journal entries', opensAt: at(-1), closesAt: at(24), durationMinutes: 30, paper: paper() };
    expect((await faculty.post('/online-exams', { ...base, componentId: ids.endExam })).status).toBe(409);
    expect((await instB.post('/online-exams', { ...base, componentId: ids.quiz })).status).toBe(404);
    const e = await faculty.post('/online-exams', { ...base, componentId: ids.quiz, paper: [{ questionId: qid.mcq }] });
    expect(e.status).toBe(201);
    ids.exam = e.body.id;
    const list = await faculty.get(`/online-exams?batchId=${ids.batch}&academicYearId=${ids.year}`);
    expect(list.body.data).toEqual([expect.objectContaining({ componentId: ids.quiz, examId: ids.exam, status: 'draft', canManage: true })]);
  });

  it('publishes only a paper worth the component\'s marks, from approved questions', async () => {
    let e = await faculty.get(`/online-exams/${ids.exam}`);
    const short = await faculty.postIf(`/online-exams/${ids.exam}/publish`, e.body.version);
    expect(short.status).toBe(409);
    expect(short.body.detail).toMatch(/worth 2 marks but the component is out of 10/);
    const tooMany = await faculty.patch(`/online-exams/${ids.exam}`, { paper: [...paper().slice(0, 4), { draw: { count: 4, marks: 1, difficulty: 'easy' } }] }, e.body.version);
    expect(tooMany.status).toBe(200);
    expect((await faculty.postIf(`/online-exams/${ids.exam}/publish`, tooMany.body.version)).body.detail).toMatch(/needs 4 approved questions of 1 marks but the bank has 3/);
    e = await faculty.patch(`/online-exams/${ids.exam}`, { paper: paper() }, tooMany.body.version);
    const detail = await faculty.get(`/online-exams/${ids.exam}`);
    expect(detail.body.paperDetail).toMatchObject({ totalMarks: 10, items: expect.arrayContaining([expect.objectContaining({ kind: 'draw', count: 2, available: 3 })]) });
    const p = await faculty.postIf(`/online-exams/${ids.exam}/publish`, e.body.version);
    expect(p.status).toBe(200);
    expect(p.body.status).toBe('published');
    // Both students on the roll are told, with a link to the exam.
    for (const k of ['s1', 's2']) {
      const n = (await students[k].get('/me/notifications')).body.data.find((x: { kind: string }) => x.kind === 'exam.published');
      expect(n).toMatchObject({ link: `/portal/exams/${ids.exam}` });
      expect(n.body).toMatch(/^COM101 · open from /);
    }
    expect((await faculty.patch(`/online-exams/${ids.exam}`, { durationMinutes: 60 }, p.body.version)).status).toBe(409);
  });
});

describe('taking the exam', () => {
  it('shows the student the exam, never the answers', async () => {
    const list = await students.s1.get(`/me/enrolments/${ids.s1}/online-exams`);
    expect(list.body.data).toEqual([expect.objectContaining({ id: ids.exam, title: 'Quiz 1: journal entries', attemptsUsed: 0, maxMarks: 10, score: null })]);
    const pre = await students.s1.get(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}`);
    expect(pre.body).toMatchObject({ questionCount: 6, durationMinutes: 30, negativeMarking: true, attempts: [] });
    expect((await students.s2.get(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}`)).status).toBe(404);

    const s = await students.s1.post(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}/attempts`);
    expect(s.status).toBe(200);
    ids.a1 = s.body.attemptId;
    // Starting again resumes the same attempt.
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}/attempts`)).body.attemptId).toBe(ids.a1);
    const a = await students.s1.get(`/me/enrolments/${ids.s1}/attempts/${ids.a1}`);
    expect(a.body.questions).toHaveLength(6);
    for (const q of a.body.questions) {
      expect(q.answer).toBeNull();
      expect(q.explanation).toBeNull();
      expect(q.awarded).toBeNull();
    }
    const fixed = a.body.questions.filter((q: { id: string }) => [qid.mcq, qid.msq, qid.num, qid.desc].includes(q.id));
    expect(fixed).toHaveLength(4);
    const mcq = a.body.questions.find((q: { id: string }) => q.id === qid.mcq);
    expect(mcq.options.map((o: { key: string }) => o.key).sort()).toEqual(['A', 'B', 'C']);
    expect(mcq.options.find((o: { key: string }) => o.key === 'B').text).toBe('Purchases');
    expect(mcq).toMatchObject({ hasImage: true, imageAlt: 'A cash book page' });
    expect(a.body.questions.filter((q: { hasImage: boolean }) => q.hasImage)).toHaveLength(1);
    // The student sees the picture only through their own attempt.
    const mine = `/me/enrolments/${ids.s1}/attempts/${ids.a1}/questions`;
    const img = await picture(students.s1, `${mine}/${qid.mcq}/image`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect((await picture(students.s1, `${mine}/${qid.msq}/image`)).status).toBe(404);
    expect((await picture(students.s2, `${mine}/${qid.mcq}/image`)).status).toBe(404);
    ids.drawn = a.body.questions.filter((q: { id: string }) => ![qid.mcq, qid.msq, qid.num, qid.desc].includes(q.id)).map((q: { id: string }) => q.id).join(',');
  });

  it('autosaves answers that fit their questions, and logs focus loss', async () => {
    const put = (answers: unknown[]) => students.s1.put(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/answers`, { answers });
    expect((await put([{ questionId: qid.mcq, response: 'Z' }])).status).toBe(422);
    expect((await put([{ questionId: qid.tf1, response: 'true' }])).status).toBeGreaterThanOrEqual(404);
    expect((await put([{ questionId: qid.num, response: '12.5' }])).status).toBe(422);
    const right: Record<string, unknown> = { [qid.tf1]: true, [qid.tf2]: false, [qid.fib]: '  Debit ' };
    const drawn = ids.drawn.split(',').map((id) => ({ questionId: id, response: right[id] }));
    const ok = await put([
      { questionId: qid.mcq, response: 'B' },
      { questionId: qid.msq, response: ['C', 'A'] },
      { questionId: qid.num, response: 12.55 },
      { questionId: qid.desc, response: 'Every transaction has two sides: when cash is paid for rent, rent is debited and cash credited.', markedForReview: true },
      ...drawn,
    ]);
    expect(ok.status).toBe(200);
    expect(ok.body.closed).toBe(false);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/events`, { kind: 'blur' })).status).toBe(204);
    // Another student cannot touch this attempt.
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/attempts/${ids.a1}`)).status).toBe(404);
    expect((await students.s2.put(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/answers`, { answers: [] })).status).toBe(404);
  });

  it('submits once and allows no more attempts than set', async () => {
    const s = await students.s1.post(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/submit`);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ status: 'submitted', autoSubmitted: false, isLate: false, totalMarks: null });
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/submit`)).status).toBe(409);
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/answers`, { answers: [] })).status).toBe(409);
    const again = await students.s1.post(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}/attempts`);
    expect(again.status).toBe(409);
    expect(again.body.detail).toMatch(/used all 1 attempts/);
  });

  it('submits automatically when the time is up, keeping what was saved', async () => {
    ids.a2 = (await students.s2.post(`/me/enrolments/${ids.s2}/online-exams/${ids.exam}/attempts`)).body.attemptId;
    await students.s2.put(`/me/enrolments/${ids.s2}/attempts/${ids.a2}/answers`, { answers: [{ questionId: qid.mcq, response: 'A' }] });
    await owner((c) => c.query(`update onl.attempts set deadline_at = now() - interval '1 minute' where id = $1`, [ids.a2]));
    // Within the grace period a save still goes through, and marks the attempt late.
    const grace = (await owner((c) => c.query(`select late_grace_minutes as g from onl.exams where id = $1`, [ids.exam]))).rows[0].g;
    await owner((c) => c.query(`update onl.exams set late_grace_minutes = 5 where id = $1`, [ids.exam]));
    const inGrace = await students.s2.put(`/me/enrolments/${ids.s2}/attempts/${ids.a2}/answers`, { answers: [{ questionId: qid.mcq, response: 'A', markedForReview: true }] });
    expect(inGrace.status).toBe(200);
    expect(inGrace.body.closed).toBe(false);
    await owner((c) => c.query(`update onl.exams set late_grace_minutes = $2 where id = $1`, [ids.exam, grace]));
    const late = await students.s2.put(`/me/enrolments/${ids.s2}/attempts/${ids.a2}/answers`, { answers: [{ questionId: qid.mcq, response: 'B' }] });
    expect(late.status).toBe(409);
    expect(late.body.detail).toMatch(/time for this attempt is over/);
    const a = await students.s2.get(`/me/enrolments/${ids.s2}/attempts/${ids.a2}`);
    expect(a.body).toMatchObject({ status: 'submitted', autoSubmitted: true, isLate: true });
    expect(a.body.questions.find((q: { id: string }) => q.id === qid.mcq).response).toBe('A');
  });
});

describe('marking and results', () => {
  it('marks objective answers exactly, with negative marks, and leaves the rest to the teacher', async () => {
    const r = await faculty.get(`/online-exams/${ids.exam}/attempts`);
    expect(r.status).toBe(200);
    const asha = r.body.data.find((x: { enrolmentId: string }) => x.enrolmentId === ids.s1);
    const bala = r.body.data.find((x: { enrolmentId: string }) => x.enrolmentId === ids.s2);
    expect(asha.attempts[0]).toMatchObject({ status: 'submitted', autoMarks: 8, pendingManual: 1, totalMarks: null, focusLost: 1 });
    expect(asha.counted).toBeNull();
    // A wrong answer loses 0.5; the total never goes below zero.
    expect(bala.attempts[0]).toMatchObject({ autoSubmitted: true, autoMarks: -0.5, pendingManual: 0, totalMarks: 0 });
    expect((await instB.get(`/online-exams/${ids.exam}/attempts`)).status).toBe(404);
    expect((await students.s1.get(`/online-exams/${ids.exam}/attempts`)).status).toBe(403);

    const d = await faculty.get(`/online-exams/${ids.exam}/attempts/${ids.a1}`);
    const mcq = d.body.questions.find((q: { id: string }) => q.id === qid.mcq);
    expect(mcq).toMatchObject({ answer: 'B', response: 'B', autoMarks: 2 });
    expect(d.body.events.map((e: { kind: string }) => e.kind)).toEqual(['start', 'resume', 'blur', 'submit']);
    expect(d.body.autosaves).toBeGreaterThanOrEqual(1);
  });

  it('takes the teacher\'s marks for written answers', async () => {
    const url = `/online-exams/${ids.exam}/attempts/${ids.a1}/questions`;
    expect((await faculty.put(`${url}/${qid.desc}/marks`, { marks: 3 })).status).toBe(409);
    expect((await faculty.put(`${url}/${qid.mcq}/marks`, { marks: 1 })).status).toBe(409);
    expect((await hod.put(`${url}/${qid.desc}/marks`, { marks: 1 })).status).toBe(403);
    const m = await faculty.put(`${url}/${qid.desc}/marks`, { marks: 1.5, feedback: 'Good example; name the concept.' });
    expect(m.status).toBe(200);
    expect(m.body).toMatchObject({ totalMarks: 9.5, pendingManual: 0 });
  });

  it('releases results only after closing, then shows the student their marks', async () => {
    let e = await faculty.get(`/online-exams/${ids.exam}`);
    expect((await faculty.postIf(`/online-exams/${ids.exam}/release`, e.body.version)).status).toBe(409);
    e = await faculty.postIf(`/online-exams/${ids.exam}/close`, e.body.version);
    expect(e.body.status).toBe('closed');
    const r = await faculty.postIf(`/online-exams/${ids.exam}/release`, e.body.version);
    expect(r.status).toBe(200);
    const told = (await students.s1.get('/me/notifications')).body.data.map((x: { kind: string }) => x.kind);
    expect(told).toContain('exam.results');
    const mine = await students.s1.get(`/me/enrolments/${ids.s1}/attempts/${ids.a1}`);
    expect(mine.body.totalMarks).toBe(9.5);
    const desc = mine.body.questions.find((q: { id: string }) => q.id === qid.desc);
    expect(desc).toMatchObject({ awarded: 1.5, feedback: 'Good example; name the concept.', answer: null });
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/online-exams`)).body.data[0]).toMatchObject({ score: 9.5, released: true });
    expect((await faculty.put(`/online-exams/${ids.exam}/attempts/${ids.a1}/questions/${qid.desc}/marks`, { marks: 2 })).status).toBe(409);
  });

  it('versions a used question instead of editing it', async () => {
    const q = await faculty.get(`/questions/${qid.mcq}`);
    expect(q.body.used).toBe(true);
    const body = { ...C(), type: 'mcq', body: 'Which account is debited when goods are bought for cash?', options: opts('Cash', 'Purchases', 'Sales'), answer: 'B', marks: 2, negativeMarks: 0 };
    const edit = await faculty.patch(`/questions/${qid.mcq}`, body, q.body.version);
    expect(edit.status).toBe(409);
    expect(edit.body.detail).toMatch(/create a new version/);
    expect((await faculty.del(`/questions/${qid.mcq}/image`, q.body.version)).status).toBe(409);
    expect((await putImage(faculty, qid.mcq, PNG, q.body.version)).status).toBe(409);
    const v2 = await faculty.postIf(`/questions/${qid.mcq}/versions`, q.body.version, body);
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ versionNo: 2, supersedesId: qid.mcq, rootId: qid.mcq, status: 'draft', negativeMarks: 0, imageId: ids.image, imageAlt: 'A cash book page' });
    expect((await faculty.get(`/questions/${qid.mcq}`)).body).toMatchObject({ status: 'retired', versions: [expect.objectContaining({ versionNo: 1 }), expect.objectContaining({ versionNo: 2 })] });
  });

  it('puts the counted scores into the mark sheet, where the approval chain takes over', async () => {
    const s = await faculty.post(`/online-exams/${ids.exam}/send-to-marks`);
    expect(s.status).toBe(200);
    expect(s.body.students).toBe(2);
    const sheet = await faculty.get(`/mark-sheets/${s.body.sheetId}`);
    const byId = Object.fromEntries(sheet.body.roster.map((m: { enrolmentId: string }) => [m.enrolmentId, m]));
    expect(byId[ids.s1]).toMatchObject({ attendance: 'present', marks: 9.5 });
    expect(byId[ids.s2]).toMatchObject({ attendance: 'present', marks: 0 });
    const history = await faculty.get(`/mark-sheets/${s.body.sheetId}/history`);
    expect(history.body.data[0].reason).toBe('From the online exam "Quiz 1: journal entries"');
  });

  it('audits submissions and teachers\' marks', async () => {
    const rows = await owner(
      async (c) =>
        (await c.query(`select entity_type, action from ops.audit_logs where entity_id in ($1, $2) or entity_type = 'onl.attempt_questions' order by at`, [ids.a1, ids.exam])).rows,
    );
    const kinds = rows.map((r) => `${r.entity_type} ${r.action}`);
    expect(kinds).toEqual(expect.arrayContaining(['onl.attempts insert', 'onl.attempts update', 'onl.attempt_questions update', 'onl.exams update']));
  });
});
