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
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.ntf.${w.suffix}@example.test`.toLowerCase();
const kinds = async (c: Client) => (await c.get('/me/notifications?limit=200')).body.data.map((n: { kind: string; title: string }) => `${n.kind}: ${n.title}`);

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
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University N') returning id`, [`UN${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RN', name: 'Regulation N' });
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
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-N', startDate: day(-200), endDate: day(150) })).body.id;
  const term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  ids.teaching = (await instA.post('/teaching-assignments', { termId: term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id })).body.id;
  await instA.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 240, warningMarginPercent: 5 });
  for (const [code, label, kind] of [['P', 'Present', 'present'], ['A', 'Absent', 'absent']] as const) {
    ids[code] = (await groupAdmin.post('/attendance-status-codes', { groupId: w.groups.g1, code, label, kind })).body.id;
  }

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

describe('notifications from the modules', () => {
  it('tells the class when an assignment is set, and a student when their work is returned', async () => {
    const created = await faculty.post('/assignments', {
      teachingAssignmentId: ids.teaching, title: 'Journal entries practice', instructions: 'Record the five transactions.', maxMarks: 10,
      opensAt: at(-1), dueAt: at(48), allowText: true, maxFiles: 0, maxFileMb: 1, fileKinds: [],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    ids.asg = created.body.id;
    expect((await faculty.postIf(`/assignments/${ids.asg}/publish`, created.body.version)).status).toBe(200);
    for (const k of ['s1', 's2']) expect(await kinds(students[k])).toContain('assignment.published: New assignment: Journal entries practice');
    const n = (await students.s1.get('/me/notifications')).body.data[0];
    expect(n).toMatchObject({ link: `/portal/assignments/${ids.asg}`, readAt: null });
    expect(n.body).toMatch(/^COM101 · due \d\d \w{3} \d{4}, \d\d:\d\d$/);
    // Staff get nothing for it.
    expect(await kinds(faculty)).toEqual([]);
  });

  it('tells a student when feedback opens for them', async () => {
    const f = await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'END', name: 'End of term', kind: 'subject' });
    const v = f.body.versions[0];
    const saved = await instA.patch(`/feedback/versions/${v.id}`, { questions: [{ code: 'Q1', text: 'Useful?', type: 'yesno', mandatory: true }] }, v.version);
    await instA.postIf(`/feedback/versions/${v.id}/publish`, saved.body.versions[0].version);
    const sent = await instA.post('/feedback/instances', { formId: f.body.id, batchId: ids.batch, title: 'COM101 end of term', opensAt: at(-1), closesAt: at(24) });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(await kinds(students.s2)).toContain('feedback.open: Feedback: COM101 end of term');
  });
});

describe('the inbox', () => {
  it('counts unread, marks one or all read, and only ever shows your own', async () => {
    expect((await students.s1.get('/me/notifications/count')).body).toEqual({ unread: 2 });
    const mine = (await students.s1.get('/me/notifications')).body.data;
    const theirs = (await students.s2.get('/me/notifications')).body.data;
    expect(mine.map((n: { id: string }) => n.id)).not.toContain(theirs[0].id);
    expect((await students.s1.post(`/me/notifications/${theirs[0].id}/read`)).status).toBe(404);
    expect((await students.s1.post(`/me/notifications/${mine[0].id}/read`)).status).toBe(204);
    expect((await students.s1.get('/me/notifications/count')).body).toEqual({ unread: 1 });
    expect((await students.s1.get('/me/notifications?unread=true')).body.data).toHaveLength(1);
    expect((await students.s1.post('/me/notifications/read-all')).status).toBe(204);
    expect((await students.s1.get('/me/notifications/count')).body).toEqual({ unread: 0 });
    expect((await students.s2.get('/me/notifications/count')).body).toEqual({ unread: 2 });
    const paged = await students.s2.get('/me/notifications?limit=1');
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.nextCursor).toBeTruthy();
    const next = await students.s2.get(`/me/notifications?limit=1&cursor=${paged.body.nextCursor}`);
    expect(next.body.data[0].id).not.toBe(paged.body.data[0].id);
  });
});

describe('announcements', () => {
  it('sends a draft to the students of one batch when published, and takes it back when withdrawn', async () => {
    expect((await faculty.post('/announcements', { institutionId: w.institutions.a, title: 'Holiday', body: 'x', audience: 'students' })).status).toBe(403);
    expect((await instA.post('/announcements', { institutionId: w.institutions.a, title: 'Holiday', body: 'x', audience: 'staff', batchId: ids.batch })).status).toBe(422);
    const d = await instA.post('/announcements', {
      institutionId: w.institutions.a, title: 'Practical exam schedule', body: 'Practicals start on Monday at 10:00 in Lab 2.', audience: 'students', batchId: ids.batch,
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body).toMatchObject({ status: 'draft', recipients: null, batchCode: 'BCOM-26' });
    expect(await kinds(students.s1)).not.toContain('announcement: Practical exam schedule');
    const edited = await instA.patch(`/announcements/${d.body.id}`, { body: 'Practicals start on Tuesday at 10:00 in Lab 2.' }, d.body.version);
    expect(edited.status).toBe(200);
    // Editing the message alone keeps the batch it is addressed to.
    expect(edited.body).toMatchObject({ batchId: ids.batch, batchCode: 'BCOM-26' });
    expect((await instB.get(`/announcements/${d.body.id}`)).status).toBe(404);

    const pub = await instA.postIf(`/announcements/${d.body.id}/publish`, edited.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body).toMatchObject({ status: 'published', recipients: 2, readCount: 0 });
    const n = (await students.s1.get('/me/notifications')).body.data[0];
    expect(n).toMatchObject({ kind: 'announcement', title: 'Practical exam schedule', body: 'Practicals start on Tuesday at 10:00 in Lab 2.' });
    expect(await kinds(faculty)).toEqual([]);
    await students.s1.post(`/me/notifications/${n.id}/read`);
    expect((await instA.get(`/announcements/${d.body.id}`)).body.readCount).toBe(1);

    expect((await instA.patch(`/announcements/${d.body.id}`, { title: 'Changed' }, pub.body.version)).status).toBe(409);
    expect((await instA.del(`/announcements/${d.body.id}`, pub.body.version)).status).toBe(409);
    const wd = await instA.postIf(`/announcements/${d.body.id}/withdraw`, pub.body.version);
    expect(wd.body.status).toBe('withdrawn');
    expect(await kinds(students.s2)).not.toContain('announcement: Practical exam schedule');
  });

  it('sends a staff announcement to everyone with a role in the college, not to students or other colleges', async () => {
    const d = await instA.post('/announcements', { institutionId: w.institutions.a, title: 'Staff meeting', body: 'Friday at 16:00 in the board room.', audience: 'staff' });
    const pub = await instA.postIf(`/announcements/${d.body.id}/publish`, d.body.version);
    expect(pub.body.status).toBe('published');
    for (const c of [faculty, hod, instA, groupAdmin]) expect(await kinds(c)).toContain('announcement: Staff meeting');
    expect(await kinds(instB)).not.toContain('announcement: Staff meeting');
    expect(await kinds(students.s1)).not.toContain('announcement: Staff meeting');
    expect((await instB.get('/announcements')).body.data).toEqual([]);

    const draft = await instA.post('/announcements', { institutionId: w.institutions.a, title: 'Not yet', body: 'x', audience: 'everyone' });
    expect((await instA.del(`/announcements/${draft.body.id}`, draft.body.version)).status).toBe(204);
  });

  it('audits announcements', async () => {
    const rows = await owner(async (c) =>
      (await c.query(`select distinct action from ops.audit_logs where entity_type = 'ntf.announcements' and group_id = $1`, [w.groups.g1])).rows.map((r) => r.action),
    );
    expect(rows.sort()).toEqual(['delete', 'insert', 'update']);
  });
});

describe('files with an announcement', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
  const send = (c: Client, id: string, body: Buffer, name: string) =>
    c.agent
      .post(`/api/v1/announcements/${id}/files`)
      .set('X-CSRF-Token', c.csrf)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent(name))
      .send(body);
  const bytes = (c: Client, url: string) =>
    c.agent.get(`/api/v1${url}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('attaches files to a draft, shows them to those it reached, and to nobody else', async () => {
    const d = await instA.post('/announcements', { institutionId: w.institutions.a, title: 'Exam form', body: 'Fill in the attached form by Friday.', audience: 'students', batchId: ids.batch });
    expect((await send(faculty, d.body.id, PDF, 'form.pdf')).status).toBe(403);
    expect((await send(instB, d.body.id, PDF, 'form.pdf')).status).toBe(404);
    expect((await send(instA, d.body.id, Buffer.from('MZ\x90\x00 not a document'), 'tool.exe')).status).toBe(422);
    const one = await send(instA, d.body.id, PDF, 'Exam form 2026.pdf');
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.files).toEqual([expect.objectContaining({ name: 'Exam form 2026.pdf', kind: 'pdf' })]);
    const extra = await send(instA, d.body.id, PDF, 'Old form.pdf');
    const extraId = extra.body.files.find((f: { name: string }) => f.name === 'Old form.pdf').id;
    const removed = await instA.del(`/announcements/${d.body.id}/files/${extraId}`);
    expect(removed.status).toBe(200);
    expect(removed.body.files.map((f: { name: string }) => f.name)).toEqual(['Exam form 2026.pdf']);
    for (let i = 0; i < 4; i++) expect((await send(instA, d.body.id, PDF, `Page ${i}.pdf`)).status).toBe(200);
    const sixth = await send(instA, d.body.id, PDF, 'Too many.pdf');
    expect(sixth.status).toBe(409);
    expect(sixth.body.detail).toContain('at most 5 files');
    const cur = await instA.get(`/announcements/${d.body.id}`);
    for (const f of cur.body.files.filter((x: { name: string }) => x.name.startsWith('Page'))) await instA.del(`/announcements/${d.body.id}/files/${f.id}`);
    const fileId = cur.body.files[0].id;
    expect((await bytes(instA, `/announcements/${d.body.id}/files/${fileId}`)).body.toString('latin1').startsWith('%PDF')).toBe(true);

    const pub = await instA.postIf(`/announcements/${d.body.id}/publish`, (await instA.get(`/announcements/${d.body.id}`)).body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect((await send(instA, d.body.id, PDF, 'Late.pdf')).status).toBe(409);
    expect((await instA.del(`/announcements/${d.body.id}/files/${fileId}`)).status).toBe(409);

    const n = (await students.s1.get('/me/notifications')).body.data.find((x: { title: string }) => x.title === 'Exam form');
    expect(n.files).toEqual([expect.objectContaining({ id: fileId, name: 'Exam form 2026.pdf' })]);
    expect(n.body).toContain('1 file is attached');
    const got = await bytes(students.s1, `/me/notifications/${n.id}/files/${fileId}`);
    expect(got.status).toBe(200);
    expect(got.headers['content-disposition']).toContain('Exam%20form%202026.pdf');
    // Another student's notice, or a staff member who was not sent it, cannot reach the file.
    expect((await students.s2.get(`/me/notifications/${n.id}/files/${fileId}`)).status).toBe(404);
    expect((await faculty.get(`/me/notifications/${n.id}/files/${fileId}`)).status).toBe(404);
    // Other notices never carry files.
    expect((await students.s1.get('/me/notifications')).body.data.filter((x: { kind: string; files?: unknown }) => x.kind !== 'announcement' && x.files)).toEqual([]);

    await instA.postIf(`/announcements/${d.body.id}/withdraw`, pub.body.version);
    expect((await students.s1.get(`/me/notifications/${n.id}/files/${fileId}`)).status).toBe(404);
  });

  it('deletes the files with a draft', async () => {
    const d = await instA.post('/announcements', { institutionId: w.institutions.a, title: 'Draft with a file', body: 'x', audience: 'staff' });
    await send(instA, d.body.id, PDF, 'note.pdf');
    expect((await instA.del(`/announcements/${d.body.id}`, d.body.version)).status).toBe(204);
    expect((await owner((c) => c.query('select count(*)::int as n from ntf.announcement_files where announcement_id = $1', [d.body.id]))).rows[0].n).toBe(0);
  });
});
