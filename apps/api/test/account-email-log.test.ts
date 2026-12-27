import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let email: string;

type Delivery = { id: string; kind: string; kindLabel: string; channel: string; status: string; to: string; recipient: string; lastError: string | null };
const log = async (c: Client) => (await c.get(`/notification-deliveries?institutionId=${w.institutions.a}&channel=email`)).body.data as Delivery[];
const mine = async (c: Client, kind: string) => (await log(c)).filter((d) => d.kind === kind && d.recipient === 'Log Test');

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  email = `log.test.${w.suffix.toLowerCase()}@example.test`;
});
afterAll(() => t?.close());

describe('account emails in the delivery log', () => {
  it('records an invite, sent, at the institution where the new account has its role, without the link', async () => {
    const created = await instA.post('/iam/users', { email, displayName: 'Log Test', assignment: { roleId: await w.roleId('faculty'), scopeType: 'department', scopeId: w.departments.a } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const [d] = await mine(instA, 'account.invite');
    expect(d).toMatchObject({ kindLabel: 'Account invite', channel: 'email', status: 'sent', to: `l***@${email.split('@')[1]}` });
    const token = t.mailer.outbox.find((m) => m.to === email && m.template === 'account_invite')!.data.token;
    expect(JSON.stringify(await log(instA))).not.toContain(token);
    expect((await instB.get(`/notification-deliveries?institutionId=${w.institutions.a}`)).status).toBe(404);
  });

  it('records password reset links, and a failure that cannot be sent again from the log', async () => {
    expect((await request(t.http).post('/api/v1/auth/password/forgot').send({ email })).status).toBe(202);
    expect(await mine(instA, 'account.password_reset')).toEqual([expect.objectContaining({ kindLabel: 'Password reset link', status: 'sent' })]);

    const send = t.mailer.send.bind(t.mailer);
    t.mailer.send = async () => {
      throw new Error('SMTP connection refused');
    };
    try {
      expect((await request(t.http).post('/api/v1/auth/password/forgot').send({ email })).status).toBe(202);
    } finally {
      t.mailer.send = send;
    }
    const failed = (await mine(instA, 'account.password_reset')).find((d) => d.status === 'failed')!;
    expect(failed.lastError).toBe('SMTP connection refused');
    const r = await instA.post(`/notification-deliveries/${failed.id}/retry`, {});
    expect(r.status).toBe(409);
    expect(r.body.detail).toContain('send a new invite or password reset link');
  });
});
