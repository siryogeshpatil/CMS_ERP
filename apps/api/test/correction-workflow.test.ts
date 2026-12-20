import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let hod: Client;
let ids: Record<string, string>;
const lec: Record<number, string> = {};
const code: Record<string, string> = {};

const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const correction = async (id: string) => (await hod.get('/attendance-corrections?limit=100')).body.data.find((x: { id: string }) => x.id === id);
const mark = (lecture: number, enrolment: string) =>
  owner(async (c) => (await c.query('select status_code_id as s from att.marks where lecture_id = $1 and enrolment_id = $2', [lec[lecture], enrolment])).rows[0]?.s);
const ask = async (lecture: number, enrolment: string, to: string, reason: string) => {
  const r = await faculty.post('/attendance-corrections', { lectureId: lec[lecture], enrolmentId: enrolment, toStatusCodeId: code[to], reason });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await correction(r.body.id)) as Record<string, unknown> & { id: string; version: number };
};
const settings = (c: Client, body: Record<string, unknown>) => c.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 0, warningMarginPercent: 5, ...body });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  ids = await seedClass(t, w);
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  await owner(async (c) => {
    for (const n of [1, 2, 3, 4]) {
      lec[n] = (await c.query(`update tt.lectures set status = 'completed' where lecture_no = $1 returning id`, [`EW${w.suffix}-${n}`])).rows[0].id;
    }
    for (const r of (await c.query(`select s.id, s.kind from att.status_codes s where s.group_id = $1 and s.code like $2`, [w.groups.g1, `%${w.suffix}`.slice(0, 8)])).rows) {
      code[r.kind] = r.id;
    }
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('hod', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
  expect(Object.keys(code).sort()).toEqual(['absent', 'present']);
});

afterAll(() => t?.close());

describe('attendance corrections through an approval workflow', () => {
  it('keeps deciding corrections directly until a workflow is chosen in the attendance settings', async () => {
    expect((await settings(instA, {})).body).toMatchObject({ markingWindowHours: 0, correctionWorkflowId: null, correctionWorkflowName: null });
    const before = await ask(1, ids.Bala, 'absent', 'Marked present by mistake');
    expect(before).toMatchObject({ status: 'pending', workflowRequestId: null, canDecide: true });

    const wf = await instA.post('/workflows', {
      institutionId: w.institutions.a, name: 'Attendance corrections',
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
    expect((await settings(instA, { correctionWorkflowId: other.body.id })).status).toBe(422);
    expect((await settings(faculty, { correctionWorkflowId: ids.wf })).status).toBe(403);
    const s = await settings(instA, { correctionWorkflowId: ids.wf });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ correctionWorkflowId: ids.wf, correctionWorkflowName: 'Attendance corrections' });
    // Saving the window alone keeps the workflow.
    expect((await settings(instA, { warningMarginPercent: 7 })).body).toMatchObject({ warningMarginPercent: 7, correctionWorkflowId: ids.wf });
    expect((await instA.get(`/attendance-settings/${w.institutions.a}`)).body.correctionWorkflowName).toBe('Attendance corrections');

    const d = await hod.postIf(`/attendance-corrections/${before.id}/decision`, before.version, { decision: 'approve' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(await mark(1, ids.Bala)).toBe(code.absent);
  });

  it('sends a new correction through each step and changes the mark after the last', async () => {
    const c = await ask(2, ids.Bala, 'present', 'Was in the lab, came late');
    expect(c).toMatchObject({ status: 'pending', workflowStatus: 'in_progress', workflowStep: 'Head of department', canDecide: false });
    ids.req = c.workflowRequestId as string;
    expect((await hod.postIf(`/attendance-corrections/${c.id}/decision`, c.version, { decision: 'approve' })).status).toBe(409);

    const q = (await hod.get('/requests/approvals')).body.data.find((x: { id: string }) => x.id === ids.req);
    expect(q).toMatchObject({ typeName: 'Attendance correction', requesterName: 'faculty-a', departmentName: 'Commerce', currentStepName: 'Head of department' });
    expect(q.title).toMatch(/ lecture EW.*-2, .* · .* \(.* to .*\)$/);
    expect(q.title).not.toMatch(/Bala/);
    expect((await instA.get('/requests/approvals')).body.data.map((x: { id: string }) => x.id)).not.toContain(ids.req);
    expect((await act(faculty, q, 'withdraw')).status).toBe(409);
    expect((await faculty.get(`/requests/${ids.req}`)).body.canWithdraw).toBe(false);

    const a1 = await act(hod, q, 'approve', 'Lab register checked');
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    expect((await correction(c.id)).workflowStep).toBe('Principal’s office');
    expect(await mark(2, ids.Bala)).toBe(code.absent);
    const a2 = await act(instA, a1.body, 'approve');
    expect(a2.status, JSON.stringify(a2.body)).toBe(200);
    expect(a2.body.status).toBe('approved');
    expect(await correction(c.id)).toMatchObject({ status: 'approved', workflowStatus: 'approved', workflowStep: null, decidedByName: 'instadmin-a' });
    expect(await mark(2, ids.Bala)).toBe(code.present);
    const notes = (await faculty.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === 'workflow.decision');
    expect(notes[0].title).toMatch(/^Approved: /);
  });

  it('rejects the correction with the step’s reason and leaves the mark', async () => {
    const c = await ask(3, ids.Bala, 'present', 'Says she was present');
    const q = (await hod.get(`/requests/${c.workflowRequestId}`)).body;
    expect((await act(hod, q, 'reject', 'Not on the lab register')).status).toBe(200);
    expect(await correction(c.id)).toMatchObject({ status: 'rejected', decisionNote: 'Not on the lab register', workflowStatus: 'rejected', decidedByName: 'hod-a' });
    expect(await mark(3, ids.Bala)).toBe(code.absent);
  });
});
