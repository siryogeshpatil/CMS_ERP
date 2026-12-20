import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let accounts: Client;
let principal: Client;
const ids: Record<string, string> = {};

type Step = { seq: number; name: string; minAmount: number | null };
const act = (c: Client, r: { id: string; version: number }, action: string, comment?: string) =>
  c.agent
    .post(`/api/v1/requests/${r.id}/actions`)
    .set('X-CSRF-Token', c.csrf)
    .set('If-Match', `"${r.version}"`)
    .send(comment === undefined ? { action } : { action, comment });
const scheme = async (k: string, value: number) => {
  const s = await instA.post('/fee-schemes', { institutionId: w.institutions.a, code: k, name: `Discount ${k}`, kind: 'discount', fundedBy: 'institution', basis: 'fixed', value });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  return s.body.id as string;
};
const propose = async (schemeId: string, reason: string) => {
  const r = await accounts.post(`/fee-invoices/${ids.inv}/concessions`, { schemeId, reason });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.concessions.find((c: { schemeId: string }) => c.schemeId === schemeId);
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  await seedClass(t, w);
  instA = await Client.signIn(t, w.users.instAdminA);
  // People with MFA, as deciding fee relief needs it; they share instadmin-a's password and authenticator secret.
  const person = (name: string, role: string) =>
    owner(async (c) => {
      const email = `${role}.sc.${w.suffix.toLowerCase()}@example.test`;
      const id = (
        await c.query(
          `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
           select $1, $2, password_hash, mfa_enabled, mfa_secret_enc from iam.users where id = $3 returning id`,
          [email, name, w.users.instAdminA.id],
        )
      ).rows[0].id;
      await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
        id, await w.roleId(role), w.groups.g1, w.institutions.a,
      ]);
      return { id, email, totpSecret: w.users.instAdminA.totpSecret };
    });
  accounts = await Client.signIn(t, await person('Arun Accounts', 'accounts_officer'));
  principal = await Client.signIn(t, await person('Prakash Principal', 'principal'));
  await owner(async (c) => {
    ids.inv = (await c.query('select id from fin.invoices where number = $1', [`INV-EW-${w.suffix}`])).rows[0].id;
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('principal', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
});

afterAll(() => t?.close());

describe('workflow steps that apply only from an amount', () => {
  it('keeps a threshold on a step, and refuses one a request type could never meet', async () => {
    const steps = (trustee: number | null) => [
      { name: 'Principal', roleId: ids.principal, scope: 'institution', slaHours: 48 },
      { name: 'Management office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24, minAmount: trustee },
    ];
    const base = { institutionId: w.institutions.a, name: 'Fee relief', steps: steps(1000) };
    expect((await instA.post('/workflows', { ...base, steps: steps(0) })).status).toBe(422);
    expect((await instA.post('/workflows', { ...base, steps: steps(10.005) })).status).toBe(422);
    const wf = await instA.post('/workflows', base);
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps.map((s: Step) => [s.seq, s.name, s.minAmount])).toEqual([
      [1, 'Principal', null],
      [2, 'Management office', 1000],
    ]);
    ids.wf = wf.body.id;

    // A workflow whose every step has a threshold cannot serve request types, which carry no amount.
    const big = await instA.post('/workflows', {
      institutionId: w.institutions.a, name: 'Large relief only',
      steps: [{ name: 'Management office', roleId: ids.institution_admin, scope: 'institution', slaHours: 24, minAmount: 2000 }],
    });
    expect(big.status, JSON.stringify(big.body)).toBe(201);
    ids.big = big.body.id;
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Fee letter', workflowId: ids.big, requesters: 'staff' })).status).toBe(422);
    const type = await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Fee letter', workflowId: ids.wf, requesters: 'staff' });
    expect(type.status, JSON.stringify(type.body)).toBe(201);
    const cur = (await instA.get(`/workflows?institutionId=${w.institutions.a}`)).body.data.find((x: { id: string }) => x.id === ids.wf);
    const all = await instA.patch(`/workflows/${ids.wf}`, { name: 'Fee relief', steps: steps(1000).map((s) => ({ ...s, minAmount: 500 })) }, cur.version);
    expect(all.status).toBe(422);
    // The request type's requests skip the step with a threshold.
    const avail = (await accounts.get('/requests/available')).body.data.find((x: { name: string }) => x.name === 'Fee letter');
    expect(avail.steps).toBe(1);

    expect((await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: ids.wf })).status).toBe(200);
  });

  it('leaves the step out below the threshold and keeps it from the threshold up', async () => {
    const small = await propose(await scheme('S500', 500), 'Second child at the college');
    const q1 = (await principal.get(`/requests/${small.workflowRequestId}`)).body;
    expect(q1.amount).toBe(500);
    expect(q1.steps.map((s: Step) => s.name)).toEqual(['Principal']);
    const a1 = await act(principal, q1, 'approve');
    expect(a1.status, JSON.stringify(a1.body)).toBe(200);
    expect(a1.body.status).toBe('approved');

    const large = await propose(await scheme('L1000', 1000), 'Hardship after a flood');
    const q2 = (await principal.get(`/requests/${large.workflowRequestId}`)).body;
    expect(q2.steps.map((s: Step) => [s.seq, s.name, s.minAmount])).toEqual([
      [1, 'Principal', null],
      [2, 'Management office', 1000],
    ]);
    const b1 = await act(principal, q2, 'approve');
    expect(b1.body).toMatchObject({ status: 'in_progress', currentStepName: 'Management office' });
    const b2 = await act(instA, b1.body, 'approve');
    expect(b2.body.status).toBe('approved');
    expect((await instA.get(`/fee-invoices/${ids.inv}`)).body.concession).toBe(1500);
  });

  it('decides relief directly when no step of the workflow applies to it', async () => {
    expect((await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: ids.big })).status).toBe(428);
    const cur = (await instA.get(`/fee-settings?institutionId=${w.institutions.a}`)).body;
    const s = await instA.agent
      .put('/api/v1/fee-settings')
      .set('X-CSRF-Token', instA.csrf)
      .set('If-Match', `"${cur.version}"`)
      .send({ institutionId: w.institutions.a, concessionWorkflowId: ids.big });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const c = await propose(await scheme('S300', 300), 'Staff ward');
    expect(c).toMatchObject({ status: 'pending', workflowRequestId: null });
    const d = await principal.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
  });
});
