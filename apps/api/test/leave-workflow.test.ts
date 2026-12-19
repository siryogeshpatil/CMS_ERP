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
const apply = async (from: string, reason: string) => {
  const r = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: from, toDate: from, reason });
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
    const email = `hr-w.${w.suffix.toLowerCase()}@example.test`;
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
  hr = await Client.signIn(t, hrUser);
  let m = new Date(Date.now() + 14 * 86_400_000);
  while (m.getUTCDay() !== 1) m = new Date(m.getTime() + 86_400_000);
  monday = iso(m);
  const staff = (email: string, code: string) =>
    hr.post('/staff', {
      institutionId: w.institutions.a, email, employeeCode: code, departmentId: w.departments.a, category: 'teaching', employment: 'permanent',
      designation: 'Assistant Professor', joinedOn: '2020-06-15',
    });
  ids.faculty = (await staff(w.users.facultyA.email, 'W-001')).body.id;
  await staff(w.users.hodA.email, 'W-002');
  ids.cl = (await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'CL', name: 'Casual leave', annualQuota: 8 })).body.id;
  await owner(async (c) => {
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('hod', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
});

afterAll(() => t?.close());

describe('leave through an approval workflow', () => {
  it('keeps deciding leave directly until a workflow is chosen', async () => {
    ids.before = (await apply(monday, 'Before the workflow')).id;
    const wf = await instA.post('/workflows', {
      institutionId: w.institutions.a, name: 'Leave approval',
      steps: [
        { name: 'Head of department', roleId: ids.hod, scope: 'department', slaHours: 48 },
        { name: 'Principal’s office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24 },
      ],
    });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    ids.wf = wf.body.id;
    const other = await (await Client.signIn(t, w.users.instAdminB)).post('/workflows', {
      institutionId: w.institutions.b, name: 'Elsewhere', steps: [{ name: 'Office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24 }],
    });
    const s0 = await hr.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7], leaveWorkflowId: other.body.id });
    expect(s0.status).toBe(422);
    const s = await hr.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7], leaveWorkflowId: ids.wf });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ leaveWorkflowId: ids.wf, leaveWorkflowName: 'Leave approval' });

    const before = await leave(ids.before);
    expect(before.workflowRequestId).toBeNull();
    expect((await hod.postIf(`/leave-requests/${ids.before}/decide`, before.version, { approve: true })).body.status).toBe('approved');
  });

  it('sends new leave through each step and approves it after the last', async () => {
    const r = await apply(plus(monday, 1), 'Family function');
    expect(r).toMatchObject({ status: 'pending', workflowStatus: 'in_progress', workflowStep: 'Head of department' });
    ids.req = r.workflowRequestId;
    expect((await hod.postIf(`/leave-requests/${r.id}/decide`, r.version, { approve: true })).status).toBe(409);

    const mine = (await hod.get('/requests/approvals')).body.data;
    const q = mine.find((x: { id: string }) => x.id === ids.req);
    expect(q).toMatchObject({ typeName: 'Leave', requesterName: 'faculty-a', currentStepName: 'Head of department' });
    expect(q.title).toMatch(/^Casual leave · .* \(1 day\)$/);
    expect((await instA.get('/requests/approvals')).body.data.map((x: { id: string }) => x.id)).not.toContain(ids.req);
    const a1 = await act(hod, q, 'approve', 'Fine by the department');
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    expect((await leave(r.id)).workflowStep).toBe('Principal’s office');
    expect((await act(faculty, a1.body, 'withdraw')).status).toBe(409);
    const a2 = await act(instA, a1.body, 'approve');
    expect(a2.status, JSON.stringify(a2.body)).toBe(200);
    expect(a2.body.status).toBe('approved');
    const done = await leave(r.id);
    expect(done).toMatchObject({ status: 'approved', workflowStatus: 'approved', workflowStep: null, decidedBy: 'instadmin-a' });
    const notes = (await faculty.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === 'workflow.decision');
    expect(notes[0].title).toMatch(/^Approved: Casual leave/);
  });

  it('rejects the leave when a step rejects it, and withdraws the workflow with the leave', async () => {
    const r = await apply(plus(monday, 2), 'Personal work');
    const q = (await hod.get(`/requests/${r.workflowRequestId}`)).body;
    expect((await act(hod, q, 'reject', 'Exams that week')).status).toBe(200);
    expect(await leave(r.id)).toMatchObject({ status: 'rejected', decisionNote: 'Exams that week', workflowStatus: 'rejected' });

    const r2 = await apply(plus(monday, 3), 'Bank work');
    const wd = await faculty.post(`/me/hr/leave/${r2.id}/withdraw`);
    expect(wd.body.status).toBe('withdrawn');
    const q2 = (await faculty.get(`/requests/${r2.workflowRequestId}`)).body;
    expect(q2.status).toBe('withdrawn');
    expect((await hod.get('/requests/approvals')).body.data.map((x: { id: string }) => x.id)).not.toContain(r2.workflowRequestId);
  });

  it('will not approve past the balance at the last step', async () => {
    // Use up the balance outside the workflow, by an HR adjustment.
    const r = await apply(plus(monday, 7), 'Long weekend');
    await owner((c) =>
      c.query(`insert into hrm.leave_adjustments (group_id, institution_id, staff_id, leave_type_id, leave_year, days, reason) values ($1, $2, $3, $4, $5, -8, 'Test adjustment')`, [
        w.groups.g1, w.institutions.a, ids.faculty, ids.cl, Number(plus(monday, 7).slice(0, 4)),
      ]),
    );
    const q = (await hod.get(`/requests/${r.workflowRequestId}`)).body;
    const a1 = await act(hod, q, 'approve');
    const a2 = await act(instA, a1.body, 'approve');
    expect(a2.status).toBe(409);
    expect(a2.body.detail).toMatch(/overdraw Casual leave/);
    expect((await leave(r.id)).status).toBe('pending');
  });
});
