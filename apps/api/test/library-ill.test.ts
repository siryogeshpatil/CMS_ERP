import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
const ids: Record<string, string> = {};
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  const title = await instA.post('/library-titles', { institutionId: w.institutions.a, material: 'book', title: 'Indian Economy' });
  const copies = await instA.post(`/library-titles/${title.body.id}/copies`, { accessionNo: `ILL-${w.suffix}`, price: 500 });
  expect(copies.status, JSON.stringify(copies.body)).toBe(201);
  ids.copy = copies.body.copies[0].id;
  ids.accession = copies.body.copies[0].accessionNo;
});
afterAll(() => t.close());

describe('inter-library loans', () => {
  it('borrows a book from a partner library for a teacher and sends it back', async () => {
    const body = { institutionId: w.institutions.a, direction: 'borrowing', partner: 'University Library, Pune', partnerRef: 'ILL/2026/88', itemTitle: 'Development Economics', itemDetails: 'Ray, 1998', borrower: { kind: 'staff', userId: w.users.facultyA.id } };
    expect((await faculty.post('/library-ill', body)).status).toBe(403);
    expect((await instB.post('/library-ill', body)).status).toBe(404);
    expect((await instA.post('/library-ill', { ...body, borrower: { kind: 'staff', userId: w.users.instAdminB.id } })).status).toBe(409);
    expect((await instA.post('/library-ill', { ...body, borrower: { kind: 'student', enrolmentId: '00000000-0000-7000-8000-000000000000' } })).status).toBe(409);
    expect((await instA.post('/library-ill', { ...body, requestedOn: day(2) })).status).toBe(409);
    let r = await instA.post('/library-ill', body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'requested', readerName: 'faculty-a', direction: 'borrowing', requestedOn: day(0), overdue: false });
    ids.borrow = r.body.id;

    // Returning before it is in hand is refused; it arrives with the partner's due date.
    expect((await instA.postIf(`/library-ill/${ids.borrow}/return`, r.body.version)).status).toBe(409);
    expect((await instA.postIf(`/library-ill/${ids.borrow}/in-hand`, r.body.version, { dueBackOn: day(-1) })).status).toBe(422);
    r = await instA.postIf(`/library-ill/${ids.borrow}/in-hand`, r.body.version, { dueBackOn: day(21), charges: 50 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'in_hand', inHandOn: day(0), dueBackOn: day(21), charges: 50 });
    expect((await instA.postIf(`/library-ill/${ids.borrow}/cancel`, r.body.version, { reason: 'Not needed' })).status).toBe(409);
    expect((await instA.patch(`/library-ill/${ids.borrow}`, { dueBackOn: day(28) }, r.body.version)).body.dueBackOn).toBe(day(28));
    r = await instA.get(`/library-ill/${ids.borrow}`);
    r = await instA.postIf(`/library-ill/${ids.borrow}/return`, r.body.version);
    expect(r.body).toMatchObject({ status: 'returned', returnedOn: day(0) });
    expect((await instA.patch(`/library-ill/${ids.borrow}`, { note: 'x' }, r.body.version)).status).toBe(409);
    expect((await instB.get(`/library-ill/${ids.borrow}`)).status).toBe(404);
  });

  it('lends a copy to a partner library, keeping it out of circulation until it comes back', async () => {
    const body = { institutionId: w.institutions.a, direction: 'lending', partner: 'Fergusson College Library', accessionNo: ids.accession };
    expect((await instA.post('/library-ill', { ...body, accessionNo: 'NO-SUCH' })).status).toBe(404);
    let r = await instA.post('/library-ill', body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ itemTitle: 'Indian Economy', itemDetails: `Accession ${ids.accession}`, accessionNo: ids.accession, readerName: null });
    expect((await instA.post('/library-ill', body)).status).toBe(409);
    expect((await instA.patch(`/library-ill/${r.body.id}`, { itemTitle: 'Other' }, r.body.version)).status).toBe(409);
    r = await instA.postIf(`/library-ill/${r.body.id}/in-hand`, r.body.version, { dueBackOn: day(14) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const copy = async () => (await owner(async (c) => (await c.query('select status::text as s, version from lib.copies where id = $1', [ids.copy])).rows[0]));
    expect((await copy()).s).toBe('inter_library');
    // The desk cannot issue it, and its status cannot be changed by hand.
    const c = await copy();
    expect((await instA.postIf(`/library-copies/${ids.copy}/status`, c.version, { status: 'withdrawn' })).status).toBe(409);

    const list = await instA.get(`/library-ill?institutionId=${w.institutions.a}&direction=lending&status=in_hand`);
    expect(list.body.data.map((x: { id: string }) => x.id)).toEqual([r.body.id]);
    expect((await instA.get(`/library-ill?institutionId=${w.institutions.a}&status=overdue`)).body.data).toEqual([]);
    r = await instA.postIf(`/library-ill/${r.body.id}/return`, r.body.version);
    expect((await copy()).s).toBe('available');

    const csv = await instA.get(`/library-ill/register?institutionId=${w.institutions.a}&from=${day(-1)}&to=${day(0)}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Development Economics, Ray, 1998');
    expect(csv.text).toContain('Fergusson College Library');
    expect((await instA.get(`/library-ill/register?institutionId=${w.institutions.a}&from=${day(0)}&to=${day(-1)}`)).status).toBe(422);
    expect((await instA.get(`/library-ill/register?institutionId=${w.institutions.a}&from=${day(-1)}&to=${day(0)}`)).headers['content-type']).toBe('application/pdf');

    // A request that never left is cancelled.
    const x = await instA.post('/library-ill', body);
    const cancelled = await instA.postIf(`/library-ill/${x.body.id}/cancel`, x.body.version, { reason: 'They found it elsewhere' });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', cancelReason: 'They found it elsewhere' });
    expect((await copy()).s).toBe('available');
    const audit = await owner(async (q) => (await q.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'lib.ill_requests' and entity_id = $1`, [r.body.id])).rows[0].n);
    expect(audit).toBe(3);
  });
});
