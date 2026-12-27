import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { makePng } from './png';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let asha: Client;
let ids: Record<string, string>;
let studentId: string;
let enrolmentNo: string;

const pdf = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  ids = await seedClass(t, w);
  const email = `asha.idc.${w.suffix.toLowerCase()}@student.test`;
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

describe('student identity cards', () => {
  it('prints a card for a student and for a whole batch, inside the institution only', async () => {
    const one = await pdf(instA, `/enrolments/${ids.Asha}/identity-card`);
    expect(one.status).toBe(200);
    expect(one.headers['content-type']).toBe('application/pdf');
    expect(one.headers['content-disposition']).toContain(`identity-card-${enrolmentNo.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf`);
    const text = (one.body as Buffer).toString('latin1');
    expect(text).toContain('Student identity card');
    expect(text).toContain(enrolmentNo);
    expect(text).not.toContain('/Im1 Do');
    const enrolled = (await owner((c) => c.query("select count(*)::int as n from stu.enrolments where batch_id = (select batch_id from stu.enrolments where id = $1) and status in ('admitted', 'active')", [ids.Asha]))).rows[0].n;
    const batchId = (await owner((c) => c.query('select batch_id from stu.enrolments where id = $1', [ids.Asha]))).rows[0].batch_id;
    const all = await pdf(instA, `/batches/${batchId}/identity-cards`);
    expect(all.status).toBe(200);
    expect(pages(all.body as Buffer)).toBe(enrolled);
    expect((await pdf(instB, `/enrolments/${ids.Asha}/identity-card`)).status).toBe(404);
    expect((await pdf(instB, `/batches/${batchId}/identity-cards`)).status).toBe(404);
    expect((await pdf(asha, `/enrolments/${ids.Asha}/identity-card`)).status).toBe(403);
  });

  it('carries a check code that shows whether the student is still enrolled, and the verified photo', async () => {
    const code = (await owner((c) => c.query('select card_code from stu.enrolments where id = $1', [ids.Asha]))).rows[0].card_code as string;
    expect(code).toMatch(/^[0-9A-F]{12}$/);
    const mine = await pdf(asha, `/me/enrolments/${ids.Asha}/identity-card`);
    expect(mine.status).toBe(200);
    expect((mine.body as Buffer).toString('latin1')).toContain(`Check code ${code}`);
    expect((await pdf(asha, `/me/enrolments/${ids.Bala}/identity-card`)).status).toBe(404);

    const ok = await check(enrolmentNo.toLowerCase(), code.toLowerCase());
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ kind: 'identity card', number: enrolmentNo, title: 'Student identity card', issuedTo: expect.stringContaining('Asha'), cancelled: false, details: { Status: 'Enrolled' } });
    expect((await check(enrolmentNo, '000000000000')).status).toBe(404);

    // The college's verified photo is printed once accepted.
    const ty = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'photo', label: 'Photograph', photo: true });
    expect(ty.status, JSON.stringify(ty.body)).toBe(201);
    const up = await instA.agent
      .post(`/api/v1/students/${studentId}/documents?typeId=${ty.body.id}`)
      .set('X-CSRF-Token', instA.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'asha.png')
      .send(makePng(6, 8, 2, [0, 2]));
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const doc = up.body.data[0].documents.find((d: { typeCode: string }) => d.typeCode === 'photo').file;
    expect(((await pdf(asha, `/me/enrolments/${ids.Asha}/identity-card`)).body as Buffer).toString('latin1')).not.toContain('/Im1 Do');
    expect((await instA.postIf(`/student-documents/${doc.id}/accept`, doc.version, {})).status).toBe(200);
    const withPhoto = ((await pdf(asha, `/me/enrolments/${ids.Asha}/identity-card`)).body as Buffer).toString('latin1');
    expect(withPhoto).toContain('/Im1 Do');
    expect(withPhoto).toContain('/Subtype /Image /Width 6 /Height 8');

    // A student who leaves: the card checks as no longer valid, and the portal stops offering one.
    await owner(async (c) => {
      await c.query('begin');
      await c.query("select set_config('app.reason', 'Left the college', true)");
      await c.query("update stu.enrolments set status = 'withdrawn' where id = $1", [ids.Asha]);
      await c.query('commit');
    });
    expect((await check(enrolmentNo, code)).body).toMatchObject({ cancelled: true, details: { Status: 'Withdrawn' } });
    expect((await pdf(asha, `/me/enrolments/${ids.Asha}/identity-card`)).status).toBe(404);
    expect((await pdf(instA, `/enrolments/${ids.Asha}/identity-card`)).status).toBe(404);
    const logged = (await owner((c) => c.query("select count(*)::int as n from ops.audit_logs where action = 'stu.identity_cards_printed' and entity_id = $1", [ids.Asha]))).rows[0].n;
    expect(logged).toBeGreaterThanOrEqual(3);
  });
});
