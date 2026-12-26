import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';
import * as S from '../src/stu/documents.service';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let groupAdmin: Client;
let faculty: Client;
let asha: Client;
let ids: Record<string, string>;
const types: Record<string, { id: string; version: number }> = {};
const PASSWORD = 'Student-passphrase-2026';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
type Doc = { code: string; typeCode: string; label: string; required: boolean; file: { id: string; version: number; name: string; status: string; note: string | null; uploadedVia: string } | null };
type Place = { institutionId: string; canManage: boolean; documents: Doc[] };

const send = (c: Client, path: string, body: Buffer, name: string) =>
  c.agent.post(`/api/v1${path}`).set('X-CSRF-Token', c.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', name).send(body);
const docsOf = async (c: Client) => {
  const r = await c.get(`/students/${ids.ashaStudent}/documents`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as Place[];
};
const doc = (place: Place, code: string) => place.documents.find((d) => d.typeCode === code)!;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  ids.ashaStudent = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id);
  const email = `asha.docs.${w.suffix}@example.test`.toLowerCase();
  await owner((c) => c.query('update stu.students set email = $2 where id = $1', [ids.ashaStudent, email]));
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${ids.ashaStudent}/portal-access`);
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token: t.mailer.outbox[sent].data.token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});
afterAll(() => t.close());

describe('document types', () => {
  it('lets each college set the documents it keeps', async () => {
    const tc = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'tc', label: 'Transfer certificate', required: true, studentUpload: false });
    expect(tc.status, JSON.stringify(tc.body)).toBe(201);
    const income = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'income', label: 'Income certificate' });
    expect(income.body).toMatchObject({ required: false, studentUpload: true, active: true });
    const photo = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'photo', label: 'Photograph', required: true });
    for (const [k, r] of [['tc', tc], ['income', income], ['photo', photo]] as const) types[k] = { id: r.body.id, version: r.body.version };
    expect((await instA.post('/document-types', { institutionId: w.institutions.a, code: 'tc', label: 'Again' })).status).toBe(409);
    expect((await instA.post('/document-types', { institutionId: w.institutions.a, code: 'Bad code', label: 'X y' })).status).toBe(422);
    expect((await instA.post('/document-types', { institutionId: w.institutions.b, code: 'tc', label: 'Transfer certificate' })).status).toBe(404);
    expect((await faculty.post('/document-types', { institutionId: w.institutions.a, code: 'x1', label: 'X y' })).status).toBe(403);
    expect((await instB.get(`/document-types?institutionId=${w.institutions.b}`)).body.data).toEqual([]);

    const old = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'gap', label: 'Gap affidavit' });
    const off = await instA.patch(`/document-types/${old.body.id}`, { active: false }, old.body.version);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.active).toBe(false);
    expect((await instA.patch(`/document-types/${old.body.id}`, { label: 'Stale' }, old.body.version)).status).toBe(412);
    types.gap = { id: old.body.id, version: off.body.version };
  });
});

describe('the office', () => {
  it('uploads, verifies and turns down documents, and keeps them from other colleges', async () => {
    const [a] = await docsOf(instA);
    expect(a.institutionId).toBe(w.institutions.a);
    expect(a.canManage).toBe(true);
    expect(a.documents.map((d) => d.typeCode)).toEqual(['photo', 'tc', 'income']); // required first; the retired type is left out
    expect(a.documents.every((d) => d.file === null)).toBe(true);

    expect((await send(instA, `/students/${ids.ashaStudent}/documents?typeId=${types.tc.id}`, Buffer.from('hello'), 'x.txt')).status).toBe(422);
    expect((await send(instA, `/students/${ids.ashaStudent}/documents?typeId=${types.gap.id}`, PDF, 'gap.pdf')).status).toBe(422); // retired
    expect((await send(instB, `/students/${ids.ashaStudent}/documents?typeId=${types.tc.id}`, PDF, 'tc.pdf')).status).toBe(404);
    const up = await send(instA, `/students/${ids.ashaStudent}/documents?typeId=${types.tc.id}`, PDF, 'Asha TC.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const tc = doc(up.body.data[0], 'tc').file!;
    expect(tc).toMatchObject({ name: 'Asha TC.pdf', status: 'uploaded', uploadedVia: 'office' });

    // Another college of the group, the faculty and another group cannot see the documents.
    expect((await instB.get(`/students/${ids.ashaStudent}/documents`)).status).toBe(404);
    expect((await instB.get(`/student-documents/${tc.id}/file`)).status).toBe(404);
    expect((await faculty.get(`/students/${ids.ashaStudent}/documents`)).status).toBe(403);
    expect((await groupAdmin.get(`/students/${ids.ashaStudent}/documents`)).status).toBe(200);

    const file = await instA.agent.get(`/api/v1/student-documents/${tc.id}/file`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(Buffer.from(file.body).equals(PDF)).toBe(true);

    expect((await instA.postIf(`/student-documents/${tc.id}/reject`, tc.version, { note: 'ok' })).status).toBe(422);
    const no = await instA.postIf(`/student-documents/${tc.id}/reject`, tc.version, { note: 'The scan is cut off' });
    expect(no.status, JSON.stringify(no.body)).toBe(200);
    expect(doc(no.body.data[0], 'tc').file).toMatchObject({ status: 'rejected', note: 'The scan is cut off' });

    const again = await send(instA, `/students/${ids.ashaStudent}/documents?typeId=${types.tc.id}`, PNG, 'tc.png');
    const tc2 = doc(again.body.data[0], 'tc').file!;
    expect(tc2).toMatchObject({ name: 'tc.png', status: 'uploaded', note: null });
    expect((await instA.postIf(`/student-documents/${tc.id}/accept`, tc.version + 1, {})).status).toBe(409); // replaced
    const ok = await instA.postIf(`/student-documents/${tc2.id}/accept`, tc2.version, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(doc(ok.body.data[0], 'tc').file!.status).toBe('accepted');
    expect((await send(instA, `/students/${ids.ashaStudent}/documents?typeId=${types.tc.id}`, PDF, 'tc3.pdf')).status).toBe(409); // already verified

    const audit = await owner(async (c) =>
      (await c.query(`select action from ops.audit_logs where entity_type = 'stu.student_documents' and entity_id = $1 order by at`, [tc2.id])).rows,
    );
    expect(audit.map((r) => r.action)).toEqual(['insert', 'update']);
  });

  it('lists the students still missing a required document', async () => {
    const r = await instA.get(`/student-documents/pending?institutionId=${w.institutions.a}`);
    expect(r.status).toBe(200);
    const row = r.body.data.find((x: { studentId: string }) => x.studentId === ids.ashaStudent);
    expect(row.documents).toEqual([{ label: 'Photograph', status: 'missing' }]);
    expect(r.body.data.length).toBeGreaterThan(1); // the rest of the class has neither required document
    expect((await faculty.get(`/student-documents/pending?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instB.get(`/student-documents/pending?institutionId=${w.institutions.a}`)).status).toBe(404);
  });
});

describe('the student', () => {
  it('uploads the documents students may upload and sees the office verify them', async () => {
    const list = (await asha.get(`/me/enrolments/${ids.Asha}/documents`)).body.data as Doc[];
    expect(list.map((d) => d.typeCode)).toEqual(['photo', 'tc', 'income']);
    expect(list.find((d) => d.typeCode === 'tc')!.file!.status).toBe('accepted');

    expect((await send(asha, `/me/enrolments/${ids.Asha}/documents?typeId=${types.tc.id}`, PDF, 'tc.pdf')).status).toBe(403); // the office adds it
    expect((await send(asha, `/me/enrolments/${ids.Bala}/documents?typeId=${types.photo.id}`, PNG, 'me.png')).status).toBe(404); // not hers
    const up = await send(asha, `/me/enrolments/${ids.Asha}/documents?typeId=${types.photo.id}`, PNG, 'me.png');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const photo = (up.body.data as Doc[]).find((d) => d.typeCode === 'photo')!.file!;
    expect(photo).toMatchObject({ status: 'uploaded', uploadedVia: 'student' });
    expect((await asha.agent.get(`/api/v1/me/enrolments/${ids.Asha}/documents/${photo.id}/file`)).status).toBe(200);
    expect((await asha.get(`/students/${ids.ashaStudent}/documents`)).status).toBe(403);

    const [a] = await docsOf(instA);
    const f = doc(a, 'photo').file!;
    expect((await instA.postIf(`/student-documents/${f.id}/accept`, f.version, {})).status).toBe(200);
    const r = await instA.get(`/student-documents/pending?institutionId=${w.institutions.a}`);
    expect(r.body.data.find((x: { studentId: string }) => x.studentId === ids.ashaStudent)).toBeUndefined();
  });
});

describe('documents that expire', () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  type Expiring = Doc & { expires: boolean; file: (Doc['file'] & { validUntil: string | null; expired: boolean; expiresSoon: boolean }) | null };
  const mine = async () => ((await asha.get(`/me/enrolments/${ids.Asha}/documents`)).body.data as Expiring[]).find((d) => d.typeCode === 'domicile')!;

  it('needs a valid-until date to verify one, and shows when it runs out', async () => {
    const ty = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'domicile', label: 'Domicile certificate', expires: true });
    expect(ty.status, JSON.stringify(ty.body)).toBe(201);
    expect(ty.body.expires).toBe(true);
    types.domicile = ty.body;
    const up = await send(asha, `/me/enrolments/${ids.Asha}/documents?typeId=${types.domicile.id}`, PDF, 'domicile.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    let f = (await mine()).file!;
    expect((await instA.postIf(`/student-documents/${f.id}/accept`, f.version, {})).status).toBe(422);
    expect((await instA.postIf(`/student-documents/${f.id}/accept`, f.version, { validUntil: day(-1) })).status).toBe(422);
    const ok = await instA.postIf(`/student-documents/${f.id}/accept`, f.version, { validUntil: day(20) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    f = (await mine()).file!;
    expect(f).toMatchObject({ status: 'accepted', validUntil: day(20), expired: false, expiresSoon: true });
    // Still valid: a new upload is refused, and the date cannot be changed afterwards.
    expect((await send(asha, `/me/enrolments/${ids.Asha}/documents?typeId=${types.domicile.id}`, PDF, 'again.pdf')).status).toBe(409);
    await expect(owner((c) => c.query(`update stu.student_documents set valid_until = $2 where id = $1`, [f.id, day(400)]))).rejects.toMatchObject({ code: '55000' });
    // A type that does not expire keeps no date.
    expect(doc((await docsOf(instA))[0], 'photo').file).toMatchObject({ status: 'accepted' });
  });

  it('counts an expired document as needing a new one, which takes its place', async () => {
    const old = (await mine()).file!;
    await owner(async (c) => {
      await c.query('begin');
      await c.query('alter table stu.student_documents disable trigger check_row');
      await c.query('update stu.student_documents set valid_until = $2 where id = $1', [old.id, day(-3)]);
      await c.query('alter table stu.student_documents enable trigger check_row');
      await c.query('commit');
    });
    expect((await mine()).file).toMatchObject({ expired: true, expiresSoon: false });
    const pending = (await instA.get(`/student-documents/pending?institutionId=${w.institutions.a}`)).body.data.find((x: { studentId: string }) => x.studentId === ids.ashaStudent);
    expect(pending.documents).toContainEqual({ label: 'Domicile certificate', status: 'expired' });

    const up = await send(asha, `/me/enrolments/${ids.Asha}/documents?typeId=${types.domicile.id}`, PDF, 'domicile 2027.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const now = (await mine()).file!;
    expect(now).toMatchObject({ name: 'domicile 2027.pdf', status: 'uploaded', validUntil: null, expired: false });
    expect((await owner((c) => c.query('select status from stu.student_documents where id = $1', [old.id]))).rows[0].status).toBe('replaced');
    expect((await instA.postIf(`/student-documents/${now.id}/accept`, now.version, { validUntil: day(365) })).status).toBe(200);
    expect((await instA.get(`/student-documents/pending?institutionId=${w.institutions.a}`)).body.data.find((x: { studentId: string }) => x.studentId === ids.ashaStudent)).toBeUndefined();
  });
});

describe('reminders before documents expire', () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const remind = (c: Client, inst = w.institutions.a) => c.post(`/student-documents/send-reminders?institutionId=${inst}`);
  const notes = async () => ((await asha.get('/me/notifications')).body.data as { kind: string; title: string; body: string; link: string }[]).filter((n) => n.kind === 'document.expiring');
  const setValid = (n: number) =>
    owner(async (c) => {
      await c.query('begin');
      await c.query('alter table stu.student_documents disable trigger check_row');
      await c.query(`update stu.student_documents d set valid_until = $2 from stu.document_types t
                      where t.id = d.type_id and t.code = 'domicile' and d.student_id = $1 and d.status = 'accepted'`, [ids.ashaStudent, day(n)]);
      await c.query('alter table stu.student_documents enable trigger check_row');
      await c.query('commit');
    });

  it('tells the student once before and once after, only when the type asks for it', async () => {
    const cur = (await instA.get(`/document-types?institutionId=${w.institutions.a}`)).body.data.find((x: { code: string }) => x.code === 'domicile');
    // Valid for a year, and no reminder asked for yet: nothing goes.
    await setValid(10);
    expect((await remind(instA)).body).toEqual({ reminded: 0 });
    const p = await instA.patch(`/document-types/${cur.id}`, { remindDays: 30 }, cur.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.remindDays).toBe(30);
    expect((await instA.patch(`/document-types/${cur.id}`, { remindDays: 0 }, p.body.version)).status).toBe(422);

    // Others cannot send this college's reminders.
    expect((await faculty.post(`/student-documents/send-reminders?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await remind(instB)).status).toBe(404);
    expect((await notes()).length).toBe(0);

    const r = await remind(instA);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ reminded: 1 });
    expect((await remind(instA)).body).toEqual({ reminded: 0 });
    let n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ title: 'Expires soon: Domicile certificate', link: '/portal/documents' });
    expect(n[0].body).toContain('Upload a current one in Documents on the portal.');

    await setValid(-1);
    expect((await remind(instA)).body).toEqual({ reminded: 1 });
    expect((await remind(instA)).body).toEqual({ reminded: 0 });
    n = await notes();
    expect(n.map((x) => x.title)).toContain('Expired: Domicile certificate');
    // The hourly run finds nothing more to send either.
    expect(await t.app.get(S.StudentDocumentsService).remindDue()).toBe(0);
  });
});
