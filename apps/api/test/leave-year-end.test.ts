import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A's leave year runs January to December. Earned leave carries forward up to 5 days and is
// pro-rated for new joiners; medical leave carries forward in full; casual leave lapses. Faculty A
// has been on the staff for years and used 8 days of earned leave last year; Neha joined last April.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
const ids: Record<string, string> = {};
const THIS = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 4));
const LAST = THIS - 1;

const balance = async (staff: string, type: string, year: number) =>
  (await owner((c) => c.query('select quota::float8 as quota, adjusted::float8 as adjusted, available::float8 as available from hrm.balance($1, $2, $3)', [staff, type, year]))).rows[0];

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  await owner(async (c) => {
    const neha = (await c.query(`insert into iam.users (email, display_name, password_hash) values ($1, 'Neha Kulkarni', 'x') returning id`, [`neha-ye.${w.suffix.toLowerCase()}@example.test`])).rows[0].id;
    const staff = async (user: string, code: string, joined: string) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
           values ($1, $2, $3, $4, 'teaching', 'permanent', 'Assistant Professor', $5) returning id`,
          [w.groups.g1, w.institutions.a, user, code, joined],
        )
      ).rows[0].id as string;
    ids.faculty = await staff(w.users.facultyA.id, 'Y-1', '2018-06-01');
    ids.neha = await staff(neha, 'Y-2', `${LAST}-04-10`);
  });
});
afterAll(() => t?.close());

describe('leave at the year end', () => {
  it('takes how each leave type carries forward, and checks it', async () => {
    const add = (b: Record<string, unknown>) => instA.post('/leave-types', { institutionId: w.institutions.a, ...b });
    expect((await add({ code: 'EL', name: 'Earned leave', annualQuota: 12, carryForward: 'limit' })).status).toBe(422);
    expect((await add({ code: 'EL', name: 'Earned leave', annualQuota: 12, carryForward: 'all', carryForwardMax: 5 })).status).toBe(422);
    const el = await add({ code: 'EL', name: 'Earned leave', annualQuota: 12, carryForward: 'limit', carryForwardMax: 5, prorateJoiners: true });
    expect(el.status, JSON.stringify(el.body)).toBe(201);
    expect(el.body).toMatchObject({ carryForward: 'limit', carryForwardMax: 5, prorateJoiners: true });
    ids.el = el.body.id;
    ids.ml = (await add({ code: 'ML', name: 'Medical leave', annualQuota: 10, carryForward: 'all' })).body.id;
    ids.cl = (await add({ code: 'CL', name: 'Casual leave', annualQuota: 8 })).body.id;
    const cl = (await instA.get(`/leave-types?institutionId=${w.institutions.a}`)).body.data.find((x: { id: string }) => x.id === ids.cl);
    expect((await instA.patch(`/leave-types/${ids.cl}`, { carryForward: 'limit' }, cl.version)).status).toBe(422);
  });

  it('pro-rates the allowance for someone who joined during the year', async () => {
    // Joined in April: nine whole months of twelve.
    expect(await balance(ids.neha, ids.el, LAST)).toMatchObject({ quota: 9 });
    expect(await balance(ids.neha, ids.ml, LAST)).toMatchObject({ quota: 10 });
    expect(await balance(ids.faculty, ids.el, LAST)).toMatchObject({ quota: 12 });
    expect(await balance(ids.neha, ids.el, LAST - 1)).toMatchObject({ quota: 0 });
  });

  it('previews what carries forward, closes the year once, and posts it into the next year', async () => {
    expect((await instA.post('/leave-adjustments', { staffId: ids.faculty, leaveTypeId: ids.el, leaveYear: LAST, days: -8, reason: 'Leave taken before the system' })).status).toBe(201);
    const p = await instA.get(`/leave-year-end?institutionId=${w.institutions.a}&leaveYear=${LAST}`);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ leaveYear: LAST, endsOn: `${LAST}-12-31`, ended: true, closed: null });
    const row = (staff: string, code: string) => p.body.data.find((r: { staffId: string; code: string }) => r.staffId === staff && r.code === code);
    expect(row(ids.faculty, 'EL')).toMatchObject({ available: 4, carry: 4 });
    expect(row(ids.neha, 'EL')).toMatchObject({ available: 9, carry: 5 });
    expect(row(ids.faculty, 'ML')).toMatchObject({ available: 10, carry: 10 });
    expect(row(ids.faculty, 'CL')).toBeUndefined();
    expect(p.body.totalDays).toBe(4 + 5 + 10 + 10);

    expect((await faculty.post('/leave-year-end', { institutionId: w.institutions.a, leaveYear: LAST })).status).toBe(403);
    expect((await instC.post('/leave-year-end', { institutionId: w.institutions.a, leaveYear: LAST })).status).toBe(404);
    expect((await instA.post('/leave-year-end', { institutionId: w.institutions.a, leaveYear: THIS })).status).toBe(409);
    const c = await instA.post('/leave-year-end', { institutionId: w.institutions.a, leaveYear: LAST });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toEqual({ leaveYear: LAST, entries: 4 });
    expect((await instA.post('/leave-year-end', { institutionId: w.institutions.a, leaveYear: LAST })).status).toBe(409);

    expect(await balance(ids.faculty, ids.el, THIS)).toMatchObject({ quota: 12, adjusted: 4, available: 16 });
    expect(await balance(ids.neha, ids.el, THIS)).toMatchObject({ quota: 12, adjusted: 5 });
    expect(await balance(ids.faculty, ids.cl, THIS)).toMatchObject({ adjusted: 0 });
    const after = await instA.get(`/leave-year-end?institutionId=${w.institutions.a}&leaveYear=${LAST}`);
    expect(after.body.closed).toMatchObject({ entries: 4, days: 29 });
    const log = await owner((x) => x.query(`select reason from ops.audit_logs where entity_type = 'hrm.leave_adjustments' and after ->> 'staff_id' = $1 and after ->> 'leave_year' = $2`, [ids.faculty, String(THIS)]));
    expect(log.rows.length).toBe(2);
  });
});
