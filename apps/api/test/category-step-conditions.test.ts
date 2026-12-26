import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let accounts: Client;
let principal: Client;
const ids: Record<string, string> = {};

type Step = { seq: number; name: string; minAmount: number | null; categoryNames?: string[] | null };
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
      const email = `${role}.cat.${w.suffix.toLowerCase()}@example.test`;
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
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  ids.sc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: `SC${w.suffix}`.slice(0, 16), name: 'Scheduled Castes' })).body.id;
  ids.st = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: `ST${w.suffix}`.slice(0, 16), name: 'Scheduled Tribes' })).body.id;
  ids.obc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: `OB${w.suffix}`.slice(0, 16), name: 'Other Backward Classes' })).body.id;
  expect(ids.sc && ids.st && ids.obc).toBeTruthy();
  await owner(async (c) => {
    const inv = (await c.query('select id, enrolment_id from fin.invoices where number = $1', [`INV-EW-${w.suffix}`])).rows[0];
    ids.inv = inv.id;
    ids.enrolment = inv.enrolment_id;
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('principal', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
});

afterAll(() => t?.close());

describe('workflow steps that apply only to some students’ categories', () => {
  const steps = (cell: Record<string, unknown>) => [
    { name: 'Principal', roleId: ids.principal, scope: 'institution', slaHours: 48 },
    { name: 'Scholarship cell', roleId: ids.institution_admin, scope: 'institution', slaHours: 24, categoryIds: [ids.sc, ids.st], ...cell },
  ];
  const useWorkflow = async (id: string) => {
    const first = await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: id });
    if (first.status === 200) return;
    const cur = (await instA.get(`/fee-settings?institutionId=${w.institutions.a}`)).body;
    const r = await instA.putIf('/fee-settings', cur.version, { institutionId: w.institutions.a, concessionWorkflowId: id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const setCategory = (id: string | null) =>
    owner((c) => c.query('update stu.enrolments set category_id = $2 where id = $1', [ids.enrolment, id]));

  it('keeps the categories on a step, and refuses ones that do not fit', async () => {
    const base = { institutionId: w.institutions.a, name: 'Relief by category' };
    expect((await instA.post('/workflows', { ...base, steps: steps({ minDays: 2 }) })).status).toBe(422);
    expect((await instA.post('/workflows', { ...base, steps: steps({ categoryIds: [ids.sc, ids.sc] }) })).status).toBe(422);
    expect((await instA.post('/workflows', { ...base, steps: steps({ categoryIds: [crypto.randomUUID()] }) })).status).toBe(422);
    // Another group's category is not this institution's to use.
    const other = await owner(async (c) =>
      (await c.query(`insert into stu.reservation_categories (group_id, code, name) values ($1, $2, 'Elsewhere') returning id`, [w.groups.g2, `EX${w.suffix}`.slice(0, 16)])).rows[0].id,
    );
    expect((await instA.post('/workflows', { ...base, steps: steps({ categoryIds: [other] }) })).status).toBe(422);

    const wf = await instA.post('/workflows', { ...base, steps: steps({}) });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps[1]).toMatchObject({ name: 'Scholarship cell', categoryNames: ['Scheduled Castes', 'Scheduled Tribes'] });
    expect(wf.body.steps[1].categoryIds).toEqual([ids.sc, ids.st]);
    ids.wf = wf.body.id;
    // A step for some categories goes with an amount: OBC relief from ₹1,000.
    const both = await instA.post('/workflows', { ...base, name: 'Large OBC relief', steps: steps({ categoryIds: [ids.obc], minAmount: 1000 }) });
    expect(both.status, JSON.stringify(both.body)).toBe(201);
    ids.both = both.body.id;
    // Only categorised steps cannot serve request types, whose staff requests carry no category.
    const only = await instA.post('/workflows', { ...base, name: 'Cell only', steps: [steps({})[1]] });
    expect(only.status).toBe(201);
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Category letter', workflowId: only.body.id, requesters: 'staff' })).status).toBe(422);

    await useWorkflow(ids.wf);
  });

  it('adds the step only for a student of those categories', async () => {
    await setCategory(null);
    const none = await propose(await scheme('C1', 200), 'Second child at the college');
    const q1 = (await principal.get(`/requests/${none.workflowRequestId}`)).body;
    expect(q1.steps.map((s: Step) => s.name)).toEqual(['Principal']);
    expect((await act(principal, q1, 'approve')).body.status).toBe('approved');

    await setCategory(ids.st);
    const st = await propose(await scheme('C2', 300), 'Hardship after a flood');
    const q2 = (await principal.get(`/requests/${st.workflowRequestId}`)).body;
    expect(q2.steps.map((s: Step) => [s.seq, s.name])).toEqual([
      [1, 'Principal'],
      [2, 'Scholarship cell'],
    ]);
    expect(q2.steps[1].categoryNames).toEqual(['Scheduled Castes', 'Scheduled Tribes']);
    const b1 = await act(principal, q2, 'approve');
    expect(b1.body).toMatchObject({ status: 'in_progress', currentStepName: 'Scholarship cell' });
    expect((await act(instA, b1.body, 'approve')).body.status).toBe('approved');

    // The student's own category counts when the enrolment has none; the enrolment's wins when set.
    await setCategory(null);
    const sid = await owner(async (c) => (await c.query('update stu.students s set category_id = $2 from stu.enrolments e where e.id = $1 and s.id = e.student_id returning s.id', [ids.enrolment, ids.sc])).rows[0].id);
    const sc = await propose(await scheme('C3', 100), 'Category on the student');
    expect((await principal.get(`/requests/${sc.workflowRequestId}`)).body.steps.map((s: Step) => s.name)).toEqual(['Principal', 'Scholarship cell']);
    await setCategory(ids.obc);
    const obc = await propose(await scheme('C4', 150), 'Category on the enrolment');
    expect((await principal.get(`/requests/${obc.workflowRequestId}`)).body.steps.map((s: Step) => s.name)).toEqual(['Principal']);
    await owner((c) => c.query('update stu.students set category_id = null where id = $1', [sid]));
  });

  it('applies a category step with an amount only when both are met', async () => {
    await useWorkflow(ids.both);
    await setCategory(ids.obc);
    const small = await propose(await scheme('C5', 500), 'OBC, small');
    expect((await principal.get(`/requests/${small.workflowRequestId}`)).body.steps.map((s: Step) => s.name)).toEqual(['Principal']);
    const large = await propose(await scheme('C6', 1200), 'OBC, large');
    expect((await principal.get(`/requests/${large.workflowRequestId}`)).body.steps.map((s: Step) => s.name)).toEqual(['Principal', 'Scholarship cell']);
    await setCategory(ids.sc);
    const otherCat = await propose(await scheme('C7', 1300), 'SC, large');
    expect((await principal.get(`/requests/${otherCat.workflowRequestId}`)).body.steps.map((s: Step) => s.name)).toEqual(['Principal']);
    await setCategory(null);
  });
  it('adds it to a request a student of those categories raises, and leaves it out for staff', async () => {
    const email = `cat.${w.suffix.toLowerCase()}@student.test`;
    const studentId = await owner(async (c) => {
      const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.enrolment])).rows[0].student_id;
      await c.query('update stu.students set email = $2 where id = $1', [id, email]);
      return id;
    });
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${studentId}/portal-access`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'Student-passphrase-2026' })).status).toBe(204);
    const student = await Client.signIn(t, { id: g.body.userId, email }, 'Student-passphrase-2026');
    const type = await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Scholarship letter', workflowId: ids.wf, requesters: 'everyone' });
    expect(type.status, JSON.stringify(type.body)).toBe(201);
    const raise = async (c: Client) => {
      const r = await c.post('/requests', { requestTypeId: type.body.id, title: 'Letter for the scholarship portal', details: '' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return (await principal.get(`/requests/${r.body.id}`)).body.steps.map((s: Step) => s.name);
    };
    await setCategory(ids.sc);
    expect(await raise(student)).toEqual(['Principal', 'Scholarship cell']);
    await setCategory(null);
    expect(await raise(student)).toEqual(['Principal']);
    expect(await raise(accounts)).toEqual(['Principal']);
  });
});
