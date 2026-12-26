import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let hod: Client;
let hr: Client;
const ids: Record<string, string> = {};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (s: string, n: number) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
let monday = '';
const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const leave = async (id: string) => (await hr.get(`/leave-requests?institutionId=${w.institutions.a}`)).body.data.find((x: { id: string }) => x.id === id);
type Step = { seq: number; name: string; minDays: number | null; leaveTypeNames: string[] | null };
const apply = async (from: string, reason: string, to = from, type = 'cl') => {
  const r = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids[type], fromDate: from, toDate: to, reason });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const hrUser = await owner(async (c) => {
    const email = `hr-c.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Harini HR', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('hr_admin'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  ids.otherType = await owner(
    async (c) =>
      (
        await c.query(`insert into hrm.leave_types (group_id, institution_id, code, name) select group_id, id, 'XL', 'Elsewhere leave' from org.institutions where id = $1 returning id`, [
          w.institutions.b,
        ])
      ).rows[0].id,
  );
  hr = await Client.signIn(t, hrUser);
  let m = new Date(Date.now() + 14 * 86_400_000);
  while (m.getUTCDay() !== 1) m = new Date(m.getTime() + 86_400_000);
  monday = iso(m);
  const staff = (email: string, code: string) =>
    hr.post('/staff', {
      institutionId: w.institutions.a, email, employeeCode: code, departmentId: w.departments.a, category: 'teaching', employment: 'permanent',
      designation: 'Assistant Professor', joinedOn: '2020-06-15',
    });
  ids.faculty = (await staff(w.users.facultyA.email, 'C-001')).body.id;
  await staff(w.users.hodA.email, 'C-002');
  ids.cl = (await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'CL', name: 'Casual leave', annualQuota: 8 })).body.id;
  const sl = await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'SL', name: 'Study leave', annualQuota: 30 });
  expect(sl.status, JSON.stringify(sl.body)).toBe(201);
  ids.sl = sl.body.id;
  await owner(async (c) => {
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('hod', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
});

afterAll(() => t?.close());

describe('workflow steps that apply only to some leave', () => {
  const steps = (extra: object[]) => [{ name: 'Head of department', roleId: ids.hod, scope: 'department', slaHours: 48 }, ...extra];
  const principal = (c: object) => ({ name: 'Principal’s office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24, ...c });

  it('keeps conditions on days and leave types, and refuses ones that cannot be met', async () => {
    const base = { institutionId: w.institutions.a, name: 'Leave by length' };
    for (const bad of [{ minDays: 0 }, { minDays: 1.3 }, { minDays: 2, minAmount: 100 }, { leaveTypeIds: [] }, { leaveTypeIds: [ids.cl, ids.cl] }]) {
      const r = await instA.post('/workflows', { ...base, steps: steps([principal(bad)]) });
      expect(r.status, JSON.stringify(bad)).toBe(422);
    }
    // Another institution's leave type is refused.
    expect((await instA.post('/workflows', { ...base, steps: steps([principal({ leaveTypeIds: [ids.otherType] })]) })).status).toBe(422);

    const wf = await instA.post('/workflows', {
      ...base,
      steps: steps([principal({ minDays: 3 }), { name: 'Management', roleId: ids.institution_admin, scope: 'institution', slaHours: 72, leaveTypeIds: [ids.sl] }]),
    });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps.map((s: Step) => [s.name, s.minDays, s.leaveTypeNames])).toEqual([
      ['Head of department', null, null],
      ['Principal’s office', 3, null],
      ['Management', null, ['Study leave']],
    ]);
    ids.wf = wf.body.id;

    // A request type's requests are not leave, so its workflow needs a step with no condition.
    const only = await instA.post('/workflows', { ...base, name: 'Long leave only', steps: [principal({ minDays: 5 })] });
    expect(only.status, JSON.stringify(only.body)).toBe(201);
    ids.only = only.body.id;
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Duty letter', workflowId: ids.only, requesters: 'staff' })).status).toBe(422);
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Duty letter', workflowId: ids.wf, requesters: 'staff' })).status).toBe(201);
    expect((await faculty.get('/requests/available')).body.data.find((x: { name: string }) => x.name === 'Duty letter').steps).toBe(1);

    const s = await hr.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7], leaveWorkflowId: ids.wf });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
  });

  it('copies only the steps that apply to the leave’s days and type', async () => {
    const q = async (from: string, reason: string, to?: string, type?: string) =>
      (await hod.get(`/requests/${(await apply(from, reason, to, type)).workflowRequestId}`)).body;
    const short = await q(monday, 'Bank work');
    expect(short.steps.map((s: Step) => s.name)).toEqual(['Head of department']);

    // Monday to Wednesday is 3 days.
    const long = await q(plus(monday, 7), 'Family wedding', plus(monday, 9));
    expect(long.steps.map((s: Step) => [s.seq, s.name, s.minDays])).toEqual([
      [1, 'Head of department', null],
      [2, 'Principal’s office', 3],
    ]);
    const a1 = await act(hod, long, 'approve');
    expect(a1.body).toMatchObject({ status: 'in_progress', currentStepName: 'Principal’s office' });
    expect((await act(instA, a1.body, 'approve')).body.status).toBe('approved');

    const study = await q(plus(monday, 14), 'University examination', plus(monday, 14), 'sl');
    expect(study.steps.map((s: Step) => [s.seq, s.name, s.leaveTypeNames])).toEqual([
      [1, 'Head of department', null],
      [2, 'Management', ['Study leave']],
    ]);
  });

  it('decides leave directly when no step of the workflow applies to it', async () => {
    const cur = (await hr.get(`/hr/settings?institutionId=${w.institutions.a}`)).body;
    const s = await hr.agent
      .put('/api/v1/hr/settings')
      .set('X-CSRF-Token', hr.csrf)
      .set('If-Match', `"${cur.version}"`)
      .send({ institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7], leaveWorkflowId: ids.only });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const r = await apply(plus(monday, 21), 'Short errand');
    expect(r.workflowRequestId).toBeNull();
    expect((await hod.postIf(`/leave-requests/${r.id}/decide`, r.version, { approve: true })).body.status).toBe('approved');
    const long = await apply(plus(monday, 28), 'Research visit', plus(monday, 32), 'sl');
    expect((await instA.get(`/requests/${long.workflowRequestId}`)).body.steps.map((s: Step) => [s.seq, s.minDays])).toEqual([[1, 5]]);
  });
});
