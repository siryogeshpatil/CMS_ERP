import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
});
afterAll(() => t.close());

describe('user invitation and scoped roles', () => {
  it('an institution admin invites a faculty member, who sets a password and gets department-only access', async () => {
    const admin = await Client.signIn(t, w.users.instAdminA);
    const email = `new.faculty.${w.suffix.toLowerCase()}@example.test`;
    const created = await admin.post('/iam/users', {
      email,
      displayName: 'New Faculty',
      assignment: { roleId: await w.roleId('faculty'), scopeType: 'department', scopeId: w.departments.a },
    });
    expect(created.status).toBe(201);

    const token = t.mailer.outbox.find((m) => m.to === email && m.template === 'account_invite')!.data.token;
    const set = await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'Faculty-pass-phrase-2026' });
    expect(set.status).toBe(204);

    const faculty = await Client.signIn(t, { id: created.body.id, email }, 'Faculty-pass-phrase-2026');
    const me = await faculty.get('/auth/me');
    expect(me.body.assignments[0]).toMatchObject({ role: 'faculty', scopeType: 'department', scopeId: w.departments.a });
    expect((await faculty.get(`/departments/${w.departments.b}`)).status).toBe(404);
  });

  it('an institution admin cannot invite users into another institution', async () => {
    const admin = await Client.signIn(t, w.users.instAdminA);
    const res = await admin.post('/iam/users', {
      email: `intruder.${w.suffix.toLowerCase()}@example.test`,
      displayName: 'Intruder',
      assignment: { roleId: await w.roleId('faculty'), scopeType: 'institution', scopeId: w.institutions.c },
    });
    expect(res.status).toBe(422);
    const leftover = await admin.get(`/iam/users?q=intruder.${w.suffix.toLowerCase()}`);
    expect(leftover.body.data).toHaveLength(0); // the whole invitation rolled back
  });
});

describe('no privilege escalation', () => {
  it('cannot grant a role holding permissions the granter lacks', async () => {
    const admin = await Client.signIn(t, w.users.instAdminA);
    const res = await admin.post('/iam/assignments', {
      userId: w.users.facultyA.id,
      roleId: await w.roleId('group_admin'),
      scopeType: 'institution',
      scopeId: w.institutions.a,
    });
    expect(res.status).toBe(403);
    expect(res.body.detail).toMatch(/cannot grant permissions you do not hold/);
  });

  it('cannot grant roles to yourself', async () => {
    const admin = await Client.signIn(t, w.users.instAdminA);
    const res = await admin.post('/iam/assignments', {
      userId: w.users.instAdminA.id,
      roleId: await w.roleId('principal'),
      scopeType: 'institution',
      scopeId: w.institutions.a,
    });
    expect(res.status).toBe(403);
  });

  it('cannot grant platform scope without being a platform admin', async () => {
    const admin = await Client.signIn(t, w.users.groupAdmin);
    const res = await admin.post('/iam/assignments', {
      userId: w.users.facultyA.id,
      roleId: await w.roleId('auditor'),
      scopeType: 'platform',
    });
    expect(res.status).toBe(403);
  });

  it('system roles cannot be edited', async () => {
    const admin = await Client.signIn(t, w.users.groupAdmin);
    const res = await admin.put(`/iam/roles/${await w.roleId('faculty')}/permissions`, { permissions: ['org.campus.manage'] });
    expect(res.status).toBe(403);
  });

  it('a group admin creates a custom role only from permissions they hold', async () => {
    const admin = await Client.signIn(t, w.users.groupAdmin);
    const ok = await admin.post('/iam/roles', {
      groupId: w.groups.g1,
      code: 'campus_coordinator',
      name: 'Campus Coordinator',
      permissions: ['org.campus.view', 'org.campus.manage'],
    });
    expect(ok.status).toBe(201);
    const tooMuch = await admin.post('/iam/roles', {
      groupId: w.groups.g1,
      code: 'sneaky',
      name: 'Sneaky',
      permissions: ['org.group.create'],
    });
    expect(tooMuch.status).toBe(403);
    const otherGroup = await admin.post('/iam/roles', {
      groupId: w.groups.g2,
      code: 'outsider',
      name: 'Outsider',
      permissions: ['org.campus.view'],
    });
    expect(otherGroup.status).toBe(403);
  });
});

describe('revocation', () => {
  it('a revoked assignment takes effect on the next request', async () => {
    const admin = await Client.signIn(t, w.users.instAdminA);
    const granted = await admin.post('/iam/assignments', {
      userId: w.users.noRoles.id,
      roleId: await w.roleId('vice_principal'),
      scopeType: 'institution',
      scopeId: w.institutions.a,
    });
    expect(granted.status).toBe(201);
    const dup = await admin.post('/iam/assignments', {
      userId: w.users.noRoles.id,
      roleId: await w.roleId('vice_principal'),
      scopeType: 'institution',
      scopeId: w.institutions.a,
    });
    expect(dup.status).toBe(409);

    const vp = await Client.signIn(t, w.users.noRoles);
    expect((await vp.get(`/institutions/${w.institutions.a}`)).status).toBe(200);

    expect((await admin.post(`/iam/assignments/${granted.body.id}/revoke`)).status).toBe(200);
    expect((await vp.get(`/institutions/${w.institutions.a}`)).status).toBe(403);
  });
});
