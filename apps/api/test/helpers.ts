import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { encryptField, hashPassword, newTotpSecret, totpAt } from '../src/auth/crypto';
import { Mailer, type DevMailer } from '../src/auth/mailer';
import { RateLimiter } from '../src/auth/rate-limit';
import { loadConfig, type AppConfig } from '../src/common/config';
import { TEST_DB, urlFor } from './global-setup';

process.env.NODE_ENV = 'test';

export const PASSWORD = 'Correct-Horse-Battery-9';
const KEY = randomBytes(32).toString('base64');
export const FILES_DIR = path.join(os.tmpdir(), `ucmaqs-files-${process.pid}`);

export const ownerUrl = () => urlFor('ucmaqs_owner', 'ucmaqs_owner_dev', TEST_DB);
export const appUrl = () => urlFor('ucmaqs_app', 'ucmaqs_app_dev', TEST_DB);

export function testConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  return loadConfig({
    DATABASE_URL: appUrl(),
    FIELD_ENCRYPTION_KEY: KEY,
    COOKIE_SECURE: 'false',
    AUTH_RATE_LIMIT_PER_MINUTE: '1000',
    FILE_STORAGE_DIR: FILES_DIR,
    NOTIFY_DISPATCH_SECONDS: '0',
    REPORT_SCHEDULE_SECONDS: '0',
    ...overrides,
  });
}

export interface TestApp {
  app: INestApplication;
  http: ReturnType<INestApplication['getHttpServer']>;
  mailer: DevMailer;
  limiter: RateLimiter;
  close(): Promise<void>;
}

export async function startApp(overrides: Partial<Record<string, string>> = {}): Promise<TestApp> {
  const app = await createApp(testConfig(overrides));
  await app.init();
  return {
    app,
    http: app.getHttpServer(),
    mailer: app.get(Mailer) as DevMailer,
    limiter: app.get(RateLimiter),
    close: () => app.close(),
  };
}

/** Direct database access as the table owner (bypasses RLS) for fixtures and assertions. */
export async function owner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export interface SeededUser {
  id: string;
  email: string;
  totpSecret?: string;
}

/**
 * A small world for one test file. Every code carries a random suffix so test
 * files can share the database without colliding.
 *
 *   Group G1: institutions A (campus A1, department A-COM) and B
 *   Group G2: institution C
 */
export async function seedWorld() {
  const s = randomBytes(3).toString('hex').toUpperCase();
  return owner(async (c) => {
    const roleIds = new Map<string, string>(
      (await c.query('select code, id from iam.roles where group_id is null')).rows.map((r) => [r.code, r.id]),
    );
    const roleId = async (code: string) => roleIds.get(code)!;
    const one = async (sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0].id as string;
    const g1 = await one(`insert into org.groups (code, name) values ($1, $2) returning id`, [`G1${s}`, `Group One ${s}`]);
    const g2 = await one(`insert into org.groups (code, name) values ($1, $2) returning id`, [`G2${s}`, `Group Two ${s}`]);
    const inst = (g: string, code: string) =>
      one(`insert into org.institutions (group_id, code, name) values ($1, $2, $3) returning id`, [g, `${code}${s}`, `College ${code} ${s}`]);
    const a = await inst(g1, 'A');
    const b = await inst(g1, 'B');
    const cInst = await inst(g2, 'C');
    const campusA1 = await one(
      `insert into org.campuses (group_id, institution_id, code, name) values ($1, $2, 'A1', 'Main campus') returning id`,
      [g1, a],
    );
    const deptA = await one(
      `insert into org.departments (group_id, institution_id, campus_id, code, name)
       values ($1, $2, $3, 'COM', 'Commerce') returning id`,
      [g1, a, campusA1],
    );
    const deptB = await one(
      `insert into org.departments (group_id, institution_id, code, name) values ($1, $2, 'SCI', 'Science') returning id`,
      [g1, b],
    );

    const hash = await hashPassword(PASSWORD);
    const user = async (label: string, opts: { mfa?: boolean } = {}): Promise<SeededUser> => {
      const email = `${label}.${s.toLowerCase()}@example.test`;
      const secret = opts.mfa ? newTotpSecret() : undefined;
      const id = await one(
        `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
         values ($1, $2, $3, $4, $5) returning id`,
        [email, label, hash, !!secret, secret ? encryptField(secret, KEY) : null],
      );
      return { id, email, totpSecret: secret };
    };
    const assign = async (u: SeededUser, role: string, scopeType: string, scope: { group?: string; inst?: string; scopeId?: string }) => {
      await c.query(
        `insert into iam.user_role_assignments (user_id, role_id, scope_type, scope_id, group_id, institution_id)
         values ($1, $2, $3, $4, $5, $6)`,
        [u.id, await roleId(role), scopeType, scope.scopeId ?? null, scope.group ?? null, scope.inst ?? null],
      );
    };

    const platform = await user('platform', { mfa: true });
    await assign(platform, 'super_admin', 'platform', {});
    const platformNoMfa = await user('platform-nomfa');
    await assign(platformNoMfa, 'super_admin', 'platform', {});
    const groupAdmin = await user('groupadmin', { mfa: true });
    await assign(groupAdmin, 'group_admin', 'group', { group: g1 });
    const instAdminA = await user('instadmin-a', { mfa: true });
    await assign(instAdminA, 'institution_admin', 'institution', { group: g1, inst: a });
    const instAdminB = await user('instadmin-b', { mfa: true });
    await assign(instAdminB, 'institution_admin', 'institution', { group: g1, inst: b });
    const instAdminC = await user('instadmin-c', { mfa: true });
    await assign(instAdminC, 'institution_admin', 'institution', { group: g2, inst: cInst });
    const facultyA = await user('faculty-a');
    await assign(facultyA, 'faculty', 'department', { group: g1, inst: a, scopeId: deptA });
    const hodA = await user('hod-a');
    await assign(hodA, 'hod', 'department', { group: g1, inst: a, scopeId: deptA });
    const noRoles = await user('noroles');

    return {
      suffix: s,
      groups: { g1, g2 },
      institutions: { a, b, c: cInst },
      campuses: { a1: campusA1 },
      departments: { a: deptA, b: deptB },
      users: { platform, platformNoMfa, groupAdmin, instAdminA, instAdminB, instAdminC, facultyA, hodA, noRoles },
      roleId,
    };
  });
}

export type World = Awaited<ReturnType<typeof seedWorld>>;

/** A signed-in client: keeps cookies and sends the CSRF header on writes. */
export class Client {
  csrf = '';
  readonly agent: ReturnType<typeof request.agent>;

  constructor(http: TestApp['http']) {
    this.agent = request.agent(http);
  }

  static async signIn(t: TestApp, u: SeededUser, password = PASSWORD): Promise<Client> {
    const c = new Client(t.http);
    const res = await c.agent.post('/api/v1/auth/login').send({ email: u.email, password });
    if (res.body.status === 'mfa_required') {
      if (!u.totpSecret) throw new Error('MFA required but no secret');
      const v = await c.agent
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken: res.body.challengeToken, code: totpAt(u.totpSecret, Date.now()) });
      if (v.status !== 200) throw new Error(`MFA verify failed: ${v.status} ${JSON.stringify(v.body)}`);
      c.csrf = v.body.csrfToken;
    } else {
      if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
      c.csrf = res.body.csrfToken;
    }
    return c;
  }

  get(url: string) {
    return this.agent.get(`/api/v1${url}`);
  }
  post(url: string, body?: object) {
    return this.agent.post(`/api/v1${url}`).set('X-CSRF-Token', this.csrf).send(body ?? {});
  }
  put(url: string, body?: object) {
    return this.agent.put(`/api/v1${url}`).set('X-CSRF-Token', this.csrf).send(body ?? {});
  }
  putIf(url: string, version: number | string, body?: object) {
    return this.agent.put(`/api/v1${url}`).set('X-CSRF-Token', this.csrf).set('If-Match', `"${version}"`).send(body ?? {});
  }
  del(url: string, version?: number | string) {
    const r = this.agent.delete(`/api/v1${url}`).set('X-CSRF-Token', this.csrf);
    if (version !== undefined) r.set('If-Match', `"${version}"`);
    return r.send();
  }
  postIf(url: string, version: number | string, body?: object, reason?: string) {
    const r = this.agent.post(`/api/v1${url}`).set('X-CSRF-Token', this.csrf).set('If-Match', `"${version}"`);
    if (reason) r.set('X-Reason', encodeURIComponent(reason));
    return r.send(body ?? {});
  }
  patch(url: string, body: object, version?: number | string) {
    const r = this.agent.patch(`/api/v1${url}`).set('X-CSRF-Token', this.csrf);
    if (version !== undefined) r.set('If-Match', `"${version}"`);
    return r.send(body);
  }
}
