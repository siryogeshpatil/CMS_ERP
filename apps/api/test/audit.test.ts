import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlFor, TEST_DB } from './global-setup';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
});
afterAll(() => t.close());

describe('audit log', () => {
  it('records who changed what, with before and after values, and hides secrets', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const dept = await c.post('/departments', { institutionId: w.institutions.a, code: 'AUD', name: 'Audit Dept' });
    await c.agent
      .patch(`/api/v1/departments/${dept.body.id}`)
      .set('X-CSRF-Token', c.csrf)
      .set('If-Match', '"1"')
      .set('X-Reason', 'Renamed by board resolution 12')
      .send({ name: 'Audit and Assurance' });

    const log = await c.get(`/audit-logs?entityId=${dept.body.id}`);
    expect(log.status).toBe(200);
    const [update, insert] = log.body.data;
    expect(insert).toMatchObject({ action: 'insert', actorId: w.users.instAdminA.id, institutionId: w.institutions.a });
    expect(update).toMatchObject({ action: 'update', reason: 'Renamed by board resolution 12' });
    expect(update.before.name).toBe('Audit Dept');
    expect(update.after.name).toBe('Audit and Assurance');

    const userRows = await owner((db) =>
      db.query(`select before, after from ops.audit_logs where entity_type = 'iam.users' and after is not null`),
    );
    for (const r of userRows.rows) {
      expect(r.after).not.toHaveProperty('password_hash');
      expect(r.after).not.toHaveProperty('mfa_secret_enc');
    }
  });

  it('shows each institution only its own audit entries', async () => {
    const cAdmin = await Client.signIn(t, w.users.instAdminC);
    const log = await cAdmin.get('/audit-logs?limit=200');
    expect(log.status).toBe(200);
    expect(log.body.data.length).toBeGreaterThan(0);
    for (const e of log.body.data) expect(e.institutionId).toBe(w.institutions.c);
  });

  it('cannot be modified even by the table owner', async () => {
    await expect(owner((db) => db.query(`update ops.audit_logs set reason = 'tampered'`))).rejects.toThrow(/append-only/);
    await expect(owner((db) => db.query(`delete from ops.audit_logs`))).rejects.toThrow(/append-only/);
  });

  it('detects tampering through the hash chain', async () => {
    const platform = await Client.signIn(t, w.users.platform);
    expect((await platform.get('/audit-logs/verify')).body).toEqual({ intact: true });

    // Simulate an attacker with superuser rights who bypasses the append-only trigger.
    const su = new pg.Client({ connectionString: urlFor('postgres', '', TEST_DB) });
    await su.connect();
    try {
      const victim = await su.query(`select id from ops.audit_logs where action = 'insert' order by at desc limit 1`);
      await su.query(`set session_replication_role = replica`);
      await su.query(`update ops.audit_logs set reason = 'rewritten' where id = $1`, [victim.rows[0].id]);
      await su.query(`set session_replication_role = origin`);
      const result = await platform.get('/audit-logs/verify');
      expect(result.body.intact).toBe(false);
      expect(result.body.brokenId).toBe(victim.rows[0].id);
      // Put it back so later runs start clean.
      await su.query(`set session_replication_role = replica`);
      await su.query(`update ops.audit_logs set reason = null where id = $1`, [victim.rows[0].id]);
      await su.query(`set session_replication_role = origin`);
    } finally {
      await su.end();
    }
    expect((await platform.get('/audit-logs/verify')).body).toEqual({ intact: true });
  });

  it('only platform administrators can run the full verification', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    expect((await c.get('/audit-logs/verify')).status).toBe(403);
  });
});
