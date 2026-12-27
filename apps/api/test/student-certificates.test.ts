import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let asha: Client;
let ids: Record<string, string>;
let enrolmentNo: string;
let studentId: string;
let template: { id: string; version: number };

const pdf = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
type Cert = { id: string; number: string; title: string; body: string; remarks: string | null; cancelledAt: string | null; cancelReason: string | null };
type Place = { enrolmentId: string; canIssue: boolean; templates: { id: string; title: string }[]; certificates: Cert[] };

const BODY = `This is to certify that {{ name }} (enrolment no. {{enrolment_no}}), born on {{date_of_birth}}, was a student of {{institution}} in {{programme}} from {{admitted_on}}.

Conduct: {{remarks}}`;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  const email = `asha.crt.${w.suffix.toLowerCase()}@student.test`;
  studentId = await owner(async (c) => {
    const e = (await c.query('select student_id, enrolment_no::text from stu.enrolments where id = $1', [ids.Asha])).rows[0];
    enrolmentNo = e.enrolment_no;
    await c.query('update stu.students set email = $2 where id = $1', [e.student_id, email]);
    return e.student_id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token: t.mailer.outbox[sent].data.token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});
afterAll(() => t?.close());

describe('certificates the college issues to students', () => {
  it('lets a college write templates, checking their placeholders', async () => {
    const base = { institutionId: w.institutions.a, code: 'character', title: 'Character certificate', body: BODY, signatory: 'Principal' };
    expect((await instA.post('/certificate-templates', { ...base, body: 'Hello {{nickname}}, all good.' })).status).toBe(422);
    expect((await faculty.post('/certificate-templates', base)).status).toBe(403);
    expect((await instB.post('/certificate-templates', base)).status).toBe(404);
    const r = await instA.post('/certificate-templates', base);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.body).toContain('{{name}}');
    template = r.body;
    expect((await instA.post('/certificate-templates', base)).status).toBe(409);
    const list = await instA.get(`/certificate-templates?institutionId=${w.institutions.a}`);
    expect(list.body.data.map((x: { code: string }) => x.code)).toEqual(['character']);
    expect(list.body.placeholders).toContain('date_of_birth');
    expect((await instB.get(`/certificate-templates?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('issues a certificate filled from the record and frozen, which the student downloads', async () => {
    const year = new Date().getFullYear();
    expect((await faculty.post(`/students/${studentId}/certificates`, { enrolmentId: ids.Asha, templateId: template.id })).status).toBe(403);
    expect((await instB.post(`/students/${studentId}/certificates`, { enrolmentId: ids.Asha, templateId: template.id })).status).toBe(404);
    const r = await instA.post(`/students/${studentId}/certificates`, { enrolmentId: ids.Asha, templateId: template.id, remarks: 'Good' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const place = (r.body.data as Place[])[0];
    expect(place.canIssue).toBe(true);
    const c = place.certificates[0];
    expect(c.number).toMatch(new RegExp(`/CRT/${year}/00001$`));
    expect(c.body).toContain(`(enrolment no. ${enrolmentNo})`);
    expect(c.body).toContain('Conduct: Good');
    expect(c.body).not.toContain('{{');

    // Editing the template later does not change it.
    const p = await instA.patch(`/certificate-templates/${template.id}`, { body: 'Changed text for {{name}}.' }, template.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    template = p.body;
    expect(((await instA.get(`/students/${studentId}/certificates`)).body.data as Place[])[0].certificates[0].body).toContain('Conduct: Good');
    await expect(owner((x) => x.query(`update stu.certificates set body = 'x' where id = $1`, [c.id]))).rejects.toMatchObject({ code: '55000' });
    await expect(owner((x) => x.query('delete from stu.certificates where id = $1', [c.id]))).rejects.toMatchObject({ code: '55000' });

    // The student is told and downloads it; nobody else's portal reaches it.
    const note = (await asha.get('/me/notifications')).body.data.find((n: { kind: string }) => n.kind === 'certificate.issued');
    expect(note).toMatchObject({ title: 'Certificate issued: Character certificate', link: '/portal/certificates' });
    const mine = await asha.get(`/me/enrolments/${ids.Asha}/certificates`);
    expect(mine.body.data).toEqual([expect.objectContaining({ id: c.id, number: c.number, cancelled: false })]);
    const file = await pdf(asha, `/me/enrolments/${ids.Asha}/certificates/${c.id}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    const text = (file.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain(enrolmentNo);
    expect((await asha.get(`/me/enrolments/${ids.Bala}/certificates`)).status).toBe(404);
    expect((await pdf(instA, `/certificates/${c.id}/file`)).status).toBe(200);
    expect((await pdf(instB, `/certificates/${c.id}/file`)).status).toBe(404);
  });

  it('cancels a certificate with a reason; it stays on record but cannot be downloaded', async () => {
    const c = ((await instA.get(`/students/${studentId}/certificates`)).body.data as Place[])[0].certificates[0];
    expect((await instA.post(`/certificates/${c.id}/cancel`, { reason: 'x' })).status).toBe(422);
    expect((await faculty.post(`/certificates/${c.id}/cancel`, { reason: 'Issued in error' })).status).toBe(403);
    const r = await instA.post(`/certificates/${c.id}/cancel`, { reason: 'Issued in error' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.data as Place[])[0].certificates[0]).toMatchObject({ cancelReason: 'Issued in error', cancelledAt: expect.any(String) });
    expect((await instA.post(`/certificates/${c.id}/cancel`, { reason: 'Again please' })).status).toBe(409);
    expect((await pdf(instA, `/certificates/${c.id}/file`)).status).toBe(409);
    expect((await asha.get(`/me/enrolments/${ids.Asha}/certificates`)).body.data[0].cancelled).toBe(true);
    expect((await pdf(asha, `/me/enrolments/${ids.Asha}/certificates/${c.id}/file`)).status).toBe(404);

    // A template no longer in use issues nothing; the next certificate gets the next number.
    const off = await instA.patch(`/certificate-templates/${template.id}`, { active: false }, template.version);
    expect((await instA.post(`/students/${studentId}/certificates`, { enrolmentId: ids.Asha, templateId: template.id })).status).toBe(422);
    await instA.patch(`/certificate-templates/${template.id}`, { active: true }, off.body.version);
    const again = await instA.post(`/students/${studentId}/certificates`, { enrolmentId: ids.Asha, templateId: template.id });
    expect((again.body.data as Place[])[0].certificates[0].number).toMatch(/\/00002$/);
  });
});

describe('checking a certificate online', () => {
  const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });

  it('shows anyone with the number and check code whether it is genuine, and nothing more', async () => {
    const [cancelled, current] = (
      await owner((x) =>
        x.query(`select c.number, c.verify_code as code from stu.certificates c where c.enrolment_id = $1 order by c.created_at`, [ids.Asha]),
      )
    ).rows as { number: string; code: string }[];
    expect(current.code).toMatch(/^[0-9A-F]{12}$/);
    const ok = await check(current.number, current.code.toLowerCase());
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({
      kind: 'certificate', number: current.number, title: 'Character certificate', issuedTo: expect.stringContaining('Asha'),
      institution: expect.any(String), issuedOn: expect.any(String), cancelled: false, cancelledOn: null, superseded: false, details: null,
    });
    expect((await check(cancelled.number, cancelled.code)).body).toMatchObject({ cancelled: true, cancelledOn: expect.any(String) });
    // A wrong code, another certificate's code, or a number alone shows nothing.
    expect((await check(current.number, 'ABCDEF123456')).status).toBe(404);
    expect((await check(current.number, cancelled.code)).status).toBe(404);
    expect((await check(current.number, '')).status).toBe(422);

    // The PDF carries the check code and a link to the check page.
    const file = await pdf(asha, `/me/enrolments/${ids.Asha}/certificates/${(await asha.get(`/me/enrolments/${ids.Asha}/certificates`)).body.data[0].id}/file`);
    const text = (file.body as Buffer).toString('latin1');
    expect(text).toContain(`check code ${current.code}`);
    expect(text).toContain('/verify');
  });
});
