import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
let deputy: Client;
const ids: Record<string, string> = {};

const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // the college's day (IST)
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
  return r.body as { id: string; version: number };
};
const delegate = (c: Client, body: Record<string, unknown>) => c.post('/delegations', { institutionId: w.institutions.a, startsOn: day(0), endsOn: day(3), ...body });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const dep = await owner(async (c) => {
    const email = `deputy.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Deepa Deputy', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, scope_id, group_id, institution_id) values ($1, $2, 'department', $3, $4, $5)`, [
      id, await w.roleId('faculty'), w.departments.a, w.groups.g1, w.institutions.a,
    ]);
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code = 'hod'`)).rows) ids[r.code] = r.id;
    return { id, email };
  });
  ids.deputy = dep.id;
  deputy = await Client.signIn(t, dep);
  const wf = await instA.post('/workflows', {
    institutionId: w.institutions.a, name: 'Staff letters', steps: [{ name: 'Head of department', roleId: ids.hod, scope: 'department', slaHours: 48 }],
  });
  expect(wf.status, JSON.stringify(wf.body)).toBe(201);
  ids.type = (await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Experience letter', workflowId: wf.body.id, requesters: 'staff' })).body.id;
});

afterAll(() => t?.close());

describe('handing approval steps to a stand-in', () => {
  it('lists the staff to choose from, only to that institution', async () => {
    const names = (await hod.get(`/delegations/staff?institutionId=${w.institutions.a}`)).body.data.map((s: { name: string }) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Deepa Deputy', 'faculty-a', 'hod-a', 'instadmin-a']));
    expect(names).not.toContain('instadmin-c');
    expect((await instC.get(`/delegations/staff?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('checks who may hand over what, to whom and when', async () => {
    expect((await delegate(faculty, { delegatorId: w.users.hodA.id, delegateId: ids.deputy })).status).toBe(403);
    expect((await delegate(hod, { delegateId: w.users.hodA.id })).status).toBe(422);
    expect((await delegate(hod, { delegateId: w.users.instAdminC.id })).status).toBe(422);
    expect((await delegate(hod, { delegateId: ids.deputy, startsOn: day(-5), endsOn: day(-1) })).status).toBe(422);
    expect((await delegate(hod, { delegateId: ids.deputy, startsOn: day(3), endsOn: day(1) })).status).toBe(422);
    expect((await delegate(instC, { delegateId: ids.deputy })).status).toBe(404);
  });

  it('lets the stand-in decide the step while it lasts, recorded as on behalf', async () => {
    const r = await raise('Experience letter for a visa');
    expect(await waiting(deputy)).not.toContain(r.id);

    // A delegation starting tomorrow does not count yet.
    const later = await delegate(hod, { delegateId: ids.deputy, startsOn: day(1), endsOn: day(4) });
    expect(later.status, JSON.stringify(later.body)).toBe(201);
    expect(later.body).toMatchObject({ status: 'upcoming', delegatorName: 'hod-a', delegateName: 'Deepa Deputy' });
    expect(await waiting(deputy)).not.toContain(r.id);

    const now = await delegate(hod, { delegateId: ids.deputy, note: 'At a conference' });
    expect(now.status, JSON.stringify(now.body)).toBe(201);
    expect(now.body.status).toBe('active');
    ids.active = now.body.id;
    expect(await waiting(deputy)).toContain(r.id);
    expect(await waiting(hod)).toContain(r.id);
    expect((await deputy.get('/delegations?institutionId=' + w.institutions.a)).body.data.map((d: { id: string }) => d.id)).toContain(ids.active);
    expect((await faculty.get('/delegations?institutionId=' + w.institutions.a)).body.data).toEqual([]);
    expect((await instA.get('/delegations?institutionId=' + w.institutions.a)).body.data.map((d: { id: string }) => d.id)).toContain(ids.active);

    const d = await act(deputy, r, 'approve', 'Signed for the department');
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.status).toBe('approved');
    const approved = d.body.history.find((h: { action: string }) => h.action === 'approved');
    expect(approved).toMatchObject({ by: 'Deepa Deputy', onBehalfOf: 'hod-a', comment: 'Signed for the department' });
  });

  it('never lets a stand-in decide their own request, and stops when the delegation ends', async () => {
    // The head hands over to the faculty member, who then raises a request: it stays with the head.
    const toFaculty = await delegate(hod, { delegateId: w.users.facultyA.id });
    expect(toFaculty.status).toBe(201);
    const own = await raise('Experience letter for a bank');
    expect(await waiting(faculty)).not.toContain(own.id);

    const r = await raise('Experience letter for a university');
    expect(await waiting(deputy)).toContain(r.id);
    expect((await faculty.post(`/delegations/${ids.active}/end`)).status).toBe(404);
    const ended = await deputy.post(`/delegations/${ids.active}/end`);
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.status).toBe('ended');
    expect((await hod.post(`/delegations/${ids.active}/end`)).status).toBe(409);
    expect(await waiting(deputy)).not.toContain(r.id);
    expect((await act(deputy, r, 'approve')).status).toBe(404); // no longer theirs to see

    // The office can set one up for someone who is suddenly away.
    const office = await delegate(instA, { delegatorId: w.users.hodA.id, delegateId: ids.deputy, note: 'Medical leave' });
    expect(office.status, JSON.stringify(office.body)).toBe(201);
    expect(await waiting(deputy)).toContain(r.id);
  });
});
