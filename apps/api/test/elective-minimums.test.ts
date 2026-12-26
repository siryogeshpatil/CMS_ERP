import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

// History (HIS201) needs at least three students. Asha and Bala choose it and Chitra chooses
// Economics, so the office withdraws History: Asha and Bala are told and choose again. The office
// can then offer History again.
let t: TestApp;
let w: World;
let instA: Client;
let ids: Record<string, string>;
const students: Record<string, Client> = {};
const PASSWORD = 'Student-passphrase-2026';
const emailOf = (k: string) => `${k}.minimum.${w.suffix}@example.test`.toLowerCase();
type Subject = { subjectId: string; code: string; registrationId: string | null; minimum: number | null; withdrawn: string | null };
const his = async (k: string) => ((await students[k].get(`/me/enrolments/${ids[k]}/electives`)).body.data[0].subjects as Subject[]).find((s) => s.code === 'HIS201')!;
const reg = (k: string, code: string) => students[k].post(`/me/enrolments/${ids[k]}/electives`, { windowId: ids.window, subjectId: ids[code] });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  ids = await seedClass(t, w, { electives: [{ code: 'ECO201', group: 'A' }, { code: 'HIS201', group: 'A' }, { code: 'MKT201', group: 'B' }] });
  await owner(async (c) => {
    for (const k of ['Asha', 'Bala', 'Chitra']) {
      await c.query(`update stu.students set email = $2 where id = (select student_id from stu.enrolments where id = $1)`, [ids[k], emailOf(k)]);
    }
  });
  for (const k of ['Asha', 'Bala', 'Chitra']) {
    const sid = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids[k]])).rows[0].student_id);
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${sid}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
  const base = { batchId: ids.batch, periodSeq: 1, opensOn: day(-1), closesOn: day(5) };
  // A minimum is a whole number of at least one, for an elective of the period, within its seats.
  expect((await instA.post('/elective-windows', { ...base, seats: { [ids.HIS201]: 2 }, minimums: { [ids.HIS201]: 3 } })).status).toBe(422);
  expect((await instA.post('/elective-windows', { ...base, minimums: { [ids.HIS201]: 0 } })).status).toBe(422);
  expect((await instA.post('/elective-windows', { ...base, minimums: { [ids.subject]: 3 } })).status).toBe(422);
  const win = await instA.post('/elective-windows', { ...base, minimums: { [ids.HIS201]: 3 } });
  expect(win.status, JSON.stringify(win.body)).toBe(201);
  ids.window = win.body.id;
});
afterAll(() => t.close());

describe('minimum class sizes for electives', () => {
  it('shows the office which subjects fall short, and withdraws only those', async () => {
    for (const [k, code] of [['Asha', 'HIS201'], ['Bala', 'HIS201'], ['Chitra', 'ECO201']]) expect((await reg(k, code)).status).toBe(200);
    const office = (await instA.get(`/elective-windows/${ids.window}`)).body;
    expect(office.subjects.find((s: { code: string }) => s.code === 'HIS201')).toMatchObject({ minimum: 3, registered: 2, withdrawn: null });
    const withdraw = (who: Client, code: string, reason = 'Too few students chose it this year') => who.post(`/elective-windows/${ids.window}/withdraw-subject`, { subjectId: ids[code], reason });
    expect((await withdraw(instA, 'ECO201')).status).toBe(409); // no minimum set
    expect((await withdraw(instA, 'HIS201', 'Few')).status).toBe(422);
    expect((await withdraw(students.Asha, 'HIS201')).status).toBe(403);
    const r = await withdraw(instA, 'HIS201');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.subjects.find((s: { code: string }) => s.code === 'HIS201')).toMatchObject({ registered: 0, withdrawn: { reason: 'Too few students chose it this year', students: 2 } });
    expect(r.body.students.find((s: { name: string }) => s.name === 'Asha Rao').complete).toBe(false);
    expect((await withdraw(instA, 'HIS201')).status).toBe(409); // already withdrawn
  });

  it('tells the students who chose it, who then choose another', async () => {
    const inbox = (await students.Asha.get('/me/notifications?limit=50')).body.data as { kind: string; title: string; body: string }[];
    const n = inbox.find((x) => x.kind === 'elective.withdrawn')!;
    expect(n.title).toMatch(/^HIS201 .* will not run$/);
    expect(n.body).toContain('Too few students chose it this year. Choose another elective by');
    expect((await students.Chitra.get('/me/notifications?limit=50')).body.data.some((x: { kind: string }) => x.kind === 'elective.withdrawn')).toBe(false);
    expect(await his('Asha')).toMatchObject({ registrationId: null, minimum: 3, withdrawn: 'Too few students chose it this year' });
    expect((await reg('Asha', 'HIS201')).status).toBe(409);
    expect((await instA.post(`/elective-windows/${ids.window}/registrations`, { enrolmentId: ids.Asha, subjectId: ids.HIS201 })).status).toBe(409);
    expect((await reg('Asha', 'ECO201')).status).toBe(200);
  });

  it('lets the office offer it again', async () => {
    const r = await instA.post(`/elective-windows/${ids.window}/subjects/${ids.HIS201}/reoffer`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.subjects.find((s: { code: string }) => s.code === 'HIS201')).toMatchObject({ withdrawn: null, registered: 0 });
    expect((await reg('Bala', 'HIS201')).status).toBe(200);
    expect((await instA.post(`/elective-windows/${ids.window}/subjects/${ids.HIS201}/reoffer`)).status).toBe(404);
    const audited = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'stu.elective_withdrawals'`)).rows[0].n);
    expect(audited).toBeGreaterThanOrEqual(2);
  });
});
