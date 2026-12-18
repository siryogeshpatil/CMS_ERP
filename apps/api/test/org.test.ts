import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
});
afterAll(() => t.close());

describe('groups', () => {
  it('a platform admin must have signed in with MFA to create a group', async () => {
    const noMfa = await Client.signIn(t, w.users.platformNoMfa);
    const refused = await noMfa.post('/groups', { code: `N${w.suffix}`, name: 'New group' });
    expect(refused.status).toBe(403);
    expect(refused.body.type).toMatch(/mfa-required$/);

    const mfa = await Client.signIn(t, w.users.platform);
    const ok = await mfa.post('/groups', { code: `N${w.suffix}`, name: 'New group' });
    expect(ok.status).toBe(201);
    expect(ok.headers.etag).toBe('"1"');
  });

  it('a group admin cannot create groups', async () => {
    const c = await Client.signIn(t, w.users.groupAdmin);
    expect((await c.post('/groups', { code: `X${w.suffix}`, name: 'Nope' })).status).toBe(403);
  });
});

describe('institutions, campuses and departments', () => {
  it('a group admin creates an institution, campus and department in their group', async () => {
    const c = await Client.signIn(t, w.users.groupAdmin);
    const inst = await c.post('/institutions', {
      groupId: w.groups.g1,
      code: `D${w.suffix}`,
      name: 'College D',
      address: { city: 'Pune', state: 'Maharashtra', pincode: '411001' },
    });
    expect(inst.status).toBe(201);
    expect(inst.body).toMatchObject({ groupId: w.groups.g1, timezone: 'Asia/Kolkata', status: 'active' });

    // Renaming changes only the name: the address, type and time zone stay as they were.
    const tz = await c.patch(`/institutions/${inst.body.id}`, { timezone: 'Asia/Dubai', institutionType: 'university' }, inst.body.version);
    const renamed = await c.patch(`/institutions/${inst.body.id}`, { name: 'College D (Autonomous)' }, tz.body.version);
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'College D (Autonomous)', timezone: 'Asia/Dubai', institutionType: 'university', address: { city: 'Pune' } });

    const campus = await c.post('/campuses', { institutionId: inst.body.id, code: 'MAIN', name: 'Main campus' });
    expect(campus.status).toBe(201);
    expect(campus.body.groupId).toBe(w.groups.g1);

    const dept = await c.post('/departments', { institutionId: inst.body.id, campusId: campus.body.id, code: 'MGMT', name: 'Management' });
    expect(dept.status).toBe(201);
  });

  it('a group admin cannot create an institution in another group', async () => {
    const c = await Client.signIn(t, w.users.groupAdmin);
    const res = await c.post('/institutions', { groupId: w.groups.g2, code: `E${w.suffix}`, name: 'Elsewhere' });
    expect(res.status).toBe(403);
  });

  it('rejects a duplicate code with 409 and invalid input with 422 and field errors', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const dup = await c.post('/departments', { institutionId: w.institutions.a, code: 'COM', name: 'Commerce again' });
    expect(dup.status).toBe(409);
    const bad = await c.post('/departments', { institutionId: w.institutions.a, code: 'has space', name: 'X', extra: 1 });
    expect(bad.status).toBe(422);
    expect(bad.body.errors.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(['code', 'name']));
  });

  it('requires If-Match on update and refuses a stale version', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const url = `/departments/${w.departments.a}`;
    const current = await c.get(url);
    expect((await c.patch(url, { name: 'Commerce and Management' })).status).toBe(428);
    const v = Number(current.headers.etag.replaceAll('"', ''));
    const ok = await c.patch(url, { name: 'Commerce and Management' }, v);
    expect(ok.status).toBe(200);
    expect(ok.headers.etag).toBe(`"${v + 1}"`);
    expect((await c.patch(url, { name: 'Stale write' }, v)).status).toBe(412);
  });

  it('deactivates instead of deleting', async () => {
    const c = await Client.signIn(t, w.users.instAdminA);
    const camp = await c.post('/campuses', { institutionId: w.institutions.a, code: 'OLD', name: 'Old campus' });
    const off = await c.patch(`/campuses/${camp.body.id}`, { status: 'inactive' }, 1);
    expect(off.status).toBe(200);
    expect(off.body.status).toBe('inactive');
    const list = await c.get(`/campuses?institutionId=${w.institutions.a}&status=inactive`);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(camp.body.id);
  });

  it('a faculty member cannot manage campuses', async () => {
    const c = await Client.signIn(t, w.users.facultyA);
    expect((await c.post('/campuses', { institutionId: w.institutions.a, code: 'F1', name: 'Faculty campus' })).status).toBe(403);
  });

  it('paginates with a cursor', async () => {
    const c = await Client.signIn(t, w.users.groupAdmin);
    const first = await c.get('/institutions?limit=1');
    expect(first.body.data).toHaveLength(1);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await c.get(`/institutions?limit=1&cursor=${first.body.nextCursor}`);
    expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
  });
});

describe('universities and affiliations', () => {
  it('records affiliations, refuses overlaps, and keeps history', async () => {
    const platform = await Client.signIn(t, w.users.platform);
    const uni = await platform.post('/universities', {
      authorityType: 'university',
      code: `SPPU${w.suffix}`,
      name: 'Savitribai Phule Pune University',
      state: 'Maharashtra',
    });
    expect(uni.status).toBe(201);

    const c = await Client.signIn(t, w.users.instAdminA);
    // Platform-wide universities are visible to every group.
    expect((await c.get(`/universities/${uni.body.id}`)).status).toBe(200);
    // An institution admin cannot create platform-wide authorities.
    expect((await c.post('/universities', { authorityType: 'board', code: `MSB${w.suffix}`, name: 'State Board' })).status).toBe(403);

    const aff = await c.post('/affiliations', {
      institutionId: w.institutions.a,
      authorityId: uni.body.id,
      affiliationNo: 'PU/AFF/2024/117',
      validFrom: '2024-06-01',
      validTo: '2027-05-31',
      sanctionedIntake: 360,
    });
    expect(aff.status).toBe(201);

    const overlap = await c.post('/affiliations', {
      institutionId: w.institutions.a,
      authorityId: uni.body.id,
      affiliationNo: 'PU/AFF/2026/009',
      validFrom: '2026-06-01',
    });
    expect(overlap.status).toBe(409);

    const badDates = await c.post('/affiliations', {
      institutionId: w.institutions.a,
      authorityId: uni.body.id,
      affiliationNo: 'X',
      validFrom: '2030-01-01',
      validTo: '2029-01-01',
    });
    expect(badDates.status).toBe(422);

    const renewed = await c.agent
      .patch(`/api/v1/affiliations/${aff.body.id}`)
      .set('X-CSRF-Token', c.csrf)
      .set('If-Match', '"1"')
      .set('X-Reason', 'Extension letter PU/EXT/2027/4')
      .send({ validTo: '2028-05-31' });
    expect(renewed.status).toBe(200);

    const history = await c.get(`/affiliations/${aff.body.id}/history`);
    expect(history.body.data.map((h: { action: string }) => h.action)).toEqual(['insert', 'update']);
    expect(history.body.data[1].before.valid_to).toBe('2027-05-31');
    expect(history.body.data[1].after.valid_to).toBe('2028-05-31');
    expect(history.body.data[1].reason).toBe('Extension letter PU/EXT/2027/4');

    const expiring = await c.get(`/affiliations?institutionId=${w.institutions.a}&expiringWithinDays=3650`);
    expect(expiring.body.data.map((r: { id: string }) => r.id)).toContain(aff.body.id);
  });
});
