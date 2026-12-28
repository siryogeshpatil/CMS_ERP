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
const qid: Record<string, string[]> = { tf: [], short: [], odd: [] };
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.sec.${w.suffix}@example.test`.toLowerCase();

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
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University S') returning id`, [`US${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RS', name: 'Regulation S' });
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
  ids.co2 = (await hod.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.COM101, code: 'CO2', statement: 'Explain the accounting concepts' })).body.id;
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-S', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });

  // An online quiz (internal) and an offline end exam (external), each in an approved scheme.
  const online = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'SQ', name: 'Sectioned quiz', head: 'internal', mode: 'online' });
  const offline = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: 'SESE', name: 'End exam S', head: 'external' });
  const scheme = await instA.post('/assessment-schemes', {
    programmeVersionId: ids.pv, subjectId: ids.COM101, academicYearId: ids.year,
    heads: { internal: { formula: 'sum', outOf: 10 }, external: { formula: 'sum', outOf: 90 } },
  });
  expect(scheme.status).toBe(201);
  ids.scheme = scheme.body.id;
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


const SECTIONS = [
  { title: 'Section A: true or false', instructions: 'Answer every question.' },
  { title: 'Section B: short answers', instructions: 'Answer any two.', answerAny: 2 },
];
const paper = () => [
  ...qid.tf.map((id) => ({ questionId: id, section: 1 })),
  ...qid.short.map((id) => ({ questionId: id, section: 2 })),
];

describe('a paper in sections', () => {
  it('writes the questions: four true or false of 1 mark and three short answers of 3', async () => {
    await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: true, questionApprovalRequired: false });
    const statements = ['Cash is an asset.', 'Capital is a liability of the business to the owner.', 'Drawings increase capital.', 'Rent paid is an expense.'];
    for (const [i, body] of statements.entries()) {
      const r = await faculty.post('/questions', { subjectId: ids.COM101, type: 'tf', body, answer: i !== 2, marks: 1, difficulty: 'easy', coIds: [ids.co1] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      qid.tf.push(r.body.id);
    }
    for (const body of ['Explain the dual aspect concept.', 'Explain the going concern concept.', 'Explain the matching concept.']) {
      qid.short.push((await faculty.post('/questions', { subjectId: ids.COM101, type: 'short', body, marks: 3, difficulty: 'medium', coIds: [ids.co2] })).body.id);
    }
    qid.odd.push((await faculty.post('/questions', { subjectId: ids.COM101, type: 'short', body: 'Explain the money measurement concept.', marks: 2, difficulty: 'medium' })).body.id);
  });

  it('publishes only a paper whose sections are complete and whose counted marks fit the component', async () => {
    const base = { componentId: ids.quiz, batchId: ids.batch, title: 'Quiz in sections', opensAt: at(-1), closesAt: at(24), durationMinutes: 30 };
    // Sections are checked as they are written.
    expect((await faculty.post('/online-exams', { ...base, sections: [{ title: '' }] })).status).toBe(422);
    expect((await faculty.post('/online-exams', { ...base, paper: [{ questionId: qid.tf[0], section: 0 }] })).status).toBe(422);
    const e = await faculty.post('/online-exams', { ...base, paper: paper() });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    ids.exam = e.body.id;
    const tryPublish = async (patch: Record<string, unknown>) => {
      const cur = await faculty.get(`/online-exams/${ids.exam}`);
      const p = await faculty.patch(`/online-exams/${ids.exam}`, patch, cur.body.version);
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      return faculty.postIf(`/online-exams/${ids.exam}/publish`, p.body.version);
    };
    expect((await tryPublish({})).body.detail).toMatch(/has no sections, so its questions cannot name one/);
    expect((await tryPublish({ sections: [...SECTIONS, { title: 'Section C' }] })).body.detail).toMatch(/Section 3 has no questions/);
    expect((await tryPublish({ sections: SECTIONS, paper: [...paper(), { questionId: qid.tf[0] }] })).body.detail).toMatch(/must be in one of its sections/);
    expect((await tryPublish({ sections: SECTIONS, paper: [...paper(), { questionId: qid.odd[0], section: 2 }] })).body.detail).toMatch(
      /questions of section 2 must carry equal marks, as only the best 2 count/,
    );
    expect((await tryPublish({ sections: [SECTIONS[0], { ...SECTIONS[1], answerAny: 3 }], paper: paper() })).body.detail).toMatch(
      /Section 2 has 3 questions, so "answer any" must be from 1 to 2/,
    );
    // Without the choice the paper is worth 4 + 9 = 13; answering any two of section B counts 6.
    expect((await tryPublish({ sections: [SECTIONS[0], { ...SECTIONS[1], answerAny: null }] })).body.detail).toMatch(/worth 13 marks but the component is out of 10/);
    const cur = await faculty.patch(`/online-exams/${ids.exam}`, { sections: SECTIONS }, (await faculty.get(`/online-exams/${ids.exam}`)).body.version);
    const detail = await faculty.get(`/online-exams/${ids.exam}`);
    expect(detail.body.sections).toEqual([{ ...SECTIONS[0], answerAny: null }, SECTIONS[1]]);
    expect(detail.body.paperDetail).toMatchObject({
      totalMarks: 10,
      sections: [
        { title: SECTIONS[0].title, questions: 4, marks: 4, answerAny: null },
        { title: SECTIONS[1].title, questions: 3, marks: 6, answerAny: 2 },
      ],
    });
    expect(detail.body.paperDetail.items[4]).toMatchObject({ kind: 'fixed', section: 2 });
    const p = await faculty.postIf(`/online-exams/${ids.exam}/publish`, cur.body.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    // Sections are part of the paper: fixed once published.
    expect((await faculty.patch(`/online-exams/${ids.exam}`, { sections: [SECTIONS[1], SECTIONS[0]] }, p.body.version)).status).toBe(409);
  });

  it('shows the student the sections in order, shuffling only within each', async () => {
    const pre = await students.s1.get(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}`);
    expect(pre.body).toMatchObject({ questionCount: 7, maxMarks: 10 });
    expect(pre.body.sections).toEqual([
      { title: SECTIONS[0].title, instructions: SECTIONS[0].instructions, answerAny: null, questions: 4 },
      { title: SECTIONS[1].title, instructions: SECTIONS[1].instructions, answerAny: 2, questions: 3 },
    ]);
    ids.a1 = (await students.s1.post(`/me/enrolments/${ids.s1}/online-exams/${ids.exam}/attempts`)).body.attemptId;
    const a = (await students.s1.get(`/me/enrolments/${ids.s1}/attempts/${ids.a1}`)).body;
    expect(a.sections).toEqual([{ ...SECTIONS[0], answerAny: null }, SECTIONS[1]]);
    expect(a.questions.map((q: { section: number }) => q.section)).toEqual([1, 1, 1, 1, 2, 2, 2]);
    expect(a.questions.slice(0, 4).map((q: { id: string }) => q.id).sort()).toEqual([...qid.tf].sort());
    expect(a.questions.map((q: { position: number }) => q.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    for (const q of a.questions) expect(q.counts).toBeNull();
  });

  it('counts only the best two answers of section B', async () => {
    const answers = [
      ...qid.tf.map((id, i) => ({ questionId: id, response: i !== 2 })),
      ...qid.short.map((id, i) => ({ questionId: id, response: `Answer ${i + 1}` })),
    ];
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/answers`, { answers })).status).toBe(200);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/attempts/${ids.a1}/submit`)).status).toBe(200);
    const url = `/online-exams/${ids.exam}/attempts/${ids.a1}/questions`;
    await faculty.put(`${url}/${qid.short[0]}/marks`, { marks: 2 });
    await faculty.put(`${url}/${qid.short[1]}/marks`, { marks: 3 });
    const last = await faculty.put(`${url}/${qid.short[2]}/marks`, { marks: 1.5 });
    // 4 for section A, and 3 + 2 for the best two of section B.
    expect(last.body).toMatchObject({ totalMarks: 9, pendingManual: 0 });
    const view = (await faculty.get(`/online-exams/${ids.exam}/attempts/${ids.a1}`)).body;
    expect(view.sections).toEqual([{ ...SECTIONS[0], answerAny: null }, SECTIONS[1]]);
    const counts = Object.fromEntries(view.questions.map((q: { id: string; counts: boolean }) => [q.id, q.counts]));
    expect(qid.tf.every((id) => counts[id])).toBe(true);
    expect([counts[qid.short[0]], counts[qid.short[1]], counts[qid.short[2]]]).toEqual([true, true, false]);
    // A changed mark can change which answers count.
    const again = await faculty.put(`${url}/${qid.short[2]}/marks`, { marks: 2.5 });
    expect(again.body.totalMarks).toBe(9.5);
  });

  it('shows the student which answers counted once results are out', async () => {
    let e = await faculty.get(`/online-exams/${ids.exam}`);
    e = await faculty.postIf(`/online-exams/${ids.exam}/close`, e.body.version);
    expect((await faculty.postIf(`/online-exams/${ids.exam}/release`, e.body.version)).status).toBe(200);
    const mine = (await students.s1.get(`/me/enrolments/${ids.s1}/attempts/${ids.a1}`)).body;
    expect(mine.totalMarks).toBe(9.5);
    const byId = Object.fromEntries(mine.questions.map((q: { id: string }) => [q.id, q]));
    expect(byId[qid.short[0]]).toMatchObject({ awarded: 2, counts: false });
    expect(byId[qid.short[1]]).toMatchObject({ awarded: 3, counts: true });
    expect(byId[qid.short[2]]).toMatchObject({ awarded: 2.5, counts: true });
    expect((await instB.get(`/online-exams/${ids.exam}/attempts/${ids.a1}`)).status).toBe(404);
  });
});

describe('course outcomes from the questions\' tags', () => {
  const cos = async () =>
    Object.fromEntries((await faculty.get(`/attainment/schemes/${ids.scheme}`)).body.outcomes.map((o: { code: string }) => [o.code, o]));
  const map = (c: Client, component: string, body: object) => c.put(`/attainment/schemes/${ids.scheme}/components/${component}/outcomes`, body);

  it('counts each student\'s marks on the questions tagged with an outcome, once the marks are approved', async () => {
    const rules = { targetPercent: 60, levels: [{ level: 1, minPercent: 40 }, { level: 2, minPercent: 60 }, { level: 3, minPercent: 80 }], targetLevel: 2, poDirectWeight: 80 };
    expect((await instA.put('/attainment/settings', { institutionId: w.institutions.a, ...rules })).status).toBe(200);
    const sent = await faculty.post(`/online-exams/${ids.exam}/send-to-marks`);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);

    // Mapped as a whole, the quiz counts for CO1 only: Asha has 9.5 of 10 and Bala, who did not sit it, 0.
    expect((await map(faculty, ids.quiz, { coIds: [ids.co1] })).status).toBe(200);
    await owner(async (c) => {
      for (const st of ['submitted', 'reviewed', 'approved']) await c.query('update exm.mark_sheets set status = $2 where id = $1', [sent.body.sheetId, st]);
    });
    let c = await cos();
    expect(c.CO1).toMatchObject({ components: 1, students: 2, attained: 1, percent: 50 });
    expect(c.CO2).toMatchObject({ components: 0, students: 0, percent: null });

    // Only an online component can count by its questions, and only those allowed may say so.
    expect((await map(faculty, ids.endExam, { coIds: [], fromQuestions: true })).body.detail).toMatch(/only an online exam component/i);
    expect((await map(instB, ids.quiz, { coIds: [], fromQuestions: true })).status).toBe(404);
    const r = await map(faculty, ids.quiz, { coIds: [ids.co1], fromQuestions: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.components.find((x: { id: string }) => x.id === ids.quiz)).toMatchObject({ fromQuestions: true, coIds: [], mode: 'online' });

    // By the tags: CO1 from section A (4 of 4); CO2 from the two answers of section B that count (3 + 2.5 of 6).
    // Bala has no attempt, so has no tagged marks and is left out.
    c = await cos();
    expect(c.CO1).toMatchObject({ components: 1, students: 1, attained: 1, percent: 100, averagePercent: 100, level: 3 });
    expect(c.CO2).toMatchObject({ components: 1, students: 1, attained: 1, averagePercent: 91.67 });

    // Mapping the quiz as a whole again stops counting by tags.
    const back = await map(faculty, ids.quiz, { coIds: [ids.co2] });
    expect(back.body.components.find((x: { id: string }) => x.id === ids.quiz)).toMatchObject({ fromQuestions: false, coIds: [ids.co2] });
    c = await cos();
    expect(c.CO1).toMatchObject({ components: 0, students: 0 });
    expect(c.CO2).toMatchObject({ components: 1, students: 2, attained: 1 });
    const audit = await owner(async (x) => (await x.query(`select action from ops.audit_logs where entity_type = 'obe.question_tag_components' order by at`)).rows);
    expect(audit.map((a) => a.action)).toEqual(['insert', 'delete']);
  });
});
