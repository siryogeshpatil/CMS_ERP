import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

// History (HIS201) has one seat. Asha takes it; Chitra and then Bala wait. The office registers
// Chitra for Economics with a waiver, so group A is full for her. When Asha drops History, Chitra is
// passed over and Bala gets the seat; when the office adds a seat, Asha (now waiting) gets it.
let t: TestApp;
let w: World;
let instA: Client;
let ids: Record<string, string>;
const students: Record<string, Client> = {};
const PASSWORD = 'Student-passphrase-2026';
const emailOf = (k: string) => `${k}.waitlist.${w.suffix}@example.test`.toLowerCase();
type Subject = { subjectId: string; code: string; seatsLeft: number | null; registrationId: string | null; waitlistId: string | null; waitlistPosition: number; waiting: number; waitlistNote: string | null };
const his = async (k: string) => ((await students[k].get(`/me/enrolments/${ids[k]}/electives`)).body.data[0].subjects as Subject[]).find((s) => s.code === 'HIS201')!;
const reg = (k: string, code: string) => students[k].post(`/me/enrolments/${ids[k]}/electives`, { windowId: ids.window, subjectId: ids[code] });
const wait = (k: string, code = 'HIS201') => students[k].post(`/me/enrolments/${ids[k]}/electives/waitlist`, { windowId: ids.window, subjectId: ids[code] });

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
  const win = await instA.post('/elective-windows', { batchId: ids.batch, periodSeq: 1, opensOn: day(-1), closesOn: day(5), seats: { [ids.HIS201]: 1 } });
  expect(win.status, JSON.stringify(win.body)).toBe(201);
  ids.window = win.body.id;
});
afterAll(() => t.close());

describe('elective waitlist', () => {
  it('lets students queue for a full subject, in order, and leave', async () => {
    expect((await wait('Bala')).status).toBe(409); // seats left: register instead
    expect((await reg('Asha', 'HIS201')).status).toBe(200);
    expect((await wait('Asha')).status).toBe(409); // already registered
    expect((await wait('Bala', 'MKT201')).status).toBe(409); // no seat limit
    expect((await wait('Bala')).status).toBe(200);
    expect((await wait('Bala')).status).toBe(409);
    expect((await wait('Chitra')).status).toBe(200);
    expect(await his('Bala')).toMatchObject({ waitlistPosition: 1, waiting: 2 });
    // Bala leaves and joins again, so now waits behind Chitra.
    const b = await his('Bala');
    expect((await students.Bala.post(`/me/enrolments/${ids.Bala}/electives/waitlist/${b.waitlistId}/leave`)).status).toBe(200);
    expect((await students.Chitra.post(`/me/enrolments/${ids.Chitra}/electives/waitlist/${b.waitlistId}/leave`)).status).toBe(404);
    expect((await wait('Bala')).status).toBe(200);
    expect(await his('Chitra')).toMatchObject({ waitlistPosition: 1 });
    expect(await his('Bala')).toMatchObject({ waitlistPosition: 2 });
    const office = await instA.get(`/elective-windows/${ids.window}`);
    expect(office.body.subjects.find((s: { code: string }) => s.code === 'HIS201')).toMatchObject({ registered: 1, waiting: 2 });
  });

  it('gives a freed seat to the next student who can still take it, and tells them', async () => {
    const waived = await instA.post(`/elective-windows/${ids.window}/registrations`, { enrolmentId: ids.Chitra, subjectId: ids.ECO201, waiverReason: 'Cleared COM101 elsewhere' });
    expect(waived.status).toBe(200);
    const a = await his('Asha');
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/electives/${a.registrationId}/drop`)).status).toBe(200);
    const bala = await his('Bala');
    expect(bala).toMatchObject({ waitlistId: null, seatsLeft: 0 });
    expect(bala.registrationId).not.toBeNull();
    const chitra = await his('Chitra');
    expect(chitra).toMatchObject({ waitlistId: null, registrationId: null });
    expect(chitra.waitlistNote).toMatch(/choose 1 subject/);
    const inbox = (await students.Bala.get('/me/notifications?limit=50')).body.data as { kind: string; title: string }[];
    expect(inbox.find((n) => n.kind === 'elective.waitlist')).toMatchObject({ title: 'You have a seat in HIS201 ' + inbox.find((n) => n.kind === 'elective.waitlist')!.title.split('HIS201 ')[1] });
  });

  it('fills a seat the office adds from the waitlist', async () => {
    expect((await wait('Asha')).status).toBe(200);
    const win = await instA.get(`/elective-windows/${ids.window}`);
    const p = await instA.patch(`/elective-windows/${ids.window}`, { seats: { [ids.HIS201]: 2 } }, win.body.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.subjects.find((s: { code: string }) => s.code === 'HIS201')).toMatchObject({ registered: 2, waiting: 0 });
    expect((await his('Asha')).registrationId).not.toBeNull();
  });
});
