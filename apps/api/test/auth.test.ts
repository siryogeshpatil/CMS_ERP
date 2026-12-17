import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { totpAt } from '../src/auth/crypto';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
});
afterAll(() => t.close());
beforeEach(() => t.limiter.reset());

const login = (email: string, password: string) => request(t.http).post('/api/v1/auth/login').send({ email, password });

describe('sign-in', () => {
  it('signs in with correct credentials and sets an httpOnly session cookie', async () => {
    const res = await login(w.users.facultyA.email, PASSWORD);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.find((c) => c.startsWith('ucmaqs_sid='))).toMatch(/HttpOnly/);
    expect(cookies.find((c) => c.startsWith('ucmaqs_csrf='))).not.toMatch(/HttpOnly/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await login(w.users.facultyA.email, 'not-the-password');
    const unknown = await login('nobody@example.test', 'not-the-password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.title).toBe(unknown.body.title);
    expect(wrong.headers['content-type']).toMatch('application/problem+json');
  });

  it('rejects requests without a session', async () => {
    const res = await request(t.http).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('returns the caller, scoped assignments and permissions from /auth/me', async () => {
    const c = await Client.signIn(t, w.users.facultyA);
    const me = await c.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(w.users.facultyA.email);
    expect(me.body.assignments).toEqual([
      expect.objectContaining({ role: 'faculty', scopeType: 'department', scopeId: w.departments.a }),
    ]);
    expect(me.body.permissions).toContain('org.department.view');
    expect(me.body.permissions).not.toContain('org.campus.manage');
  });
});

describe('lockout', () => {
  it('locks the account after 5 failures, refuses even the right password, and an admin can unlock it', async () => {
    const victim = w.users.hodA;
    for (let i = 0; i < 5; i++) expect((await login(victim.email, 'wrong-password-123')).status).toBe(401);
    expect((await login(victim.email, PASSWORD)).status).toBe(401);
    const locked = await owner((c) => c.query('select locked_until from iam.users where id = $1', [victim.id]));
    expect(locked.rows[0].locked_until).not.toBeNull();

    const admin = await Client.signIn(t, w.users.instAdminA);
    expect((await admin.post(`/iam/users/${victim.id}/unlock`)).status).toBe(200);
    expect((await login(victim.email, PASSWORD)).status).toBe(200);

    const events = await owner((c) =>
      c.query(`select action from ops.audit_logs where entity_id = $1 and action like 'auth.%' order by at`, [victim.id]),
    );
    expect(events.rows.map((r) => r.action)).toContain('auth.locked');
  });

  it('rate-limits repeated sign-in attempts from one address', async () => {
    const limited = await startApp({ AUTH_RATE_LIMIT_PER_MINUTE: '3' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) {
        codes.push((await request(limited.http).post('/api/v1/auth/login').send({ email: 'x@example.test', password: 'y' })).status);
      }
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes[3]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('CSRF and sessions', () => {
  it('refuses a state-changing request without the CSRF header', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const res = await c.agent.post(`/api/v1/iam/users/${w.users.facultyA.id}/unlock`).send({});
    expect(res.status).toBe(403);
    expect(res.body.type).toMatch(/csrf$/);
  });

  it('logout revokes the session', async () => {
    const c = await Client.signIn(t, w.users.facultyA);
    expect((await c.post('/auth/logout')).status).toBe(204);
    expect((await c.get('/auth/me')).status).toBe(401);
  });
});

describe('MFA', () => {
  it('requires a TOTP code at sign-in once enabled, and rejects a wrong code', async () => {
    const res = await login(w.users.instAdminA.email, PASSWORD);
    expect(res.body.status).toBe('mfa_required');
    const bad = await request(t.http)
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeToken: res.body.challengeToken, code: '000000' });
    expect(bad.status).toBe(401);
    const good = await request(t.http)
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeToken: res.body.challengeToken, code: totpAt(w.users.instAdminA.totpSecret!, Date.now()) });
    expect(good.status).toBe(200);
  });

  it('enrols a user in MFA after they prove a code', async () => {
    const c = await Client.signIn(t, w.users.noRoles);
    const start = await c.post('/auth/mfa/enroll');
    expect(start.status).toBe(200);
    expect(start.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect((await c.post('/auth/mfa/confirm', { code: '123456' })).status).toBe(422);
    expect((await c.post('/auth/mfa/confirm', { code: totpAt(start.body.secret, Date.now()) })).status).toBe(204);
    const next = await login(w.users.noRoles.email, PASSWORD);
    expect(next.body.status).toBe('mfa_required');
  });
});

describe('password reset', () => {
  it('emails a one-time link, sets the new password, and signs out other sessions', async () => {
    const u = w.users.platformNoMfa;
    const old = await Client.signIn(t, u);
    const res = await request(t.http).post('/api/v1/auth/password/forgot').send({ email: u.email });
    expect(res.status).toBe(202);
    const token = t.mailer.outbox.filter((m) => m.to === u.email).at(-1)!.data.token;

    const weak = await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'short' });
    expect(weak.status).toBe(422);
    const ok = await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'A-much-longer-passphrase-42' });
    expect(ok.status).toBe(204);
    const reuse = await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'Another-long-passphrase-43' });
    expect(reuse.status).toBe(400);

    expect((await old.get('/auth/me')).status).toBe(401);
    expect((await login(u.email, 'A-much-longer-passphrase-42')).status).toBe(200);
  });

  it('answers the same for unknown emails', async () => {
    const res = await request(t.http).post('/api/v1/auth/password/forgot').send({ email: 'ghost@example.test' });
    expect(res.status).toBe(202);
  });
});
