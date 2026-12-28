import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
const ids: Record<string, string> = {};
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
// The first of this month, so that months step the same way here and in the database.
const monthStart = () => `${today().slice(0, 8)}01`;
const shift = (d: string, months: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCMonth(x.getUTCMonth() + months);
  return x.toISOString().slice(0, 10);
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids.journal = (await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'journal', title: 'Indian Journal of Commerce', issn: '0019-512X', publisher: 'ICA' })).body.id;
  ids.book = (await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'book', title: 'Accounting Basics' })).body.id;
  ids.journalB = (await instB.post('/library-titles', { institutionId: w.institutions.b, material: 'journal', title: 'B Journal' })).body.id;
});
afterAll(() => t.close());

describe('journal subscriptions', () => {
  it('lays out the issues from the frequency, checks them in and claims the late ones', async () => {
    // A quarterly subscription that began seven months ago: the issues due 7 and 4 months ago are past the grace days, the one 1 month ago is not.
    const startsOn = shift(monthStart(), -7);
    const body = { institutionId: w.institutions.a, titleId: ids.journal, vendor: 'Prints and Periodicals', orderRef: 'LIB/PO/2026/14', startsOn, endsOn: shift(startsOn, 12), frequency: 'quarterly', cost: 2400, graceDays: 75 };
    expect((await faculty.post('/library-serials', body)).status).toBe(403);
    expect((await instB.post('/library-serials', body)).status).toBe(404);
    expect((await instA.post('/library-serials', { ...body, titleId: ids.book })).status).toBe(409);
    expect((await instA.post('/library-serials', { ...body, titleId: ids.journalB })).status).toBe(409);
    expect((await instA.post('/library-serials', { ...body, endsOn: startsOn })).status).toBe(422);
    let s = await instA.post('/library-serials', body);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    ids.sub = s.body.id;
    expect(s.body.issues.map((i: { expectedOn: string }) => i.expectedOn)).toEqual([startsOn, shift(startsOn, 3), shift(startsOn, 6), shift(startsOn, 9), shift(startsOn, 12)]);
    expect(s.body.issues.map((i: { label: string }) => i.label)).toEqual(['Issue 1', 'Issue 2', 'Issue 3', 'Issue 4', 'Issue 5']);
    expect(s.body.dueForClaim).toBe(2);

    const [first, second, third, fourth] = s.body.issues;
    s = await instA.postIf(`/library-serials/issues/${first.id}/receive`, first.version, { label: 'Vol. 59, No. 1', note: 'Two copies' });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.issues[0]).toMatchObject({ status: 'received', receivedOn: today(), label: 'Vol. 59, No. 1', dueForClaim: false });
    expect((await instA.postIf(`/library-serials/issues/${first.id}/receive`, s.body.issues[0].version)).status).toBe(409);
    expect((await instA.postIf(`/library-serials/issues/${fourth.id}/claim`, fourth.version)).status).toBe(409);
    expect((await instA.postIf(`/library-serials/issues/${third.id}/receive`, third.version, { receivedOn: shift(today(), 1) })).status).toBe(409);

    let claims = await instA.get(`/library-serials/claims?institutionId=${w.institutions.a}`);
    expect(claims.body.data.map((c: { label: string }) => c.label)).toEqual(['Issue 2']);
    s = await instA.postIf(`/library-serials/issues/${second.id}/claim`, second.version);
    expect(s.body.issues[1]).toMatchObject({ status: 'claimed', claims: 1, lastClaimedOn: today() });
    const csv = await instA.get(`/library-serials/claims?institutionId=${w.institutions.a}&format=csv`);
    expect(csv.text).toContain('Indian Journal of Commerce (ISSN 0019-512X)');
    expect(csv.text).toContain('1 (last ');
    expect((await instA.get(`/library-serials/claims?institutionId=${w.institutions.a}&format=pdf`)).headers['content-type']).toBe('application/pdf');
    // A claimed issue that arrives is checked in, and leaves the claims list.
    s = await instA.postIf(`/library-serials/issues/${second.id}/receive`, s.body.issues[1].version);
    claims = await instA.get(`/library-serials/claims?institutionId=${w.institutions.a}`);
    expect(claims.body.data).toEqual([]);
    // A mistaken check-in is undone back to claimed.
    s = await instA.postIf(`/library-serials/issues/${second.id}/undo`, s.body.issues[1].version);
    expect(s.body.issues[1]).toMatchObject({ status: 'claimed', receivedOn: null });

    // A special issue is added by hand; received issues stay.
    s = await instA.post(`/library-serials/${ids.sub}/issues`, { expectedOn: shift(startsOn, 5), label: 'Special issue on GST' });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const special = s.body.issues.find((i: { special: boolean }) => i.special);
    expect(special).toMatchObject({ label: 'Special issue on GST', status: 'expected' });
    expect((await instA.del(`/library-serials/issues/${special.id}`, special.version)).status).toBe(200);
    expect((await instA.del(`/library-serials/issues/${first.id}`, s.body.issues[0].version)).status).toBe(409);

    const list = await instA.get(`/library-serials?institutionId=${w.institutions.a}`);
    expect(list.body.data.find((x: { id: string }) => x.id === ids.sub)).toMatchObject({ issues: 5, received: 1, dueForClaim: 1, renewalDue: false, cost: 2400 });
    expect((await instB.get(`/library-serials/${ids.sub}`)).status).toBe(404);

    const p = await instA.patch(`/library-serials/${ids.sub}`, { vendor: 'Periodicals Direct', cost: 2600 }, s.body.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await instA.del(`/library-serials/${ids.sub}`, p.body.version)).status).toBe(409);
    const c = await instA.postIf(`/library-serials/${ids.sub}/cancel`, p.body.version, { reason: 'Moved to the online edition' });
    expect(c.body).toMatchObject({ status: 'cancelled', cancelReason: 'Moved to the online edition' });
    expect((await instA.patch(`/library-serials/${ids.sub}`, { cost: 1 }, c.body.version)).status).toBe(409);
    // A cancelled subscription's issues are no longer claimed.
    expect((await instA.get(`/library-serials/claims?institutionId=${w.institutions.a}`)).body.data).toEqual([]);

    const audit = await owner(async (x) => (await x.query(`select action from ops.audit_logs where entity_type = 'lib.serial_issues' and entity_id = $1 order by at`, [second.id])).rows);
    expect(audit.length).toBeGreaterThan(3);
  });

  it('flags subscriptions to renew and deletes one with nothing received', async () => {
    const startsOn = shift(monthStart(), -11);
    const s = await instA.post('/library-serials', { institutionId: w.institutions.a, titleId: ids.journal, vendor: 'Prints and Periodicals', startsOn, endsOn: shift(startsOn, 12), frequency: 'monthly', firstIssueOn: shift(startsOn, 0) });
    expect(s.body.issues.length).toBe(13);
    const list = await instA.get(`/library-serials?institutionId=${w.institutions.a}`);
    expect(list.body.data.find((x: { id: string }) => x.id === s.body.id)).toMatchObject({ renewalDue: true });
    expect((await instA.del(`/library-serials/${s.body.id}`, s.body.version)).status).toBe(204);
  });
});
