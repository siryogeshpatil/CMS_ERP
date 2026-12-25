import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

// Work waiting for someone reaches their inbox: Faculty A's leave reaches the head of department
// (not the whole office), a mark sheet sent in reaches the head of department to review and then
// the office to approve, and fee relief proposed by the accounts office reaches whoever approves it.
let t: TestApp;
let w: World;
let instA: Client;
let faculty: Client;
let hod: Client;
let accounts: Client;
let ids: Record<string, string> = {};

const inbox = async (c: Client, kind: string) =>
  ((await c.get('/me/notifications?limit=200')).body.data as { kind: string; title: string; body: string; link: string }[]).filter((n) => n.kind === kind);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  ids = await seedClass(t, w);
  instA = await Client.signIn(t, w.users.instAdminA);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  accounts = await Client.signIn(
    t,
    await owner(async (c) => {
      const email = `acc.wq.${w.suffix.toLowerCase()}@example.test`;
      const id = (
        await c.query(
          `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
           select $1, 'Arun Accounts', password_hash, mfa_enabled, mfa_secret_enc from iam.users where id = $2 returning id`,
          [email, w.users.instAdminA.id],
        )
      ).rows[0].id;
      await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
        id,
        await w.roleId('accounts_officer'),
        w.groups.g1,
        w.institutions.a,
      ]);
      return { id, email, totpSecret: w.users.instAdminA.totpSecret };
    }),
  );
});
afterAll(() => t?.close());

describe('telling people about work waiting for them', () => {
  it('lists the new kinds so people can turn them off', async () => {
    const kinds = (await hod.get('/me/notification-preferences')).body.data.map((k: { kind: string }) => k.kind);
    expect(kinds).toEqual(expect.arrayContaining(['leave.requested', 'marks.waiting', 'concession.requested']));
  });

  it("sends a leave request to the head of the teacher's department", async () => {
    const staff = await instA.post('/staff', {
      institutionId: w.institutions.a, email: w.users.facultyA.email, employeeCode: 'WQ-1', departmentId: w.departments.a,
      category: 'teaching', employment: 'permanent', designation: 'Assistant Professor', joinedOn: '2020-06-15',
    });
    expect(staff.status, JSON.stringify(staff.body)).toBe(201);
    const cl = await instA.post('/leave-types', { institutionId: w.institutions.a, code: 'CL', name: 'Casual leave', annualQuota: 8 });
    let from = day(20);
    while ([0, 6].includes(new Date(`${from}T00:00:00Z`).getUTCDay())) from = day(20 + (Date.parse(from) - Date.parse(day(20))) / 86_400_000 + 1);
    const r = await faculty.post(`/me/hr/${staff.body.id}/leave`, { leaveTypeId: cl.body.id, fromDate: from, toDate: from, reason: 'Family function' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const n = await inbox(hod, 'leave.requested');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ link: '/leave-requests' });
    expect(n[0].body).toContain('Casual leave');
    // The office is not told about leave its head of department approves, and nor is the teacher.
    expect(await inbox(instA, 'leave.requested')).toHaveLength(0);
    expect(await inbox(faculty, 'leave.requested')).toHaveLength(0);
  });

  it('sends a mark sheet to the head of department to review, then to the office to approve', async () => {
    // Setting up the class already sent this sheet through review and approval once.
    const before = { hod: (await inbox(hod, 'marks.waiting')).length, office: (await inbox(instA, 'marks.waiting')).length };
    const sheet = await owner(async (c) => {
      const id = (await c.query('select id from exm.mark_sheets where batch_id = $1', [ids.batch])).rows[0].id as string;
      await c.query(`select set_config('app.reason', 'Reopened for the notices test', false)`);
      await c.query(`update exm.mark_sheets set status = 'open' where id = $1`, [id]);
      return id;
    });
    // Reopening is not work for anyone.
    expect(await inbox(hod, 'marks.waiting')).toHaveLength(before.hod);
    let s = await faculty.get(`/mark-sheets/${sheet}`);
    const sub = await faculty.postIf(`/mark-sheets/${sheet}/status`, s.body.version, { status: 'submitted' });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const toReview = await inbox(hod, 'marks.waiting');
    expect(toReview).toHaveLength(before.hod + 1);
    expect(toReview[0].title).toMatch(/^Marks to review: /);
    expect(toReview[0].link).toBe(`/marks/${sheet}`);
    expect(await inbox(instA, 'marks.waiting')).toHaveLength(before.office);
    s = await hod.get(`/mark-sheets/${sheet}`);
    expect((await hod.postIf(`/mark-sheets/${sheet}/status`, s.body.version, { status: 'reviewed' })).status).toBe(200);
    const toApprove = await inbox(instA, 'marks.waiting');
    expect(toApprove).toHaveLength(before.office + 1);
    expect(toApprove[0].title).toMatch(/^Marks to approve: /);
    expect(await inbox(hod, 'marks.waiting')).toHaveLength(before.hod + 1);
  });

  it('sends fee relief proposed directly to whoever approves it, not to whoever proposed it', async () => {
    const inv = await owner(async (c) => (await c.query('select id from fin.invoices where number = $1', [`INV-EW-${w.suffix}`])).rows[0].id as string);
    const scheme = await instA.post('/fee-schemes', { institutionId: w.institutions.a, code: 'WQD', name: 'Sibling discount', kind: 'discount', fundedBy: 'institution', basis: 'fixed', value: 500 });
    const c = await accounts.post(`/fee-invoices/${inv}/concessions`, { schemeId: scheme.body.id, reason: 'Sister in the second year' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const n = await inbox(instA, 'concession.requested');
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ title: 'Fee relief to decide: Sibling discount', link: '/fee-approvals' });
    expect(n[0].body).toContain('₹500.00');
    expect(await inbox(accounts, 'concession.requested')).toHaveLength(0);
  });
});
