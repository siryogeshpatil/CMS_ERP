import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AssignmentsService } from '../src/asg/assignments.service';
import { cleanName, detect } from '../src/files/detect';
import { FileStore } from '../src/files/file-store';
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
const emailOf = (k: string) => `${k}.asg.${w.suffix}@example.test`.toLowerCase();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

function upload(c: Client, enrolment: string, assignment: string, body: Buffer, name: string) {
  return c.agent
    .post(`/api/v1/me/enrolments/${enrolment}/assignments/${assignment}/files`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .send(body);
}

function base(overrides: Record<string, unknown> = {}) {
  return {
    teachingAssignmentId: ids.ta,
    title: 'Journal entries practice',
    instructions: 'Record the five transactions given in class.',
    maxMarks: 10,
    opensAt: at(-1),
    dueAt: at(48),
    allowText: true,
    maxFiles: 2,
    maxFileMb: 1,
    fileKinds: ['pdf'],
    ...overrides,
  };
}

async function publish(c: Client, id: string) {
  const cur = await c.get(`/assignments/${id}`);
  return c.postIf(`/assignments/${id}/publish`, cur.body.version);
}

/** College A: BCOM, COM101 in semester 1, a batch, a term around today, two students with portal access. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University Q') returning id`, [`UQ${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RQ', name: 'Regulation Q' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const subject = (
    await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 })
  ).body.id;
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: subject });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  const year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-Q', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: year, programmeVersionId: pv.body.id, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  ids.ta = (await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: subject, facultyUserId: w.users.facultyA.id })).body.id;

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala']] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: ids.batch, admittedOn: day(-90) });
    expect(e.status, k).toBe(201);
    ids[k] = e.body.id;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    expect(g.status, k).toBe(200);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
    ids[`${k}User`] = g.body.userId;
  }
});
afterAll(() => t.close());

describe('file checks', () => {
  it('goes by the bytes, not the name', () => {
    expect(detect(PDF)).toMatchObject({ kind: 'pdf' });
    expect(detect(PNG)).toMatchObject({ kind: 'png' });
    expect(detect(Buffer.from('plain answer\n'))).toMatchObject({ kind: 'txt' });
    expect(detect(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]))).toBeNull(); // a Windows program
    expect(cleanName(encodeURIComponent('../../etc/passwd'), 'txt')).toBe('passwd');
    expect(cleanName(undefined, 'pdf')).toBe('file.pdf');
  });
});

describe('setting assignments', () => {
  it('lets the class teacher set a draft, and checks the times and file rules', async () => {
    expect((await faculty.post('/assignments', base({ dueAt: at(-2) }))).status).toBe(422);
    expect((await faculty.post('/assignments', base({ fileKinds: [] }))).status).toBe(422);
    expect((await faculty.post('/assignments', base({ allowText: false, maxFiles: 0 }))).status).toBe(422);
    expect((await faculty.post('/assignments', base({ maxMarks: 10.125 }))).status).toBe(422);
    expect((await faculty.post('/assignments', base({ fileKinds: ['exe'] }))).status).toBe(422);

    const a = await faculty.post('/assignments', base());
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: 'draft', subjectCode: 'COM101', batchCode: 'BCOM-26', maxMarks: '10.00', onRoll: 2, submitted: 0 });
    ids.a1 = a.body.id;
  });

  it('keeps other teachers, other colleges and students out', async () => {
    // The head of department can see it but cannot change another teacher's assignment.
    expect((await hod.get(`/assignments/${ids.a1}`)).status).toBe(200);
    const cur = await hod.get(`/assignments/${ids.a1}`);
    expect((await hod.patch(`/assignments/${ids.a1}`, { title: 'Changed' }, cur.body.version)).status).toBe(403);
    expect((await hod.post('/assignments', base())).status).toBe(403);
    expect((await instB.get(`/assignments/${ids.a1}`)).status).toBe(404);
    expect((await instB.get('/assignments')).body.data.map((r: { id: string }) => r.id)).not.toContain(ids.a1);
    expect((await students.s1.get(`/assignments/${ids.a1}`)).status).toBe(403);
    // A draft is not in the portal.
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/assignments`)).body.data).toEqual([]);
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/assignments/${ids.a1}`)).status).toBe(404);
  });

  it('publishes, after which the rules that students rely on cannot change', async () => {
    expect((await faculty.post(`/assignments/${ids.a1}/publish`)).status).toBe(428);
    const p = await publish(faculty, ids.a1);
    expect(p.status).toBe(200);
    expect(p.body.status).toBe('published');
    expect((await faculty.patch(`/assignments/${ids.a1}`, { maxMarks: 20 }, p.body.version)).status).toBe(409);
    const later = await faculty.patch(`/assignments/${ids.a1}`, { dueAt: at(72) }, p.body.version);
    expect(later.status).toBe(200);
    const list = await students.s1.get(`/me/enrolments/${ids.s1}/assignments`);
    expect(list.body.data).toEqual([expect.objectContaining({ id: ids.a1, title: 'Journal entries practice', submissionStatus: null, teacherName: 'faculty-a' })]);
  });
});

describe('handing work in', () => {
  it('accepts only the allowed file types and sizes', async () => {
    const png = await upload(students.s1, ids.s1, ids.a1, PNG, 'photo.png');
    expect(png.status).toBe(409);
    expect(png.body.detail).toMatch(/only these file types: pdf/);
    const exe = await upload(students.s1, ids.s1, ids.a1, Buffer.from([0x4d, 0x5a, 0x90, 0x00]), 'answer.pdf');
    expect(exe.status).toBe(422);
    const big = await upload(students.s1, ids.s1, ids.a1, Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]), 'big.pdf');
    expect(big.status).toBe(409);
    expect(big.body.detail).toMatch(/at most 1 MB/);
    // Another student's enrolment.
    expect((await upload(students.s2, ids.s1, ids.a1, PDF, 'x.pdf')).status).toBe(404);
  });

  it('hands in text and a file, and replaces them on a second attempt', async () => {
    const f = await upload(students.s1, ids.s1, ids.a1, PDF, 'Asha answer.pdf');
    expect(f.status).toBe(201);
    expect(f.body).toMatchObject({ name: 'Asha answer.pdf', kind: 'pdf', sizeBytes: PDF.length });
    ids.file1 = f.body.id;

    expect((await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a1}/submission`, { body: '  ' })).status).toBe(409);
    const h = await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a1}/submission`, { body: 'Dr Cash 500, Cr Capital 500', fileIds: [ids.file1] });
    expect(h.status).toBe(200);
    expect(h.body.submission).toMatchObject({ attempt: 1, isLate: false, status: 'submitted', marks: null, files: [expect.objectContaining({ name: 'Asha answer.pdf' })] });

    // Bala cannot hand in Asha's file.
    const f2 = await upload(students.s2, ids.s2, ids.a1, PDF, 'Bala.pdf');
    expect((await students.s2.put(`/me/enrolments/${ids.s2}/assignments/${ids.a1}/submission`, { fileIds: [ids.file1] })).status).toBe(404);
    expect((await students.s2.put(`/me/enrolments/${ids.s2}/assignments/${ids.a1}/submission`, { body: 'My answer', fileIds: [f2.body.id] })).status).toBe(200);

    const again = await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a1}/submission`, { body: 'Corrected: Dr Cash 500, Cr Capital 500', fileIds: [] });
    expect(again.body.submission).toMatchObject({ attempt: 2, body: 'Corrected: Dr Cash 500, Cr Capital 500', files: [] });
    // Put the file back for the teacher.
    await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a1}/submission`, { body: 'Corrected: Dr Cash 500, Cr Capital 500', fileIds: [ids.file1] });
  });

  it('lets students download only their own files', async () => {
    const own = await students.s1.agent.get(`/api/v1/me/files/${ids.file1}`).buffer(true);
    expect(own.status).toBe(200);
    expect(own.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''Asha%20answer\.pdf$/);
    expect(Buffer.from(own.body).equals(PDF)).toBe(true);
    expect((await students.s2.get(`/me/files/${ids.file1}`)).status).toBe(404);
  });

  it('marks work late inside the late window, and refuses it after', async () => {
    const late = await faculty.post('/assignments', base({ title: 'Late one', opensAt: at(-72), dueAt: at(-24), lateUntil: at(24), latePenaltyPercent: 12.5, maxFiles: 0, fileKinds: [] }));
    expect(late.status).toBe(201);
    ids.a2 = late.body.id;
    await publish(faculty, ids.a2);
    const h = await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a2}/submission`, { body: 'Late answer' });
    expect(h.body.submission).toMatchObject({ isLate: true });
    // Files are not taken by this assignment.
    expect((await upload(students.s1, ids.s1, ids.a2, PDF, 'x.pdf')).status).toBe(409);

    const shut = await faculty.post('/assignments', base({ title: 'Shut', opensAt: at(-72), dueAt: at(-24) }));
    await publish(faculty, shut.body.id);
    const r = await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${shut.body.id}/submission`, { body: 'Too late' });
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/hand-in time has passed/);
  });
});

describe('marking and returning', () => {
  it('shows the teacher the whole class, with the files', async () => {
    const s = await faculty.get(`/assignments/${ids.a1}/submissions`);
    expect(s.status).toBe(200);
    expect(s.body.data).toHaveLength(2);
    const asha = s.body.data.find((r: { enrolmentId: string }) => r.enrolmentId === ids.s1);
    expect(asha).toMatchObject({ studentName: 'Asha Rao', attempt: 3, status: 'submitted', files: [expect.objectContaining({ id: ids.file1 })] });
    ids.sub1 = asha.submissionId;
    ids.sub1v = String(asha.version);
    const file = await faculty.agent.get(`/api/v1/assignments/${ids.a1}/submissions/${ids.sub1}/files/${ids.file1}`).buffer(true);
    expect(file.status).toBe(200);
    expect(Buffer.from(file.body).equals(PDF)).toBe(true);
    expect((await instB.get(`/assignments/${ids.a1}/submissions/${ids.sub1}/files/${ids.file1}`)).status).toBe(404);
    expect((await instB.get(`/assignments/${ids.a1}/submissions`)).status).toBe(404);
  });

  it('keeps marks hidden until returned, and final after', async () => {
    const over = await faculty.agent
      .put(`/api/v1/assignments/${ids.a1}/submissions/${ids.sub1}/marks`)
      .set('X-CSRF-Token', faculty.csrf).set('If-Match', `"${ids.sub1v}"`).send({ marks: 11 });
    expect(over.status).toBe(409);
    const g = await faculty.agent
      .put(`/api/v1/assignments/${ids.a1}/submissions/${ids.sub1}/marks`)
      .set('X-CSRF-Token', faculty.csrf).set('If-Match', `"${ids.sub1v}"`).send({ marks: 8.5, feedback: 'Good; show the narration.' });
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ status: 'graded', marks: '8.50', finalMarks: '8.50', penaltyPercent: '0.00' });

    // Marked work can no longer be replaced, and the mark is not shown yet.
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${ids.a1}/submission`, { body: 'x' })).status).toBe(409);
    const before = await students.s1.get(`/me/enrolments/${ids.s1}/assignments/${ids.a1}`);
    expect(before.body.submission).toMatchObject({ status: 'graded', marks: null, feedback: null });

    const r = await faculty.post(`/assignments/${ids.a1}/return`, {});
    expect(r.body).toEqual({ returned: 1 });
    const after = await students.s1.get(`/me/enrolments/${ids.s1}/assignments/${ids.a1}`);
    expect(after.body.submission).toMatchObject({ status: 'returned', marks: 8.5, finalMarks: 8.5, feedback: 'Good; show the narration.' });
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/assignments`)).body.data.find((x: { id: string }) => x.id === ids.a1)).toMatchObject({ finalMarks: 8.5 });

    const again = await faculty.agent
      .put(`/api/v1/assignments/${ids.a1}/submissions/${ids.sub1}/marks`)
      .set('X-CSRF-Token', faculty.csrf).set('If-Match', `"${g.body.version + 1}"`).send({ marks: 9 });
    expect(again.status).toBe(409);
  });

  it('applies the late penalty exactly', async () => {
    const s = (await faculty.get(`/assignments/${ids.a2}/submissions`)).body.data.find((r: { enrolmentId: string }) => r.enrolmentId === ids.s1);
    const g = await faculty.agent
      .put(`/api/v1/assignments/${ids.a2}/submissions/${s.submissionId}/marks`)
      .set('X-CSRF-Token', faculty.csrf).set('If-Match', `"${s.version}"`).send({ marks: 8.25 });
    // 8.25 less 12.5% = 7.21875, rounded half up to 7.22.
    expect(g.body).toMatchObject({ marks: '8.25', penaltyPercent: '12.50', finalMarks: '7.22' });
    // The penalty is fixed once late work is marked.
    const cur = await faculty.get(`/assignments/${ids.a2}`);
    expect((await faculty.patch(`/assignments/${ids.a2}`, { latePenaltyPercent: 0 }, cur.body.version)).status).toBe(409);
  });

  it('keeps an audit trail of the work and the marks', async () => {
    const rows = await owner(
      async (c) =>
        (await c.query(`select action, actor_id from ops.audit_logs where entity_type = 'asg.submissions' and entity_id = $1 order by at`, [ids.sub1])).rows,
    );
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.map((r) => r.actor_id)).toContain(w.users.facultyA.id);
  });

  it('closes the assignment to further work', async () => {
    const cur = await faculty.get(`/assignments/${ids.a1}`);
    expect((await faculty.postIf(`/assignments/${ids.a1}/close`, cur.body.version)).body.status).toBe('closed');
    const f = await upload(students.s2, ids.s2, ids.a1, PDF, 'more.pdf');
    expect(f.status).toBe(409);
    expect(f.body.detail).toMatch(/closed/);
  });
});

describe('reminders before the due time', () => {
  const remind = () => t.app.get(AssignmentsService).remindDue();
  const told = (user: string, id: string) =>
    owner(async (c) => (await c.query(`select title, body from ntf.notifications where user_id = $1 and kind = 'assignment.reminder' and link = $2`, [
      user, `/portal/assignments/${id}`,
    ])).rows);

  it('reminds only the students who have not handed in, once for each due time', async () => {
    expect((await faculty.post('/assignments', base({ remindHours: 200 }))).status).toBe(422);
    const a = await faculty.post('/assignments', base({ title: 'Ledger posting', dueAt: at(3), remindHours: 2 }));
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body).toMatchObject({ remindHours: 2, reminders: [] });
    const id = a.body.id as string;
    // A draft is never reminded about, and a published one not before its time.
    await remind();
    await publish(faculty, id);
    await remind();
    expect((await faculty.get(`/assignments/${id}`)).body.reminders).toEqual([]);

    // The teacher brings the due time forward; Asha hands in, Bala has not.
    let cur = (await faculty.get(`/assignments/${id}`)).body;
    expect((await faculty.patch(`/assignments/${id}`, { dueAt: at(1.5) }, cur.version)).status).toBe(200);
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${id}/submission`, { body: 'Posted to the ledger' })).status).toBe(200);
    await remind();
    await remind();
    cur = (await faculty.get(`/assignments/${id}`)).body;
    expect(cur.reminders).toEqual([expect.objectContaining({ students: 1 })]);
    expect(await told(ids.s1User, id)).toEqual([]);
    const bala = await told(ids.s2User, id);
    expect(bala).toHaveLength(1);
    expect(bala[0].title).toBe('Due soon: Ledger posting');
    expect(bala[0].body).toMatch(/you have not handed it in yet$/);

    // Moving the due time again earns one more reminder before the new time.
    expect((await faculty.patch(`/assignments/${id}`, { dueAt: at(1.8) }, cur.version)).status).toBe(200);
    await remind();
    expect((await faculty.get(`/assignments/${id}`)).body.reminders).toHaveLength(2);
    expect(await told(ids.s2User, id)).toHaveLength(2);

    // Turning reminders off stops them; an assignment without one is never reminded about.
    cur = (await faculty.get(`/assignments/${id}`)).body;
    expect((await faculty.patch(`/assignments/${id}`, { remindHours: null, dueAt: at(1.2) }, cur.version)).body.remindHours).toBeNull();
    await remind();
    expect((await faculty.get(`/assignments/${id}`)).body.reminders).toHaveLength(2);
  });
});

describe('files from the teacher', () => {
  const attach = (c: Client, id: string, body: Buffer, name: string) =>
    c.agent
      .post(`/api/v1/assignments/${id}/attachments`)
      .set('X-CSRF-Token', c.csrf)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent(name))
      .send(body);

  it('lets the class teacher attach checked files, which students get once it is published', async () => {
    const a = await faculty.post('/assignments', base({ title: 'Trial balance from the data set' }));
    const id = a.body.id as string;
    expect((await attach(faculty, id, Buffer.from('MZ\x90\x00 not a document'), 'tool.exe')).status).toBe(422);
    expect((await attach(instB, id, PDF, 'sheet.pdf')).status).toBe(404);
    expect((await attach(students.s1, id, PDF, 'sheet.pdf')).status).toBe(403);
    const f = await attach(faculty, id, PDF, 'Question sheet.pdf');
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    expect(f.body).toMatchObject({ name: 'Question sheet.pdf', kind: 'pdf', sizeBytes: PDF.length });
    expect((await faculty.get(`/assignments/${id}`)).body.attachments).toEqual([expect.objectContaining({ id: f.body.id, name: 'Question sheet.pdf' })]);

    // Students see nothing of a draft.
    const mine = `/me/enrolments/${ids.s2}/assignments/${id}`;
    expect((await students.s2.get(mine)).status).toBe(404);
    expect((await students.s2.get(`${mine}/attachments/${f.body.id}`)).status).toBe(404);
    await publish(faculty, id);
    expect((await students.s2.get(mine)).body.attachments).toEqual([{ id: f.body.id, name: 'Question sheet.pdf', kind: 'pdf', sizeBytes: PDF.length }]);
    const dl = await students.s2.agent.get(`/api/v1${mine}/attachments/${f.body.id}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(Buffer.compare(dl.body as Buffer, PDF)).toBe(0);
    // Staff downloads stay with staff; another college sees nothing.
    expect((await hod.get(`/assignments/${id}/attachments/${f.body.id}`)).status).toBe(200);
    expect((await instB.get(`/assignments/${id}/attachments/${f.body.id}`)).status).toBe(404);
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/assignments/${ids.a1}/attachments/${f.body.id}`)).status).toBe(404);

    // Taking it off hides it from students; the change is audited.
    expect((await faculty.del(`/assignments/${id}/attachments/${f.body.id}`)).body.attachments).toEqual([]);
    expect((await students.s2.get(`${mine}/attachments/${f.body.id}`)).status).toBe(404);
    const audit = await owner(async (c) =>
      (await c.query(`select action from ops.audit_logs where entity_type = 'asg.assignment_files' and coalesce(after, before)->>'file_id' = $1 order by at, id`, [f.body.id])).rows,
    );
    expect(audit.map((r) => r.action)).toEqual(['insert', 'delete']);

    // At most ten, and none once closed.
    for (let i = 0; i < 10; i++) expect((await attach(faculty, id, PNG, `figure ${i}.png`)).status).toBe(201);
    expect((await attach(faculty, id, PNG, 'one more.png')).body.detail).toMatch(/at most 10/);
    const cur = await faculty.get(`/assignments/${id}`);
    await faculty.postIf(`/assignments/${id}/close`, cur.body.version);
    expect((await attach(faculty, id, PDF, 'late.pdf')).status).toBe(409);
  });
});

describe('clearing out uploads never handed in', () => {
  const clear = () => t.app.get(AssignmentsService).clearUnsubmitted();
  const stored = (id: string) => owner(async (c) => (await c.query('select storage_key from files.objects where id = $1', [id])).rows[0]?.storage_key as string | undefined);

  it('keeps them while work can still be handed in, then deletes the record and the file, never what was handed in', async () => {
    const a = await faculty.post('/assignments', base({ title: 'Cash book', dueAt: at(5) }));
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const id = a.body.id as string;
    await publish(faculty, id);
    const kept = await upload(students.s1, ids.s1, id, PDF, 'cash book.pdf');
    const dropped = await upload(students.s1, ids.s1, id, PDF, 'first try.pdf');
    const never = await upload(students.s2, ids.s2, id, PDF, 'draft.pdf');
    expect([kept.status, dropped.status, never.status]).toEqual([201, 201, 201]);
    // Asha hands in her first try, then hands in again with the other file only.
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${id}/submission`, { fileIds: [dropped.body.id] })).status).toBe(200);
    expect((await students.s1.put(`/me/enrolments/${ids.s1}/assignments/${id}/submission`, { fileIds: [kept.body.id] })).status).toBe(200);

    // While the assignment still takes work, a loose file may yet be handed in.
    await clear();
    expect(await stored(dropped.body.id)).toBeDefined();
    expect(await stored(never.body.id)).toBeDefined();

    const keys = { dropped: (await stored(dropped.body.id))!, never: (await stored(never.body.id))!, kept: (await stored(kept.body.id))! };
    const cur = await faculty.get(`/assignments/${id}`);
    await faculty.postIf(`/assignments/${id}/close`, cur.body.version);
    expect(await clear()).toBeGreaterThanOrEqual(2);
    expect(await stored(dropped.body.id)).toBeUndefined();
    expect(await stored(never.body.id)).toBeUndefined();
    const store = t.app.get(FileStore);
    await expect(store.read(keys.dropped)).rejects.toThrow();
    await expect(store.read(keys.never)).rejects.toThrow();

    // What was handed in stays, for the teacher and the student.
    expect(await stored(kept.body.id)).toBe(keys.kept);
    expect((await store.read(keys.kept)).equals(PDF)).toBe(true);
    expect((await students.s1.get(`/me/files/${kept.body.id}`)).status).toBe(200);
    expect(await clear()).toBe(0);

    const audit = await owner(async (c) => ({
      deleted: (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'files.objects' and action = 'delete' and entity_id = any($1::uuid[])`, [[dropped.body.id, never.body.id]])).rows[0].n,
      cleared: (await c.query(`select count(*)::int as n from ops.audit_logs where action = 'asg.unsubmitted_uploads_cleared' and entity_id = $1`, [w.institutions.a])).rows[0].n,
    }));
    expect(audit).toEqual({ deleted: 2, cleared: expect.any(Number) });
    expect(audit.cleared).toBeGreaterThanOrEqual(1);
  });
});
