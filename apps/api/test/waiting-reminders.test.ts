import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A reminds approvers of work waiting more than two days, every three days. Faculty A's
// leave request has waited four days for the head of department; a second request is new.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (s: string, n: number) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
const reminders = async (c: Client) => ((await c.get('/me/notifications?limit=200')).body.data as { kind: string; title: string; body: string; link: string }[]).filter((n) => n.kind === 'work.waiting');

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  await owner(async (c) => {
    ids.staff = (
      await c.query(
        `insert into hrm.staff (group_id, institution_id, user_id, employee_code, department_id, category, employment, designation, joined_on)
         values ($1, $2, $3, 'R-1', $4, 'teaching', 'permanent', 'Assistant Professor', '2018-06-01') returning id`,
        [w.groups.g1, w.institutions.a, w.users.facultyA.id, w.departments.a],
      )
    ).rows[0].id;
  });
  const lt = await instA.post('/leave-types', { institutionId: w.institutions.a, code: 'CL', name: 'Casual leave', annualQuota: 8 });
  let m = new Date(Date.now() + 14 * 86_400_000);
  while (m.getUTCDay() !== 1) m = new Date(m.getTime() + 86_400_000);
  const apply = (day: string) => faculty.post(`/me/hr/${ids.staff}/leave`, { leaveTypeId: lt.body.id, fromDate: day, toDate: day, reason: 'Family function' });
  ids.old = (await apply(iso(m))).body.id;
  ids.fresh = (await apply(plus(iso(m), 1))).body.id;
  await owner((c) => c.query(`update hrm.leave_requests set created_at = now() - interval '4 days' where id = $1`, [ids.old]));
});
afterAll(() => t?.close());

describe('reminders for work left waiting', () => {
  it('is off until a college turns it on, and only its admins may', async () => {
    const g = await instA.get(`/notification-reminders?institutionId=${w.institutions.a}`);
    expect(g.status).toBe(200);
    expect(g.body.settings).toBeNull();
    expect((await instA.post('/notification-reminders/run', { institutionId: w.institutions.a })).status).toBe(409);
    expect((await faculty.get(`/notification-reminders?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instC.get(`/notification-reminders?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await instA.putIf('/notification-reminders', 0, { institutionId: w.institutions.a, active: true, afterDays: 0, repeatDays: 3 })).status).toBe(422);
    const p = await instA.putIf('/notification-reminders', 0, { institutionId: w.institutions.a, active: true, afterDays: 2, repeatDays: 3 });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ version: 1, active: true, afterDays: 2, repeatDays: 3 });
    expect((await instA.putIf('/notification-reminders', 0, { institutionId: w.institutions.a, active: true, afterDays: 2, repeatDays: 3 })).status).toBe(412);
  });

  it('reminds the approver once per period about what has waited too long', async () => {
    const g = await instA.get(`/notification-reminders?institutionId=${w.institutions.a}`);
    expect(g.body.waiting).toMatchObject({ leave: 1, marks: 0, fees: 0, people: 1 });
    const r = await instA.post('/notification-reminders/run', { institutionId: w.institutions.a });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sent).toBe(1);
    const mine = await reminders(hod);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ title: 'Still waiting for you: 1 leave request', link: '/leave-requests' });
    expect(mine[0].body).toContain('more than 2 days');
    expect(await reminders(faculty)).toHaveLength(0);

    // Running again in the same period sends nothing more.
    expect((await instA.post('/notification-reminders/run', { institutionId: w.institutions.a })).body.sent).toBe(0);
    // Decided work is no longer waiting.
    expect((await hod.postIf(`/leave-requests/${ids.old}/decide`, (await owner((c) => c.query('select version from hrm.leave_requests where id = $1', [ids.old]))).rows[0].version, { approve: true })).status).toBe(200);
    expect((await instA.get(`/notification-reminders?institutionId=${w.institutions.a}`)).body.waiting.leave).toBe(0);
  });

  it('stops when turned off', async () => {
    const g = await instA.get(`/notification-reminders?institutionId=${w.institutions.a}`);
    const p = await instA.putIf('/notification-reminders', g.body.settings.version, { institutionId: w.institutions.a, active: false, afterDays: 2, repeatDays: 3 });
    expect(p.body.active).toBe(false);
    expect((await instA.post('/notification-reminders/run', { institutionId: w.institutions.a })).status).toBe(409);
  });
});
