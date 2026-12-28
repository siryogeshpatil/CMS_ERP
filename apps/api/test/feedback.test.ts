import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedbackService } from '../src/fbk/feedback.service';
import { readXlsx } from '../src/imp/xlsx';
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
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.fbk.${w.suffix}@example.test`.toLowerCase();
const ratings = (n: number) => Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`LF0${i + 1}`, n]));

/** College A: BCOM with COM101 taught by Faculty A, a batch with three students who use the portal. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University F') returning id`, [`UF${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RF', name: 'Regulation F' });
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
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-F', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  ids.teaching = (await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id })).body.id;
  await instA.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 240, warningMarginPercent: 5 });
  for (const [code, label, kind] of [['P', 'Present', 'present'], ['A', 'Absent', 'absent']] as const) {
    ids[code] = (await groupAdmin.post('/attendance-status-codes', { groupId: w.groups.g1, code, label, kind })).body.id;
  }

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala'], ['s3', 'Chitra']] as const) {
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

describe('forms', () => {
  it('starts a lecture form from the standard one, checks questions, and publishes it', async () => {
    const f = await instA.post('/feedback/forms', {
      institutionId: w.institutions.a, code: 'LEC', name: 'Lecture feedback', kind: 'lecture', template: 'lecture-default', minResponses: 2, minSharePct: 50,
    });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    ids.form = f.body.id;
    expect(f.body).toMatchObject({ code: 'LEC', confidential: true, publishedVersion: null, canManage: true });
    const v1 = f.body.versions[0];
    expect(v1).toMatchObject({ versionNo: 1, status: 'draft' });
    expect(v1.questions).toHaveLength(9);
    expect(v1.questions[0]).toMatchObject({ code: 'LF01', type: 'rating', mandatory: true });
    expect(v1.questions[0].scale.map((p: { value: number }) => p.value)).toEqual([5, 4, 3, 2, 1]);

    const bad = [
      [{ code: 'Q1', text: 'Pick', type: 'single', mandatory: true, options: ['only'] }],
      [{ code: 'Q1', text: 'Rate', type: 'rating', mandatory: true }],
      [{ code: 'Q1', text: 'Say', type: 'short', mandatory: false, options: ['a', 'b'] }],
      [{ code: 'Q1', text: 'A', type: 'yesno', mandatory: true }, { code: 'q1', text: 'B', type: 'yesno', mandatory: true }],
    ];
    for (const questions of bad) expect((await instA.patch(`/feedback/versions/${v1.id}`, { questions }, v1.version)).status, JSON.stringify(questions)).toBe(422);

    const pub = await instA.postIf(`/feedback/versions/${v1.id}/publish`, v1.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.publishedVersion).toBe(1);
    const v1now = pub.body.versions[0];
    expect((await instA.patch(`/feedback/versions/${v1.id}`, { questions: v1.questions.slice(0, 1) }, v1now.version)).status).toBe(409);

    // Teachers cannot build forms; another college cannot see them.
    expect((await faculty.post('/feedback/forms', { institutionId: w.institutions.a, code: 'X1', name: 'Mine', kind: 'lecture' })).status).toBe(403);
    expect((await instB.get(`/feedback/forms/${ids.form}`)).status).toBe(404);
    expect((await instB.get('/feedback/forms')).body.data).toEqual([]);
    expect((await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'LEC', name: 'Again', kind: 'lecture' })).status).toBe(409);
  });

  it('opens the form after each completed lecture, for the students who were there', async () => {
    const subjectForm = await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'END', name: 'End of term', kind: 'subject' });
    ids.subjectForm = subjectForm.body.id;
    expect((await instA.put(`/feedback/settings/${w.institutions.a}`, { lectureFormId: ids.subjectForm, windowHours: 48, eligibility: 'present' })).status).toBe(409);
    const s = await instA.put(`/feedback/settings/${w.institutions.a}`, { lectureFormId: ids.form, windowHours: 48, eligibility: 'present' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect((await faculty.put(`/feedback/settings/${w.institutions.a}`, { lectureFormId: null, windowHours: 24, eligibility: 'all' })).status).toBe(403);

    const l = await instA.post('/lectures', { assignmentId: ids.teaching, lectureDate: day(-1), startTime: '20:00', endTime: '21:00' });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    ids.lecture = l.body.id;
    const marked = await faculty.put(`/lectures/${ids.lecture}/attendance`, {
      topicCovered: 'Journal entries',
      marks: [
        { enrolmentId: ids.s1, statusCodeId: ids.P },
        { enrolmentId: ids.s2, statusCodeId: ids.P },
        { enrolmentId: ids.s3, statusCodeId: ids.A },
      ],
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);

    const list = await faculty.get('/feedback/instances?mine=true');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    ids.inst = list.body.data[0].id;
    expect(list.body.data[0]).toMatchObject({ lectureId: ids.lecture, subjectCode: 'COM101', formName: 'Lecture feedback', versionNo: 1, eligible: 2, received: 0, canReport: true });

    const mine = await students.s1.get(`/me/enrolments/${ids.s1}/feedback`);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ id: ids.inst, subjectCode: 'COM101', confidential: true, submittedAt: null, teacherName: 'faculty-a' });
    // Chitra was absent, so the form did not open for her.
    expect((await students.s3.get(`/me/enrolments/${ids.s3}/feedback`)).body.data).toEqual([]);
    expect((await students.s3.get(`/me/enrolments/${ids.s3}/feedback/${ids.inst}`)).status).toBe(404);
    expect((await students.s2.get(`/me/enrolments/${ids.s1}/feedback`)).status).toBe(404);
  });
});

describe('answering', () => {
  it('takes one answer per student, checked against the form', async () => {
    const form = await students.s1.get(`/me/enrolments/${ids.s1}/feedback/${ids.inst}`);
    expect(form.status).toBe(200);
    expect(form.body.questions).toHaveLength(9);
    const url = `/me/enrolments/${ids.s1}/feedback/${ids.inst}`;
    expect((await students.s1.post(url, { answers: { LF01: 5 } })).body.detail).toMatch(/every required question/);
    expect((await students.s1.post(url, { answers: { ...ratings(5), LF01: 7 } })).body.detail).toMatch(/not on its scale/);
    expect((await students.s1.post(url, { answers: { ...ratings(5), NOPE: 'x' } })).status).toBe(422);
    const ok = await students.s1.post(url, { answers: { ...ratings(5), LF09: 'Clear examples, thank you.' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.submittedAt).toBeTruthy();
    expect((await students.s1.post(url, { answers: ratings(1) })).status).toBe(409);
    expect((await students.s1.get(url)).body.submittedAt).toBeTruthy();
  });

  it('keeps no link from an answer to the student, and staff cannot read answers', async () => {
    const r = await owner(async (c) => ({
      responses: (await c.query('select enrolment_id, submitted_on from fbk.responses where instance_id = $1', [ids.inst])).rows,
      grants: (
        await c.query(`select has_table_privilege('ucmaqs_app', 'fbk.responses', 'select') as r, has_table_privilege('ucmaqs_app', 'fbk.answers', 'select') as a,
                              has_table_privilege('ucmaqs_app', 'fbk.eligibility', 'select') as e`)
      ).rows[0],
      audit: (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type in ('fbk.responses', 'fbk.eligibility') or (entity_type = 'fbk.answers' and action = 'insert')`)).rows[0].n,
    }));
    expect(r.responses).toHaveLength(1);
    expect(r.responses[0].enrolment_id).toBeNull();
    expect(r.grants).toEqual({ r: false, a: false, e: false });
    expect(r.audit).toBe(0);
  });
});

describe('results', () => {
  it('shows nothing until enough students have answered', async () => {
    const one = await faculty.get(`/feedback/instances/${ids.inst}`);
    expect(one.body).toMatchObject({ eligible: 2, received: 1, summary: { shown: false, needed: 2, questions: [], comments: [] } });
    // No download either while too few have answered.
    const early = await faculty.get(`/feedback/report/export?formId=${ids.form}&instanceId=${ids.inst}&format=xlsx`);
    expect([early.status, early.body.detail]).toEqual([409, 'Too few have answered to show results: 1 of 2 answered, and at least 2 are needed']);

    expect((await students.s2.post(`/me/enrolments/${ids.s2}/feedback/${ids.inst}`, { answers: { ...ratings(4), LF09: 'Please slow down.' } })).status).toBe(200);
    const two = await faculty.get(`/feedback/instances/${ids.inst}`);
    expect(two.body.summary).toMatchObject({ shown: true, eligible: 2, received: 2 });
    const lf01 = two.body.summary.questions.find((q: { code: string }) => q.code === 'LF01');
    expect(lf01).toMatchObject({ n: 2, mean: 4.5, counts: { '5': 1, '4': 1 } });
    // Comments wait for moderation before anyone sees them in results.
    expect(two.body.summary.comments).toEqual([]);
  });

  it('lets a moderator approve or hide comments, never showing who wrote them', async () => {
    expect((await faculty.get('/feedback/comments')).status).toBe(403);
    const pending = await groupAdmin.get('/feedback/comments');
    expect(pending.status).toBe(200);
    expect(pending.body.data.map((c: { text: string }) => c.text).sort()).toEqual(['Clear examples, thank you.', 'Please slow down.']);
    expect(Object.keys(pending.body.data[0]).sort()).toEqual(['id', 'instanceId', 'questionCode', 'status', 'submittedOn', 'text', 'title']);
    const [keep, hide] = ['Clear examples, thank you.', 'Please slow down.'].map((x) => pending.body.data.find((c: { text: string }) => c.text === x).id);
    expect((await groupAdmin.post(`/feedback/comments/${keep}`, { status: 'approved' })).status).toBe(200);
    expect((await groupAdmin.post(`/feedback/comments/${hide}`, { status: 'hidden' })).status).toBe(200);
    expect((await instB.post(`/feedback/comments/${keep}`, { status: 'hidden' })).status).toBe(404);
    const r = await faculty.get(`/feedback/instances/${ids.inst}`);
    expect(r.body.summary.comments).toEqual([{ questionCode: 'LF09', text: 'Clear examples, thank you.' }]);
  });

  it('shows each teacher their own results, and the department and college theirs', async () => {
    expect((await hod.get(`/feedback/instances/${ids.inst}`)).body.summary.shown).toBe(true);
    expect((await instA.get(`/feedback/instances/${ids.inst}`)).body.summary.shown).toBe(true);
    expect((await instB.get(`/feedback/instances/${ids.inst}`)).status).toBe(404);
    expect((await students.s1.get(`/feedback/instances/${ids.inst}`)).status).toBe(403);
    const pooled = await faculty.get(`/feedback/report?formId=${ids.form}&facultyUserId=${w.users.facultyA.id}&subjectId=${ids.COM101}`);
    expect(pooled.status).toBe(200);
    expect(pooled.body).toMatchObject({ instances: 1, received: 2, shown: true });
  });

  it('downloads the results as Excel, PDF or CSV, with approved comments only and no names', async () => {
    const file = (c: Client, q: string) =>
      c.agent
        .get(`/api/v1/feedback/report/export?${q}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (x: Buffer) => chunks.push(x));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
    const q = `formId=${ids.form}&facultyUserId=${w.users.facultyA.id}&subjectId=${ids.COM101}`;
    const x = await file(faculty, `${q}&format=xlsx`);
    expect(x.status, String(x.body)).toBe(200);
    expect(x.headers['content-disposition']).toMatch(/^attachment; filename="feedback-.+-\d{4}-\d{2}-\d{2}\.xlsx"$/);
    const wb = readXlsx(x.body as Buffer);
    const rows = wb.sheets[0].rows.map((r) => r.map((c) => (c === null ? null : String(c))));
    const at = rows.findIndex((r) => r[0] === 'Code');
    expect(rows[at]).toEqual(['Code', 'Question', 'Type', 'Responses', 'Average', 'Answers']);
    expect(rows.slice(0, at).flat().join(' ')).toMatch(/2 of 2 answered \(100%\)\. Answers are anonymous\./);
    const lf01 = rows.find((r) => r[0] === 'LF01')!;
    expect(lf01.slice(2, 5)).toEqual(['Rating', '2', '4.5']);
    expect(lf01[5]).toMatch(/^5 .+: 1; 4 .+: 1$/);
    expect(rows.filter((r) => r[2] === 'Comment').map((r) => [r[0], r[5]])).toEqual([['LF09', 'Clear examples, thank you.']]);
    expect(JSON.stringify(rows)).not.toContain('Please slow down.');
    expect(wb.sheets.map((s) => s.name)).toContain('Charts');

    const one = await file(hod, `formId=${ids.form}&instanceId=${ids.inst}&format=pdf`);
    expect(one.status).toBe(200);
    expect(one.headers['content-type']).toBe('application/pdf');
    expect((one.body as Buffer).subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const csv = await file(instA, `formId=${ids.form}&instanceId=${ids.inst}&format=csv`);
    expect(csv.text ?? (csv.body as Buffer).toString('utf8')).toContain('Clear examples, thank you.');

    expect((await file(instB, `formId=${ids.form}&instanceId=${ids.inst}&format=xlsx`)).status).toBe(404);
    expect((await file(students.s1, `${q}&format=xlsx`)).status).toBe(403);
    expect((await file(faculty, `${q}&format=docx`)).status).toBe(422);
  });
});

describe('sending a form by hand, and new versions', () => {
  it('sends a published form to a class, about a subject and its teacher', async () => {
    const f = await instA.get(`/feedback/forms/${ids.subjectForm}`);
    const v = f.body.versions[0];
    const q = [
      { code: 'S1', text: 'The course met its objectives', type: 'rating', mandatory: true, scale: [{ value: 1, label: 'Disagree' }, { value: 2, label: 'Neutral' }, { value: 3, label: 'Agree' }] },
      { code: 'S2', text: 'Would you recommend this subject?', type: 'yesno', mandatory: true },
      { code: 'S3', text: 'What helped you most?', type: 'multi', mandatory: false, options: ['Lectures', 'Notes', 'Assignments'] },
    ];
    const base = { formId: ids.subjectForm, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id, title: 'COM101 end of term', opensAt: at(-1), closesAt: at(48) };
    expect((await instA.post('/feedback/instances', base)).body.detail).toMatch(/Publish the form/);
    const saved = await instA.patch(`/feedback/versions/${v.id}`, { questions: q }, v.version);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await instA.postIf(`/feedback/versions/${v.id}/publish`, saved.body.versions[0].version);

    expect((await instA.post('/feedback/instances', { ...base, facultyUserId: w.users.hodA.id })).status).toBe(409);
    expect((await faculty.post('/feedback/instances', base)).status).toBe(403);
    expect((await instB.post('/feedback/instances', base)).status).toBe(404);
    const sent = await instA.post('/feedback/instances', base);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ eligible: 3, received: 0, versionNo: 1 });
    ids.sent = sent.body.id;

    const url = `/me/enrolments/${ids.s3}/feedback/${ids.sent}`;
    expect((await students.s3.post(url, { answers: { S1: 3, S2: 'maybe' } })).status).toBe(422);
    expect((await students.s3.post(url, { answers: { S1: 3, S2: 'yes', S3: ['Notes', 'Films'] } })).status).toBe(422);
    expect((await students.s3.post(url, { answers: { S1: 3, S2: 'yes', S3: ['Notes', 'Lectures'] } })).status).toBe(200);

    // The office reminds the two who have not answered, without learning who they are.
    const remind = `/feedback/instances/${ids.sent}/remind`;
    expect((await faculty.post(remind)).status).toBe(403);
    expect((await instB.post(remind)).status).toBe(404);
    const r1 = await instA.post(remind);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body).toEqual({ students: 2, reminders: [expect.objectContaining({ students: 2, sentBy: 'instadmin-a' })] });
    expect(JSON.stringify(r1.body)).not.toMatch(/Asha|Bala|Chitra|enrolment/i);
    const told = await owner(async (c) =>
      (await c.query(`select n.user_id from ntf.notifications n where n.kind = 'feedback.reminder' and n.link = $1`, [`/portal/feedback/${ids.sent}`])).rows,
    );
    expect(told).toHaveLength(2);
    expect((await students.s1.get('/me/notifications')).body.data.find((n: { kind: string }) => n.kind === 'feedback.reminder')).toMatchObject({
      title: 'Reminder: feedback COM101 end of term',
    });
    expect((await students.s3.get('/me/notifications')).body.data.some((n: { kind: string }) => n.kind === 'feedback.reminder')).toBe(false);
    // Once a day at most.
    expect((await instA.post(remind)).body.detail).toMatch(/less than a day ago/);
    expect((await instA.get(`/feedback/instances/${ids.sent}`)).body).toMatchObject({ canRemind: true, reminders: [{ students: 2 }] });
    expect((await faculty.get(`/feedback/instances/${ids.sent}`)).body.canRemind).toBe(false);
    // A day later, the next reminder goes as its own notice.
    await owner((c) => c.query(`update fbk.reminders set created_at = created_at - interval '25 hours' where instance_id = $1`, [ids.sent]));
    expect((await instA.post(remind)).body.students).toBe(2);
    expect((await owner((c) => c.query(`select count(*)::int as n from ntf.notifications where kind = 'feedback.reminder' and link = $1`, [`/portal/feedback/${ids.sent}`]))).rows[0].n).toBe(4);

    // Closing it early stops further answers.
    const cur = await instA.get(`/feedback/instances/${ids.sent}`);
    expect((await instA.patch(`/feedback/instances/${ids.sent}`, { closesAt: at(-0.5) }, cur.body.version)).status).toBe(200);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/feedback/${ids.sent}`, { answers: { S1: 1, S2: 'no' } })).body.detail).toMatch(/closed/);
    await owner((c) => c.query(`delete from fbk.reminders where instance_id = $1`, [ids.sent]));
    expect((await instA.post(`/feedback/instances/${ids.sent}/remind`)).body.detail).toMatch(/has closed/);
  });

  it('reminds students automatically before feedback closes, if asked to', async () => {
    const remindDue = () => t.app.get(FeedbackService).remindDue();
    const base = { formId: ids.subjectForm, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id, title: 'COM101 mid-term check', opensAt: at(-1) };
    expect((await instA.post('/feedback/instances', { ...base, closesAt: at(48), remindHours: 200 })).status).toBe(422);
    const later = await instA.post('/feedback/instances', { ...base, closesAt: at(48), remindHours: 2 });
    expect(later.body).toMatchObject({ remindHours: 2 });
    const soon = await instA.post('/feedback/instances', { ...base, title: 'COM101 quick check', closesAt: at(1), remindHours: 2 });
    expect(soon.status, JSON.stringify(soon.body)).toBe(201);
    await remindDue();
    await remindDue();
    expect((await instA.get(`/feedback/instances/${later.body.id}`)).body.reminders).toEqual([]);
    const detail = (await instA.get(`/feedback/instances/${soon.body.id}`)).body;
    expect(detail.reminders).toEqual([expect.objectContaining({ students: 3, automatic: true, sentBy: null })]);
    const told = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ntf.notifications where kind = 'feedback.reminder' and link = $1`, [`/portal/feedback/${soon.body.id}`])).rows[0].n,
    );
    expect(told).toBe(3);
    // The office cannot add another within the day.
    expect((await instA.post(`/feedback/instances/${soon.body.id}/remind`)).body.detail).toMatch(/less than a day ago/);
  });

  it('changes a published form only through a new version; sent feedback keeps its version', async () => {
    const nv = await instA.post(`/feedback/forms/${ids.form}/versions`);
    expect(nv.status, JSON.stringify(nv.body)).toBe(201);
    expect((await instA.post(`/feedback/forms/${ids.form}/versions`)).status).toBe(409);
    const v2 = nv.body.versions[0];
    expect(v2).toMatchObject({ versionNo: 2, status: 'draft' });
    const saved = await instA.patch(`/feedback/versions/${v2.id}`, { questions: v2.questions.slice(0, 8) }, v2.version);
    await instA.postIf(`/feedback/versions/${v2.id}/publish`, saved.body.versions[0].version);
    const f = await instA.get(`/feedback/forms/${ids.form}`);
    expect(f.body.publishedVersion).toBe(2);
    expect(f.body.versions.map((v: { versionNo: number; status: string }) => `${v.versionNo} ${v.status}`)).toEqual(['2 published', '1 retired']);
    expect((await instA.get(`/feedback/instances/${ids.inst}`)).body.versionNo).toBe(1);

    // Once answered in confidence, a form stays confidential.
    expect((await instA.patch(`/feedback/forms/${ids.form}`, { confidential: false }, f.body.version)).status).toBe(409);
  });

  it('shows a question only when an earlier answer calls for it', async () => {
    const form = await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'LIB', name: 'Library survey', kind: 'institutional' });
    expect(form.status, JSON.stringify(form.body)).toBe(201);
    const v = (await instA.get(`/feedback/forms/${form.body.id}`)).body.versions[0];
    const base = [
      { code: 'USE', text: 'Do you use the library?', type: 'yesno', mandatory: true },
      { code: 'HOW', text: 'What do you use it for?', type: 'multi', mandatory: true, options: ['Reading', 'Borrowing', 'Internet'], showIf: { code: 'USE', answers: ['yes'] } },
      { code: 'WHY', text: 'Why not?', type: 'long', mandatory: true, showIf: { code: 'USE', answers: ['no'] } },
      { code: 'NET', text: 'How good is the internet there?', type: 'rating', mandatory: true, scale: [{ value: 1, label: 'Poor' }, { value: 2, label: 'Fair' }, { value: 3, label: 'Good' }], showIf: { code: 'HOW', answers: ['Internet'] } },
      { code: 'FIX', text: 'What would improve it?', type: 'short', mandatory: false, showIf: { code: 'NET', answers: [1, 2] } },
    ];
    const save = (questions: unknown[]) => instA.patch(`/feedback/versions/${v.id}`, { questions }, v.version);
    // A condition is on an earlier question with fixed answers, naming answers it offers.
    for (const bad of [
      [{ ...base[1], showIf: { code: 'WHY', answers: ['yes'] } }, base[0], base[2]],
      [base[0], { ...base[2], showIf: undefined }, { ...base[1], showIf: { code: 'WHY', answers: ['x'] } }],
      [base[0], { ...base[1], showIf: { code: 'USE', answers: ['maybe'] } }],
      [base[0], { ...base[1], showIf: { code: 'USE', answers: ['yes', 'yes'] } }],
      [base[0], base[1], { ...base[3], showIf: { code: 'HOW', answers: ['Films'] } }],
      [base[0], base[1], base[3], { ...base[4], showIf: { code: 'NET', answers: ['Poor'] } }],
      [base[0], { ...base[1], showIf: { code: 'NOPE', answers: ['yes'] } }],
    ]) {
      expect((await save(bad)).status, JSON.stringify(bad.map((q) => q.code))).toBe(422);
    }
    const saved = await save(base);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.versions[0].questions[1].showIf).toEqual({ code: 'USE', answers: ['yes'] });
    await instA.postIf(`/feedback/versions/${v.id}/publish`, saved.body.versions[0].version);
    const sent = await instA.post('/feedback/instances', { formId: form.body.id, batchId: ids.batch, title: 'Library survey 2026', opensAt: at(-1), closesAt: at(48) });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const answer = (k: 's1' | 's2' | 's3', answers: Record<string, unknown>) => students[k].post(`/me/enrolments/${ids[k]}/feedback/${sent.body.id}`, { answers });

    // A shown question that is required must be answered; a hidden one may not be, even if required.
    expect((await answer('s1', { USE: 'yes' })).status).toBe(422);
    expect((await answer('s1', { USE: 'yes', HOW: ['Reading'], WHY: 'Too far' })).body.detail).toMatch(/not shown/);
    expect((await answer('s1', { USE: 'yes', HOW: ['Reading'], NET: 3 })).body.detail).toMatch(/not shown/);
    expect((await answer('s1', { USE: 'yes', HOW: ['Reading', 'Internet'] })).status).toBe(422);
    // Asha uses it for the internet and finds it fair: she sees the follow-up too, which she may leave blank.
    expect((await answer('s1', { USE: 'yes', HOW: ['Reading', 'Internet'], NET: 2, FIX: 'More bandwidth' })).status).toBe(200);
    // Bala does not use it: only the reason is asked, and a later question depending on a hidden one is hidden too.
    expect((await answer('s2', { USE: 'no', WHY: 'I study at home', FIX: 'Longer hours' })).body.detail).toMatch(/not shown/);
    expect((await answer('s2', { USE: 'no', WHY: 'I study at home' })).status).toBe(200);
    // Chitra rates the internet good, so the improvement question is not shown.
    expect((await answer('s3', { USE: 'yes', HOW: ['Internet'], NET: 3, FIX: 'Nothing' })).body.detail).toMatch(/not shown/);
    expect((await answer('s3', { USE: 'yes', HOW: ['Internet'], NET: 3 })).status).toBe(200);

    const counts = await owner(async (c) =>
      Object.fromEntries(
        (await c.query(`select a.question_code as q, count(*)::int as n from fbk.answers a join fbk.responses r on r.id = a.response_id where r.instance_id = $1 group by 1`, [sent.body.id])).rows.map((r) => [r.q, r.n]),
      ),
    );
    expect(counts).toEqual({ USE: 3, HOW: 2, WHY: 1, NET: 2, FIX: 1 });
  });

  it('compares a form’s results term by term, keeping each term anonymous on its own', async () => {
    const form = await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'TRM', name: 'Course experience', kind: 'institutional', minResponses: 2 });
    expect(form.status, JSON.stringify(form.body)).toBe(201);
    const v = (await instA.get(`/feedback/forms/${form.body.id}`)).body.versions[0];
    const scale = [1, 2, 3, 4, 5].map((value) => ({ value, label: String(value) }));
    const saved = await instA.patch(`/feedback/versions/${v.id}`, {
      questions: [
        { code: 'Q1', text: 'How useful was the course?', type: 'rating', mandatory: true, scale },
        { code: 'Q2', text: 'Would you recommend it?', type: 'yesno', mandatory: true },
        { code: 'Q3', text: 'Anything else?', type: 'short', mandatory: false },
      ],
    }, v.version);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await instA.postIf(`/feedback/versions/${v.id}/publish`, saved.body.versions[0].version);
    // Three sends: this term, earlier in the year outside its terms, and before the calendar starts.
    const send = async (title: string, answers: [string, number, string][]) => {
      const sent = await instA.post('/feedback/instances', { formId: form.body.id, batchId: ids.batch, title, opensAt: at(-1), closesAt: at(48) });
      expect(sent.status, JSON.stringify(sent.body)).toBe(201);
      for (const [k, q1, q2] of answers) {
        expect((await students[k].post(`/me/enrolments/${ids[k]}/feedback/${sent.body.id}`, { answers: { Q1: q1, Q2: q2 } })).status).toBe(200);
      }
      return sent.body.id as string;
    };
    await send('This term', [['s1', 4, 'yes'], ['s2', 2, 'no'], ['s3', 3, 'yes']]);
    const earlier = await send('Earlier this year', [['s1', 5, 'yes'], ['s2', 5, 'yes']]);
    const old = await send('Before the calendar', [['s1', 1, 'no']]);
    await owner(async (c) => {
      await c.query(`update fbk.instances set opens_at = now() - interval '150 days', closes_at = now() - interval '149 days' where id = $1`, [earlier]);
      await c.query(`update fbk.instances set opens_at = now() - interval '300 days', closes_at = now() - interval '299 days' where id = $1`, [old]);
    });

    const r = await instA.get(`/feedback/report/terms?formId=${form.body.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.periods).toEqual([
      { label: 'AY-F', from: day(-200), to: day(150), sends: 1, eligible: 3, received: 2, needed: 2, shown: true },
      { label: 'AY-F · Semester 1', from: day(-100), to: day(100), sends: 1, eligible: 3, received: 3, needed: 2, shown: true },
      // One answer is too few to show on its own.
      { label: 'Outside the calendar', from: null, to: null, sends: 1, eligible: 3, received: 1, needed: 2, shown: false },
    ]);
    expect(r.body.questions).toEqual([
      { code: 'Q1', text: 'How useful was the course?', type: 'rating', values: [5, 3, null] },
      { code: 'Q2', text: 'Would you recommend it?', type: 'yesno', values: [100, 66.7, null] },
    ]);
    // Only those who may see the results; another college sees nothing.
    expect((await instB.get(`/feedback/report/terms?formId=${form.body.id}`)).body).toEqual({ periods: [], questions: [] });
    expect((await students.s1.get(`/feedback/report/terms?formId=${form.body.id}`)).status).toBe(403);
    expect((await instA.get('/feedback/report/terms')).status).toBe(422);
  });

  it('audits forms, versions, settings, sent feedback and moderation', async () => {
    const rows = await owner(async (c) =>
      (await c.query(`select distinct entity_type || ' ' || action as k from ops.audit_logs where entity_type like 'fbk.%' and group_id = $1`, [w.groups.g1])).rows.map((r) => r.k),
    );
    expect(rows).toEqual(
      expect.arrayContaining(['fbk.forms insert', 'fbk.versions insert', 'fbk.versions update', 'fbk.settings insert', 'fbk.instances insert', 'fbk.answers update']),
    );
  });
});
