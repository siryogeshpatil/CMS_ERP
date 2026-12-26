import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkflowService } from '../src/wfl/workflow.service';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
let asha: Client;
let ids: Record<string, string>;
const roles: Record<string, string> = {};

type Req = { id: string; version: number; status: string; currentStep: number; stepCount: number; currentStepName: string; assignees: string[]; canAct: boolean; history: { action: string; by: string | null; comment: string | null; step: number | null }[] };
const raise = async (c: Client, typeId: string, title: string) => {
  const r = await c.post('/requests', { requestTypeId: typeId, title, details: 'For a scholarship application.' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Req;
};
const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const inbox = async (c: Client) => ((await c.get('/me/notifications')).body.data as { kind: string; title: string; link: string }[]);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  const email = `asha.${w.suffix.toLowerCase()}@student.test`;
  const studentId = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id;
    await c.query('update stu.students set email = $2 where id = $1', [id, email]);
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('hod', 'institution_admin', 'student')`)).rows) roles[r.code] = r.id;
    return id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});

afterAll(() => t?.close());

const steps = () => [
  { name: 'Head of department', roleId: roles.hod, scope: 'department', slaHours: 48 },
  { name: 'Office', roleId: roles.institution_admin, scope: 'institution', slaHours: 24 },
];

describe('workflow definitions (WFL-01)', () => {
  it('lets an institution define workflows of steps decided by roles, and request types that use them', async () => {
    const base = { institutionId: w.institutions.a, name: 'Certificates', steps: steps() };
    expect((await instA.post('/workflows', { ...base, steps: [] })).status).toBe(422);
    expect((await instA.post('/workflows', { ...base, steps: [{ ...steps()[0], roleId: roles.student }] })).status).toBe(422);
    expect((await faculty.post('/workflows', base)).status).toBe(403);
    expect((await instB.post('/workflows', base)).status).toBe(404);
    const wf = await instA.post('/workflows', base);
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps.map((s: { seq: number; roleName: string }) => [s.seq, s.roleName])).toEqual([
      [1, 'Head of Department'],
      [2, 'Institution Administrator'],
    ]);
    expect((await instA.post('/workflows', base)).status).toBe(409);
    ids.wf = wf.body.id;
    ids.wfVersion = String(wf.body.version);
    expect((await instA.get(`/workflows/roles?institutionId=${w.institutions.a}`)).body.data.map((r: { code: string }) => r.code)).not.toContain('student');

    const bon = await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Bonafide certificate', workflowId: ids.wf, requesters: 'students' });
    expect(bon.status, JSON.stringify(bon.body)).toBe(201);
    ids.bonafide = bon.body.id;
    ids.experience = (await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Experience letter', workflowId: ids.wf, requesters: 'staff' })).body.id;
    const other = (await instB.post('/workflows', { institutionId: w.institutions.b, name: 'B flow', steps: [{ name: 'Office', roleId: roles.institution_admin, scope: 'institution', slaHours: 24 }] })).body;
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Wrong', workflowId: other.id, requesters: 'staff' })).status).toBe(422);
    expect((await instB.get(`/request-types?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('offers each person only the request types meant for them', async () => {
    const names = async (c: Client) => ((await c.get('/requests/available')).body.data as { name: string }[]).map((x) => x.name);
    expect(await names(asha)).toEqual(['Bonafide certificate']);
    expect(await names(faculty)).toEqual(['Experience letter']);
    expect(await names(instB)).not.toContain('Experience letter');
    expect((await asha.post('/requests', { requestTypeId: ids.experience, title: 'Letter please' })).status).toBe(404);
  });
});

describe('requests (WFL-01)', () => {
  it('moves a request through its steps, each decided only by the people who hold that step', async () => {
    let r = await raise(asha, ids.bonafide, 'Bonafide for scholarship');
    expect(r).toMatchObject({ status: 'in_progress', currentStep: 1, stepCount: 2, currentStepName: 'Head of department', assignees: ['hod-a'], canAct: false });
    expect((await inbox(hod)).find((n) => n.kind === 'workflow.task')).toMatchObject({ title: 'To approve: Bonafide certificate', link: `/approvals/${r.id}` });
    expect(((await hod.get('/requests/approvals')).body.data as { id: string }[]).map((x) => x.id)).toEqual([r.id]);
    expect((await instA.get('/requests/approvals')).body.data).toEqual([]);

    // Not the office's turn yet, and never the requester's.
    expect((await act(instA, r, 'approve')).status).toBe(403);
    expect((await act(asha, r, 'approve')).status).toBe(403);
    expect((await act(hod, { ...r, version: r.version + 1 }, 'approve')).status).toBe(412);
    const s1 = await act(hod, r, 'approve', 'Verified enrolment.');
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    r = s1.body;
    expect(r).toMatchObject({ currentStep: 2, currentStepName: 'Office', assignees: ['instadmin-a'] });
    expect((await act(hod, r, 'approve')).status).toBe(403);
    expect((await inbox(instA)).some((n) => n.kind === 'workflow.task' && n.link === `/approvals/${r.id}`)).toBe(true);

    // Comments from either side reach the other.
    expect((await asha.post(`/requests/${r.id}/actions`, { action: 'comment', comment: 'Needed by Friday, please.' })).status).toBe(200);
    expect((await inbox(instA)).some((n) => n.kind === 'workflow.comment')).toBe(true);
    expect((await act(instA, r, 'reject')).status).toBe(422);
    r = (await instA.get(`/requests/${r.id}`)).body;
    const done = await act(instA, r, 'approve');
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'approved', canAct: false, canWithdraw: false, assignees: [] });
    expect(done.body.history.map((h: Req['history'][0]) => [h.action, h.by, h.step])).toEqual([
      ['submitted', expect.any(String), null],
      ['approved', 'hod-a', 1],
      ['commented', expect.any(String), 2],
      ['approved', 'instadmin-a', 2],
    ]);
    expect((await inbox(asha)).find((n) => n.kind === 'workflow.decision')).toMatchObject({ title: 'Approved: Bonafide for scholarship', link: `/portal/requests/${r.id}` });
    expect((await act(instA, done.body, 'approve')).status).toBe(409);

    // Who can read it.
    expect((await asha.get(`/requests/${r.id}`)).status).toBe(200);
    expect((await hod.get(`/requests/${r.id}`)).status).toBe(200);
    expect((await faculty.get(`/requests/${r.id}`)).status).toBe(404);
    expect((await instB.get(`/requests/${r.id}`)).status).toBe(404);
    expect(((await asha.get('/requests/mine')).body.data as { id: string }[]).map((x) => x.id)).toContain(r.id);
  });

  it('needs a reason to reject, and lets the requester withdraw while it is open', async () => {
    const r = await raise(asha, ids.bonafide, 'Second bonafide');
    expect((await act(hod, r, 'reject', '   ')).status).toBe(422);
    const rej = await act(hod, r, 'reject', 'Already issued last week.');
    expect(rej.body.status).toBe('rejected');
    expect((await inbox(asha)).find((n) => n.title === 'Not approved: Second bonafide')).toMatchObject({ body: 'Already issued last week.' });

    const s = await raise(asha, ids.bonafide, 'Third bonafide');
    expect((await act(hod, s, 'withdraw')).status).toBe(403);
    const wd = await act(asha, s, 'withdraw');
    expect(wd.body.status).toBe('withdrawn');
    expect((await act(asha, wd.body, 'withdraw')).status).toBe(409);
  });

  it('lets the requester attach files that those who can see the request download', async () => {
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
    const send = (c: Client, id: string, body: Buffer, name: string) =>
      c.agent.post(`/api/v1/requests/${id}/files`).set('X-CSRF-Token', c.csrf).set('Content-Type', 'application/octet-stream')
        .set('X-File-Name', encodeURIComponent(name)).send(body);
    const bytes = (c: Client, url: string) =>
      c.agent.get(`/api/v1${url}`).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (x: Buffer) => chunks.push(x));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const r = await raise(asha, ids.bonafide, 'Bonafide for a passport');
    expect(r).toMatchObject({ files: [], canAttach: true });
    expect((await send(asha, r.id, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0xff, 0xfe]), 'x.exe')).status).toBe(422);
    expect((await send(hod, r.id, PDF, 'not mine.pdf')).status).toBe(404);
    const up = await send(asha, r.id, PDF, 'Fee receipt.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.files).toEqual([expect.objectContaining({ name: 'Fee receipt.pdf', kind: 'pdf', sizeBytes: PDF.length })]);
    expect(up.body.history.at(-1)).toMatchObject({ action: 'commented', comment: 'Attached a file: Fee receipt.pdf' });
    const fid = up.body.files[0].id as string;

    // The approver and the requester download it; others cannot.
    const dl = await bytes(hod, `/requests/${r.id}/files/${fid}`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(Buffer.compare(dl.body as Buffer, PDF)).toBe(0);
    expect((await bytes(asha, `/requests/${r.id}/files/${fid}`)).status).toBe(200);
    expect((await faculty.get(`/requests/${r.id}/files/${fid}`)).status).toBe(404);
    expect((await instB.get(`/requests/${r.id}/files/${fid}`)).status).toBe(404);

    // Five at most, and none once decided.
    for (let i = 0; i < 4; i++) expect((await send(asha, r.id, PDF, `page ${i}.pdf`)).status).toBe(201);
    const full = await send(asha, r.id, PDF, 'sixth.pdf');
    expect(full.body.detail).toMatch(/at most 5/);
    const cur = (await asha.get(`/requests/${r.id}`)).body;
    expect(cur.canAttach).toBe(false);
    const wd = await act(asha, cur, 'withdraw');
    expect(wd.body.status).toBe('withdrawn');
    expect((await send(asha, r.id, PDF, 'late.pdf')).status).toBe(409);
  });

  it('keeps the steps a request started with when the workflow changes', async () => {
    const r = await raise(asha, ids.bonafide, 'Bonafide for bus pass');
    const cur = (await instA.get(`/workflows?institutionId=${w.institutions.a}`)).body.data.find((x: { id: string }) => x.id === ids.wf);
    const upd = await instA.patch(`/workflows/${ids.wf}`, { name: 'Certificates', steps: [steps()[1]] }, cur.version);
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect(upd.body.steps).toHaveLength(1);
    expect((await asha.get(`/requests/${r.id}`)).body).toMatchObject({ stepCount: 2, currentStepName: 'Head of department' });
    const next = await raise(asha, ids.bonafide, 'Bonafide for library');
    expect(next).toMatchObject({ stepCount: 1, currentStepName: 'Office', assignees: ['instadmin-a'] });
    await instA.patch(`/workflows/${ids.wf}`, { name: 'Certificates', steps: steps() }, upd.body.version);
  });

  it('flags requests past their deadline once, and tells those who can act and the administrators', async () => {
    const r = await raise(faculty, ids.experience, 'Experience letter for visa');
    // Faculty A's department is known from their role, so their head of department decides.
    expect(r.assignees).toEqual(['hod-a']);
    await owner((c) => c.query(`update wfl.requests set due_at = now() - interval '1 hour' where id = $1`, [r.id]));
    const sweep = t.app.get(WorkflowService);
    expect(await sweep.sweep()).toBeGreaterThanOrEqual(1);
    expect(await sweep.sweep()).toBe(0);
    expect((await hod.get(`/requests/${r.id}`)).body.history.map((h: { action: string }) => h.action)).toEqual(['submitted', 'overdue']);
    expect((await inbox(hod)).some((n) => n.kind === 'workflow.overdue' && n.title === 'Overdue: Experience letter for visa')).toBe(true);
    expect((await inbox(instA)).some((n) => n.kind === 'workflow.overdue' && n.link === `/requests/${r.id}`)).toBe(true);
    const listed = (await instA.get(`/requests?institutionId=${w.institutions.a}&overdue=true`)).body.data as { id: string; overdue: boolean }[];
    expect(listed.map((x) => x.id)).toEqual([r.id]);
    expect((await faculty.get(`/requests?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instB.get(`/requests?institutionId=${w.institutions.a}`)).status).toBe(404);
    // Deciding the step starts the next step's clock afresh.
    const next = await act(hod, (await hod.get(`/requests/${r.id}`)).body, 'approve');
    expect(next.body).toMatchObject({ currentStep: 2, overdue: false });
  });

  it('audits definitions and requests', async () => {
    const rows = await owner(
      async (c) => (await c.query(`select distinct entity_type from ops.audit_logs where group_id = $1 and entity_type like 'wfl.%'`, [w.groups.g1])).rows.map((r) => r.entity_type),
    );
    expect(rows.sort()).toEqual(['wfl.request_files', 'wfl.request_types', 'wfl.requests', 'wfl.steps', 'wfl.workflows']);
  });
});
