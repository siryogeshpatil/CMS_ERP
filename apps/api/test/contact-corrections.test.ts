import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let asha: Client;
let ids: Record<string, string>;
let studentId: string;
let motherId: string;

type Contact = {
  mobile: string | null;
  email: string | null;
  guardians: { id: string; relation: string; name: string; mobile: string | null; email: string | null }[];
  pending: { requestId: string; changes: { label: string; from: string | null; to: string | null }[] } | null;
  privacyReady: boolean;
};
const contact = async () => (await asha.get(`/me/enrolments/${ids.Asha}/contact`)).body as Contact;
const correct = (body: Record<string, unknown>) => asha.post(`/me/enrolments/${ids.Asha}/contact-corrections`, body);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  ids = await seedClass(t, w);
  const email = `asha.c.${w.suffix.toLowerCase()}@student.test`;
  ({ studentId, motherId } = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id;
    await c.query('update stu.students set email = $2, mobile = $3 where id = $1', [id, email, '9876511111']);
    const g = (
      await c.query(`insert into stu.guardians (group_id, student_id, relation, name, mobile, is_primary) values ($1, $2, 'mother', 'Meena Rao', '9822000001', true) returning id`, [
        w.groups.g1, id,
      ])
    ).rows[0].id;
    return { studentId: id, motherId: g };
  }));
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});

afterAll(() => t?.close());

describe('students correcting their contact details (DPDP right to correction)', () => {
  it('shows the student what the college holds, and needs the privacy contact set first', async () => {
    const c = await contact();
    expect(c).toMatchObject({ mobile: '9876511111', privacyReady: false, pending: null });
    expect(c.guardians).toEqual([expect.objectContaining({ id: motherId, relation: 'mother', mobile: '9822000001', email: null })]);
    expect((await correct({ mobile: '9876522222' })).status).toBe(409);
    const s = await instA.put('/privacy-settings', { institutionId: w.institutions.a, officerName: 'Privacy Officer', officerEmail: 'privacy@a.test', responseDays: 30 });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
  });

  it('turns the proposed changes into a correction request with the exact changes', async () => {
    expect((await correct({ mobile: '12345' })).status).toBe(422);
    expect((await correct({ guardians: [{ id: motherId, email: 'not-an-email' }] })).status).toBe(422);
    expect((await correct({ mobile: '98765 11111' })).status).toBe(422); // the same number, spaced: nothing differs
    // Another student's guardian is not hers to change.
    const other = await owner(async (c) =>
      (await c.query(`insert into stu.guardians (group_id, student_id, relation, name) select s.group_id, e.student_id, 'father', 'Ravi Rao' from stu.enrolments e join stu.students s on s.id = e.student_id where e.id = $1 returning id`, [ids.Bala])).rows[0].id,
    );
    expect((await correct({ guardians: [{ id: other, mobile: '9822000099' }] })).status).toBe(404);

    const r = await correct({ mobile: '+91 98765-22222', email: '', guardians: [{ id: motherId, mobile: '9822000001', email: 'Meena.Rao@Example.test' }], note: 'New phone after moving' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const c = r.body as Contact;
    expect(c.mobile).toBe('9876511111'); // unchanged until the office accepts it
    expect(c.pending?.changes).toEqual([
      { field: 'mobile', guardianId: null, label: 'Your mobile', from: '9876511111', to: '+919876522222' },
      { field: 'email', guardianId: null, label: 'Your email', from: expect.stringContaining('@student.test'), to: null },
      { field: 'email', guardianId: motherId, label: 'Mother (Meena Rao) email', from: null, to: 'meena.rao@example.test' },
    ]);
    // One open correction at a time.
    expect((await correct({ mobile: '9876533333' })).status).toBe(409);

    const q = await instA.get(`/privacy-requests/${c.pending!.requestId}`);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body).toMatchObject({ kind: 'correction', status: 'open' });
    expect(q.body.details).toContain('Your mobile: 9876511111 → +919876522222');
    expect(q.body.details).toContain('New phone after moving');
    expect(q.body.contactChanges).toHaveLength(3);
    expect((await instB.get(`/privacy-requests/${c.pending!.requestId}`)).status).toBe(404);
  });

  it('writes the changes when the request is completed, unless the record changed meanwhile', async () => {
    const id = (await contact()).pending!.requestId;
    // Someone in the office edits the mother's email in the meantime.
    await owner((c) => c.query(`update stu.guardians set email = 'meena@office.test' where id = $1`, [motherId]));
    let q = (await instA.get(`/privacy-requests/${id}`)).body;
    let r = await instA.postIf(`/privacy-requests/${id}/decide`, q.version, { status: 'completed', resolution: 'Updated as asked.' });
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/Mother \(Meena Rao\) email has changed since the student asked/);
    // Nothing was written, not even the parts that still matched.
    expect((await contact()).mobile).toBe('9876511111');

    await owner((c) => c.query(`update stu.guardians set email = null where id = $1`, [motherId]));
    q = (await instA.get(`/privacy-requests/${id}`)).body;
    r = await instA.postIf(`/privacy-requests/${id}/decide`, q.version, { status: 'completed', resolution: 'Updated as asked.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.contactAppliedAt).toBeTruthy();
    const c = await contact();
    expect(c).toMatchObject({ mobile: '+919876522222', email: null, pending: null });
    expect(c.guardians[0].email).toBe('meena.rao@example.test');

    // A declined correction leaves the record as it is.
    const again = await correct({ mobile: '9000000000' });
    const q2 = (await instA.get(`/privacy-requests/${(again.body as Contact).pending!.requestId}`)).body;
    expect((await instA.postIf(`/privacy-requests/${q2.id}/decide`, q2.version, { status: 'rejected', resolution: 'Please bring proof of the new number.' })).status).toBe(200);
    expect((await contact()).mobile).toBe('+919876522222');

    const audited = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type in ('stu.students', 'stu.guardians') and entity_id in ($1, $2) and action = 'update'`, [studentId, motherId])).rows[0].n,
    );
    expect(audited).toBeGreaterThanOrEqual(2);
  });
});
