import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

// Bala's attendance is 25% this week and her unit test marks are low. The college shows the
// attendance rule's flags to students, with its own message, and keeps the marks rule to staff.
let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let bala: Client;
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';
const MESSAGE = 'Your attendance has dropped. Please meet your mentor this week.';
type Mine = { id: string; message: string; detail: string; mentor: string | null };
const mine = async () => {
  const r = await bala.get(`/me/enrolments/${ids.Bala}/flags`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as Mine[];
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  Object.assign(ids, await seedClass(t, w));
  const email = `bala.flags.${w.suffix}@example.test`.toLowerCase();
  const sid = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Bala])).rows[0].student_id;
    await c.query('update stu.students set email = $2 where id = $1', [id, email]);
    return id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${sid}/portal-access`);
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token: t.mailer.outbox[sent].data.token, newPassword: PASSWORD })).status).toBe(204);
  bala = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
  ids.balaUser = g.body.userId;
  expect((await instA.put('/early-warning/mentors', { enrolmentIds: [ids.Bala], mentorUserId: w.users.facultyA.id })).status).toBe(200);
});
afterAll(() => t?.close());

describe('students seeing their own early-warning flags', () => {
  it('lets a rule carry a message for the student', async () => {
    const base = { institutionId: w.institutions.a, severity: 'high', name: 'Attendance under 60% this week', kind: 'attendance_below', params: { percent: 60, days: 7, minLectures: 3 } };
    expect((await instA.post('/early-warning/rules', { ...base, studentMessage: 'Too short' })).status).toBe(422);
    const r = await instA.post('/early-warning/rules', { ...base, studentMessage: MESSAGE });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.studentMessage).toBe(MESSAGE);
    ids.rule = r.body.id;
    const marks = await instA.post('/early-warning/rules', { ...base, name: 'Unit tests under 40%', kind: 'marks_below', params: { percent: 40, days: 30, minAssessments: 1 } });
    expect(marks.body.studentMessage).toBeNull();
    expect((await instA.post('/early-warning/run', { institutionId: w.institutions.a })).body.raised).toBe(2);
  });

  it('shows the student only the flags of rules shown to students, and tells them', async () => {
    const flags = await mine();
    expect(flags).toEqual([expect.objectContaining({ message: MESSAGE, detail: 'Attendance 25% over the last 7 days (4 lectures)', mentor: 'faculty-a' })]);
    expect(JSON.stringify(flags)).not.toMatch(/severity|Unit tests|interventions/);
    expect((await bala.get(`/me/enrolments/${ids.Chitra}/flags`)).status).toBe(404);
    expect((await faculty.get(`/me/enrolments/${ids.Bala}/flags`)).status).toBe(403);
    const told = await owner(async (c) => (await c.query(`select title, body from ntf.notifications where user_id = $1 and kind = 'ews.student'`, [ids.balaUser])).rows);
    expect(told).toEqual([{ title: 'A note from your college', body: `${MESSAGE} (Attendance 25% over the last 7 days (4 lectures))` }]);
  });

  it('hides them when the rule stops showing them or the flag is closed', async () => {
    let rule = (await instA.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).body.data.find((r: { id: string }) => r.id === ids.rule);
    rule = (await instA.patch(`/early-warning/rules/${ids.rule}`, { studentMessage: null }, rule.version)).body;
    expect(rule.studentMessage).toBeNull();
    expect(await mine()).toEqual([]);
    rule = (await instA.patch(`/early-warning/rules/${ids.rule}`, { studentMessage: MESSAGE }, rule.version)).body;
    const [flag] = await mine();
    const f = (await faculty.get(`/early-warning/flags/${flag.id}`)).body;
    expect((await faculty.postIf(`/early-warning/flags/${flag.id}/close`, f.version, { outcome: 'Met Bala; attendance plan agreed.' })).status).toBe(200);
    expect(await mine()).toEqual([]);
  });
});
