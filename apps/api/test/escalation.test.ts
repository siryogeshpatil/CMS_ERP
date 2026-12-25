import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkflowService } from '../src/wfl/workflow.service';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};

const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const waiting = async (c: Client) => (await c.get('/requests/approvals')).body.data.map((x: { id: string }) => x.id);
const raise = async (title: string) => {
  const r = await faculty.post('/requests', { requestTypeId: ids.type, title });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const overdue = (id: string) => owner((c) => c.query(`update wfl.requests set due_at = now() - interval '1 hour' where id = $1`, [id]));

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  await owner(async (c) => {
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('hod', 'institution_admin', 'student')`)).rows) ids[r.code] = r.id;
  });
});

afterAll(() => t?.close());

describe('escalating an overdue step to a backup role', () => {
  it('keeps a backup role on a step, different from the step’s own', async () => {
    const step = (escalateRoleId: string | null) => ({ name: 'Head of department', roleId: ids.hod, scope: 'department', slaHours: 24, escalateRoleId });
    const base = { institutionId: w.institutions.a, name: 'Staff letters' };
    expect((await instA.post('/workflows', { ...base, steps: [step(ids.hod)] })).status).toBe(422);
    expect((await instA.post('/workflows', { ...base, steps: [step(ids.student)] })).status).toBe(422);
    const wf = await instA.post('/workflows', { ...base, steps: [step(ids.institution_admin)] });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps[0]).toMatchObject({ escalateRoleId: ids.institution_admin, escalateRoleName: 'Institution Administrator' });
    ids.type = (await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Experience letter', workflowId: wf.body.id, requesters: 'staff' })).body.id;
  });

  it('lets the backup role decide once the step is overdue, and says so in the history', async () => {
    const r = await raise('Experience letter for a visa');
    expect(r.assignees).toEqual(['hod-a']);
    expect(r.steps[0]).toMatchObject({ escalateRoleName: 'Institution Administrator' });
    expect(await waiting(instA)).not.toContain(r.id);

    await overdue(r.id);
    // Past the deadline but not yet checked: still only the head of department.
    expect(await waiting(instA)).not.toContain(r.id);
    await t.app.get(WorkflowService).sweep();
    const after = (await hod.get(`/requests/${r.id}`)).body;
    expect(after.history.map((h: { action: string }) => h.action)).toEqual(['submitted', 'overdue']);
    expect(after.history[1].comment).toBe('Now also with Institution Administrator');
    expect([...after.assignees].sort()).toEqual(['hod-a', 'instadmin-a']);
    expect(await waiting(instA)).toContain(r.id);
    const told = (await instA.get('/me/notifications')).body.data.filter((n: { kind: string; link: string }) => n.kind === 'workflow.task' || n.kind === 'workflow.overdue');
    expect(told.length).toBeGreaterThan(0);

    const d = await act(instA, after, 'approve', 'Approved in the head’s absence');
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.status).toBe('approved');
  });

  it('does not escalate a step without a backup role', async () => {
    const plain = await instA.post('/workflows', {
      institutionId: w.institutions.a, name: 'Plain letters', steps: [{ name: 'Head of department', roleId: ids.hod, scope: 'department', slaHours: 24 }],
    });
    const type = await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Plain letter', workflowId: plain.body.id, requesters: 'staff' });
    const r = await faculty.post('/requests', { requestTypeId: type.body.id, title: 'Plain letter for a bank' });
    await overdue(r.body.id);
    await t.app.get(WorkflowService).sweep();
    const after = (await hod.get(`/requests/${r.body.id}`)).body;
    expect(after.history.map((h: { action: string; comment: string | null }) => [h.action, h.comment])).toEqual([['submitted', null], ['overdue', null]]);
    expect(after.assignees).toEqual(['hod-a']);
    expect(await waiting(instA)).not.toContain(r.body.id);
  });
});
