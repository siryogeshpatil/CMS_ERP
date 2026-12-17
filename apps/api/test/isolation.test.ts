import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUrl, Client, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
});
afterAll(() => t.close());

const ids = (body: { data: { id: string }[] }) => body.data.map((r) => r.id);

describe('institution isolation through the API (SRS test 1)', () => {
  it('an institution admin sees only their own institution', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const list = await c.get('/institutions?limit=200');
    expect(list.status).toBe(200);
    expect(ids(list.body)).toContain(w.institutions.a);
    expect(ids(list.body)).not.toContain(w.institutions.b);
    expect(ids(list.body)).not.toContain(w.institutions.c);
  });

  it('returns 404, not 403, for another institution, so its existence is not revealed', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    expect((await c.get(`/institutions/${w.institutions.b}`)).status).toBe(404);
    expect((await c.get(`/institutions/${w.institutions.c}`)).status).toBe(404);
    expect((await c.get(`/departments/${w.departments.b}`)).status).toBe(404);
  });

  it('cannot write into another institution', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const res = await c.post('/campuses', { institutionId: w.institutions.b, code: 'X1', name: 'Intruder campus' });
    expect(res.status).toBe(422);
    const res2 = await c.patch(`/departments/${w.departments.b}`, { name: 'Renamed' }, 1);
    expect(res2.status).toBe(404);
  });

  it('a group admin sees every institution of their group and none of another group', async () => {
    const c = await Client.signIn(t, w.users.groupAdmin);
    const list = await c.get('/institutions?limit=200');
    expect(ids(list.body)).toEqual(expect.arrayContaining([w.institutions.a, w.institutions.b]));
    expect(ids(list.body)).not.toContain(w.institutions.c);
    expect((await c.get(`/groups/${w.groups.g2}`)).status).toBe(404);
  });

  it('a department-scoped faculty member reads only their own department', async () => {
    const c = await Client.signIn(t, w.users.facultyA);
    expect((await c.get(`/departments/${w.departments.a}`)).status).toBe(200);
    expect((await c.get(`/departments/${w.departments.b}`)).status).toBe(404);
  });
});

describe('row-level security on its own (no application filter)', () => {
  async function asApp<T>(settings: Record<string, string>, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await c.query('begin');
      for (const [k, v] of Object.entries(settings)) await c.query('select set_config($1, $2, true)', [k, v]);
      return await fn(c);
    } finally {
      await c.query('rollback').catch(() => {});
      await c.end();
    }
  }

  it('returns no tenant rows when no context is set', async () => {
    const n = await asApp({}, async (c) => (await c.query('select count(*)::int as n from org.institutions')).rows[0].n);
    expect(n).toBe(0);
  });

  it('returns only the institutions named in the context, even with an unfiltered query', async () => {
    const rows = await asApp({ 'app.institution_ids': `{${w.institutions.a}}` }, async (c) =>
      (await c.query('select id from org.institutions')).rows.map((r) => r.id),
    );
    expect(rows).toEqual([w.institutions.a]);
  });

  it('refuses to insert a row for an institution outside the context', async () => {
    await expect(
      asApp({ 'app.institution_ids': `{${w.institutions.a}}` }, (c) =>
        c.query(`insert into org.campuses (group_id, institution_id, code, name) values ($1, $2, 'ZZ', 'Smuggled')`, [
          w.groups.g1,
          w.institutions.b,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the application role cannot delete organisation records or rewrite the audit log', async () => {
    await expect(
      asApp({ 'app.platform': 'on' }, (c) => c.query('delete from org.departments where id = $1', [w.departments.a])),
    ).rejects.toThrow(/permission denied/);
    await expect(asApp({ 'app.platform': 'on' }, (c) => c.query(`update ops.audit_logs set reason = 'x'`))).rejects.toThrow(
      /permission denied/,
    );
  });
});
