import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// College A: Faculty A (Commerce) and Neha (no department) are on the staff. The HR office
// marks last month; Faculty A had a day of approved casual leave.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};

const ist = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = ist(Date.now());
const first = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
const MONTH = first.toISOString().slice(0, 7);
// The first three Mondays to Wednesdays of last month that are working days (Sunday is the weekly off).
const working: string[] = [];
for (let d = new Date(first); d.getUTCMonth() === first.getUTCMonth(); d = new Date(d.getTime() + 86_400_000)) if (d.getUTCDay() !== 0) working.push(d.toISOString().slice(0, 10));
const [D1, D2, D3] = working;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  await owner(async (c) => {
    const g = w.groups.g1;
    const a = w.institutions.a;
    const neha = (
      await c.query(`insert into iam.users (email, display_name, password_hash) values ($1, 'Neha Kulkarni', 'x') returning id`, [`neha.${w.suffix.toLowerCase()}@example.test`])
    ).rows[0].id;
    const staff = async (user: string, code: string, dept: string | null) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, department_id, category, employment, designation, joined_on)
           values ($1, $2, $3, $4, $5, 'teaching', 'permanent', 'Assistant Professor', '2020-06-01') returning id`,
          [g, a, user, code, dept],
        )
      ).rows[0].id as string;
    ids.faculty = await staff(w.users.facultyA.id, 'EMP-1', w.departments.a);
    ids.neha = await staff(neha, 'EMP-2', null);
    const cl = (await c.query(`insert into hrm.leave_types (group_id, institution_id, code, name, annual_quota) values ($1, $2, 'CL', 'Casual leave', 8) returning id`, [g, a])).rows[0].id;
    await c.query(
      `insert into hrm.leave_requests (group_id, institution_id, staff_id, leave_type_id, leave_year, from_date, to_date, days, reason, status)
       values ($1, $2, $3, $4, $5, $6, $6, 1, 'Family function', 'approved')`,
      [g, a, ids.faculty, cl, Number(D2.slice(0, 4)), D2],
    );
    ids.instC = w.institutions.c;
  });
});
afterAll(async () => {
  await t?.close();
});

const reg = (c: Client, extra = '') => c.get(`/staff-attendance?institutionId=${w.institutions.a}&month=${MONTH}${extra}`);
const mark = (date: string, marks: { staffId: string; status: string; note?: string }[], reason?: string) =>
  instA.put('/staff-attendance', { institutionId: w.institutions.a, date, marks, ...(reason ? { reason } : {}) });

describe('staff attendance', () => {
  it('marks a day for everyone, shows approved leave and refuses marks on it or ahead of the day', async () => {
    expect((await mark(D1, [{ staffId: ids.faculty, status: 'present' }, { staffId: ids.neha, status: 'on_duty', note: 'University paper setting' }])).body).toEqual({ date: D1, changed: 2 });
    const onLeave = await mark(D2, [{ staffId: ids.faculty, status: 'present' }]);
    expect(onLeave.status).toBe(409);
    expect(onLeave.body.detail).toMatch(/on approved leave/);
    expect((await mark(D2, [{ staffId: ids.neha, status: 'absent' }])).status).toBe(200);
    expect((await mark(D3, [{ staffId: ids.faculty, status: 'absent' }, { staffId: ids.neha, status: 'half_day' }])).status).toBe(200);
    const tomorrow = ist(Date.now() + 86_400_000);
    expect((await mark(tomorrow, [{ staffId: ids.faculty, status: 'present' }])).status).toBe(422);
    expect((await mark(D1, [{ staffId: ids.faculty, status: 'present' }, { staffId: ids.faculty, status: 'absent' }])).status).toBe(422);
    expect((await mark(D1, [{ staffId: ids.faculty, status: 'late' }])).status).toBe(422);

    const r = await reg(instA);
    expect(r.status).toBe(200);
    expect(r.body.canMark).toBe(true);
    expect(r.body.days.find((d: { date: string }) => d.date === working[0])).toMatchObject({ off: false });
    const f = r.body.staff.find((s: { id: string }) => s.id === ids.faculty);
    expect(f.cells[D1]).toMatchObject({ status: 'present' });
    expect(f.cells[D2]).toMatchObject({ leave: 'Casual leave', halfLeave: false });
    expect(f.totals).toMatchObject({ present: 1, absent: 1, leave: 1, unmarked: working.length - 3 });
    const n = r.body.staff.find((s: { id: string }) => s.id === ids.neha);
    expect(n.cells[D1]).toMatchObject({ status: 'on_duty', note: 'University paper setting' });
    expect(n.totals).toMatchObject({ onDuty: 1, absent: 1, halfDay: 1 });
  });

  it('needs a reason to change a mark, and keeps it in the audit log', async () => {
    const r1 = await mark(D3, [{ staffId: ids.faculty, status: 'present' }]);
    expect(r1.status).toBe(422);
    expect(r1.body.detail).toMatch(/say why/i);
    expect((await mark(D3, [{ staffId: ids.faculty, status: 'absent' }])).body.changed).toBe(0); // unchanged marks need no reason
    expect((await mark(D3, [{ staffId: ids.faculty, status: 'present' }], 'Was on campus; the biometric failed')).body.changed).toBe(1);
    const a = await owner((c) =>
      c.query(`select reason, before ->> 'status' as b, after ->> 'status' as a from ops.audit_logs where entity_type = 'hrm.attendance' and action = 'update' and institution_id = $1`, [w.institutions.a]),
    );
    expect(a.rows).toEqual([{ reason: 'Was on campus; the biometric failed', b: 'absent', a: 'present' }]);
  });

  it('lets the head of department see only their department, and nobody outside mark or see', async () => {
    const h = await reg(hod);
    expect(h.status).toBe(200);
    expect(h.body.canMark).toBe(false);
    expect(h.body.staff.map((s: { id: string }) => s.id)).toEqual([ids.faculty]);
    expect((await hod.put('/staff-attendance', { institutionId: w.institutions.a, date: D1, marks: [{ staffId: ids.faculty, status: 'absent' }] })).status).toBe(403);
    expect((await reg(instC)).status).toBe(404);
    expect((await faculty.get(`/staff-attendance?institutionId=${w.institutions.a}&month=${MONTH}`)).status).toBe(403);
    expect((await reg(instA, '&month=2026-13')).status).toBe(422);
    // Staff of another institution cannot be marked here.
    const other = await owner(async (c) =>
      (
        await c.query(
          `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
           values ($1, $2, $3, 'EMP-B1', 'teaching', 'permanent', 'Lecturer', '2020-06-01') returning id`,
          [w.groups.g1, w.institutions.b, w.users.hodA.id],
        )
      ).rows[0].id,
    );
    expect((await mark(D1, [{ staffId: other, status: 'present' }])).status).toBe(422);
  });

  it('shows staff their own month', async () => {
    const m = await faculty.get(`/me/staff-attendance?month=${MONTH}`);
    expect(m.status).toBe(200);
    expect(m.body.data).toHaveLength(1);
    expect(m.body.data[0]).toMatchObject({ id: ids.faculty, totals: { present: 2, absent: 0, leave: 1 } });
    expect(m.body.data[0].cells[D2].leave).toBe('Casual leave');
  });
});
