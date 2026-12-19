import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let accounts: Client;
let principal: Client;
let vice: Client;
const ids: Record<string, string> = {};

const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const invoice = async () => (await instA.get(`/fee-invoices/${ids.inv}`)).body;
const relief = async (id: string) => (await instA.get(`/fee-concessions?institutionId=${w.institutions.a}`)).body.data.find((x: { id: string }) => x.id === id);
const propose = async (schemeId: string, reason: string) => {
  const r = await accounts.post(`/fee-invoices/${ids.inv}/concessions`, { schemeId, reason, reference: 'ORDER-17' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.concessions.find((c: { schemeId: string }) => c.schemeId === schemeId);
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  await seedClass(t, w);
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  // People with MFA, as deciding fee relief needs it; they share instadmin-a's password and authenticator secret.
  const person = (name: string, role: string, mfa = true) =>
    owner(async (c) => {
      const email = `${role}.${mfa ? 'm' : 'n'}.cw.${w.suffix.toLowerCase()}@example.test`;
      const id = (
        await c.query(
          `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
           select $1, $2, password_hash, $4 and mfa_enabled, case when $4 then mfa_secret_enc end from iam.users where id = $3 returning id`,
          [email, name, w.users.instAdminA.id, mfa],
        )
      ).rows[0].id;
      await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
        id, await w.roleId(role), w.groups.g1, w.institutions.a,
      ]);
      return { id, email, totpSecret: mfa ? w.users.instAdminA.totpSecret : undefined };
    });
  accounts = await Client.signIn(t, await person('Arun Accounts', 'accounts_officer'));
  principal = await Client.signIn(t, await person('Prakash Principal', 'principal'));
  vice = await Client.signIn(t, await person('Vimala Vice-principal', 'principal', false));
  await owner(async (c) => {
    ids.inv = (await c.query('select id from fin.invoices where number = $1', [`INV-EW-${w.suffix}`])).rows[0].id;
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('principal', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
  for (const k of ['D1', 'D2', 'D3', 'D4']) {
    const s = await instA.post('/fee-schemes', { institutionId: w.institutions.a, code: k, name: `Discount ${k}`, kind: 'discount', fundedBy: 'institution', basis: 'fixed', value: 500 });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    ids[k] = s.body.id;
  }
});

afterAll(() => t?.close());

describe('fee relief through an approval workflow', () => {
  it('keeps deciding relief directly until a workflow is chosen in the fee settings', async () => {
    expect((await instA.get(`/fee-settings?institutionId=${w.institutions.a}`)).body).toMatchObject({ version: null, concessionWorkflowId: null });
    const before = await propose(ids.D1, 'Before the workflow');
    expect(before).toMatchObject({ status: 'pending', workflowRequestId: null });

    const wf = await instA.post('/workflows', {
      institutionId: w.institutions.a, name: 'Fee relief approval',
      steps: [
        { name: 'Principal', roleId: ids.principal, scope: 'institution', slaHours: 48 },
        { name: 'Management office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24 },
      ],
    });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    ids.wf = wf.body.id;
    const other = await (await Client.signIn(t, w.users.instAdminB)).post('/workflows', {
      institutionId: w.institutions.b, name: 'Elsewhere', steps: [{ name: 'Office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24 }],
    });
    expect((await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: other.body.id })).status).toBe(422);
    expect((await faculty.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: ids.wf })).status).toBe(403);
    expect((await principal.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: ids.wf })).status).toBe(403);
    const s = await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: ids.wf });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ version: 1, concessionWorkflowId: ids.wf, concessionWorkflowName: 'Fee relief approval' });
    expect((await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: null })).status).toBe(428);
    expect((await (await Client.signIn(t, w.users.instAdminB)).get(`/fee-settings?institutionId=${w.institutions.a}`)).status).toBe(404);

    const d = await principal.postIf(`/fee-concessions/${before.id}/decide`, before.version, { decision: 'approved' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.status).toBe('approved');
  });

  it('sends new relief through each step and approves it after the last', async () => {
    const c = await propose(ids.D2, 'Second child at the college');
    expect(c).toMatchObject({ status: 'pending', workflowStatus: 'in_progress', workflowStep: 'Principal' });
    ids.req = c.workflowRequestId;
    expect((await principal.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved' })).status).toBe(409);

    const q = (await principal.get('/requests/approvals')).body.data.find((x: { id: string }) => x.id === ids.req);
    expect(q).toMatchObject({ typeName: 'Fee relief', requesterName: 'Arun Accounts', currentStepName: 'Principal' });
    expect(q.title).toBe(`Discount D2 · ₹500.00 on INV-EW-${w.suffix} (${q.title.match(/\((.*)\)$/)[1]})`);
    expect(q.title).not.toMatch(/Chitra/);
    expect((await instA.get('/requests/approvals')).body.data.map((x: { id: string }) => x.id)).not.toContain(ids.req);
    expect((await act(accounts, q, 'withdraw')).status).toBe(409);
    expect((await accounts.get(`/requests/${ids.req}`)).body.canWithdraw).toBe(false);
    const noMfa = await act(vice, q, 'approve');
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.type).toMatch(/mfa-required/);

    const a1 = await act(principal, q, 'approve', 'Sanctioned');
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    expect((await relief(c.id)).workflowStep).toBe('Management office');
    expect((await invoice()).concession).toBe(500);
    const a2 = await act(instA, a1.body, 'approve');
    expect(a2.status, JSON.stringify(a2.body)).toBe(200);
    expect(a2.body.status).toBe('approved');
    expect(await relief(c.id)).toMatchObject({ status: 'approved', workflowStatus: 'approved', workflowStep: null, decidedBy: 'instadmin-a' });
    expect(await invoice()).toMatchObject({ concession: 1000, balance: 4000 });
    const notes = (await accounts.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === 'workflow.decision');
    expect(notes[0].title).toMatch(/^Approved: Discount D2/);
  });

  it('rejects the relief with the step’s reason', async () => {
    const c = await propose(ids.D3, 'Asked by the parent');
    const q = (await principal.get(`/requests/${c.workflowRequestId}`)).body;
    expect((await act(principal, q, 'reject', 'No sanction order on file')).status).toBe(200);
    expect(await relief(c.id)).toMatchObject({ status: 'rejected', decisionNote: 'No sanction order on file', workflowStatus: 'rejected', decidedBy: 'Prakash Principal' });
    expect((await invoice()).concession).toBe(1000);
  });

  it('will not approve relief on an invoice cancelled meanwhile', async () => {
    const c = await propose(ids.D4, 'Hardship case');
    const q = (await principal.get(`/requests/${c.workflowRequestId}`)).body;
    const a1 = await act(principal, q, 'approve');
    const inv = await invoice();
    expect((await instA.postIf(`/fee-invoices/${ids.inv}/cancel`, inv.version, { reason: 'Raised in error' })).status).toBe(200);
    const a2 = await act(instA, a1.body, 'approve');
    expect(a2.status).toBe(409);
    expect(a2.body.detail).toMatch(/cancelled/);
    expect((await relief(c.id)).status).toBe('pending');
    const r = await act(instA, a1.body, 'reject', 'Invoice was cancelled');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await relief(c.id)).status).toBe('rejected');
  });
});
