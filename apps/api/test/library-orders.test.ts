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
  const title = (body: Record<string, unknown>) => instA.post('/library-titles', { institutionId: w.institutions.a, material: 'book', ...body });
  ids.t1 = (await title({ title: 'Financial Accounting', authors: ['S. N. Maheshwari'], publisher: 'Vikas' })).body.id;
  ids.t2 = (await title({ title: 'Business Law' })).body.id;
  ids.ebook = (await title({ material: 'ebook', title: 'Open Book', url: 'https://example.org/book' })).body.id;
  ids.tB = (await instB.post('/library-titles', { institutionId: w.institutions.b, material: 'book', title: 'B Book' })).body.id;
});
afterAll(() => t.close());

describe('library purchase orders', () => {
  it('orders titles from a vendor, receives copies into the catalogue and closes the order short', async () => {
    const body = { institutionId: w.institutions.a, orderNo: `LIB/PO/${w.suffix}`, vendor: 'Ganesh Book Depot', orderedOn: day(-10) };
    expect((await faculty.post('/library-orders', body)).status).toBe(403);
    expect((await instB.post('/library-orders', body)).status).toBe(404);
    expect((await instA.post('/library-orders', { ...body, orderedOn: day(1) })).status).toBe(409);
    let o = await instA.post('/library-orders', body);
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    ids.order = o.body.id;
    expect((await instA.post('/library-orders', body)).status).toBe(409);
    // Nothing to place yet; only this library's printed titles go on an order.
    expect((await instA.postIf(`/library-orders/${ids.order}/place`, o.body.version)).status).toBe(409);
    expect((await instA.post(`/library-orders/${ids.order}/lines`, { titleId: ids.ebook, quantity: 1, unitPrice: 100 })).status).toBe(409);
    expect((await instA.post(`/library-orders/${ids.order}/lines`, { titleId: ids.tB, quantity: 1, unitPrice: 100 })).status).toBe(409);
    o = await instA.post(`/library-orders/${ids.order}/lines`, { titleId: ids.t1, quantity: 3, unitPrice: 650, discountPct: 10 });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    o = await instA.post(`/library-orders/${ids.order}/lines`, { titleId: ids.t2, quantity: 2, unitPrice: 400 });
    expect((await instA.post(`/library-orders/${ids.order}/lines`, { titleId: ids.t2, quantity: 1, unitPrice: 400 })).status).toBe(409);
    expect(o.body).toMatchObject({ status: 'draft', copies: 5, amount: 2555, received: 0 });
    expect(o.body.lines[0]).toMatchObject({ seq: 1, title: 'Financial Accounting', netPrice: 585, amount: 1755 });
    const l2 = o.body.lines[1];
    o = await instA.patch(`/library-orders/lines/${l2.id}`, { quantity: 4 }, l2.version);
    expect(o.body.copies).toBe(7);
    // Receiving waits for the order to be placed.
    expect((await instA.postIf(`/library-orders/lines/${o.body.lines[0].id}/receive`, o.body.lines[0].version, { copies: 1 })).status).toBe(409);

    o = await instA.postIf(`/library-orders/${ids.order}/place`, o.body.version);
    expect(o.body).toMatchObject({ status: 'placed', placedBy: expect.any(String) });
    expect((await instA.patch(`/library-orders/lines/${o.body.lines[1].id}`, { quantity: 1 }, o.body.lines[1].version)).status).toBe(409);
    expect((await instA.patch(`/library-orders/${ids.order}`, { vendor: 'Other' }, o.body.version)).status).toBe(409);
    expect((await instA.del(`/library-orders/${ids.order}`, o.body.version)).status).toBe(409);

    let line = o.body.lines[0];
    expect((await instA.postIf(`/library-orders/lines/${line.id}/receive`, line.version, { copies: 4 })).status).toBe(409);
    expect((await instA.postIf(`/library-orders/lines/${line.id}/receive`, line.version, { copies: 1, receivedOn: day(-11) })).status).toBe(409);
    o = await instA.postIf(`/library-orders/lines/${line.id}/receive`, line.version, { copies: 2, invoiceRef: 'INV-771', shelf: 'C1' });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    line = o.body.lines[0];
    expect(line.received).toBe(2);
    expect(o.body.receipts).toEqual([expect.objectContaining({ lineId: line.id, copies: 2, invoiceRef: 'INV-771', receivedOn: day(0) })]);
    const copies = (await instA.get(`/library-titles/${ids.t1}`)).body.copies;
    expect(copies).toHaveLength(2);
    expect(copies[0]).toMatchObject({ status: 'available', price: 585, shelf: 'C1', source: `Ganesh Book Depot, order LIB/PO/${w.suffix}`, acquiredOn: day(0) });

    // Cancelling is refused once copies came; closing short is allowed and final.
    expect((await instA.postIf(`/library-orders/${ids.order}/cancel`, o.body.version, { reason: 'Vendor closed' })).status).toBe(409);
    const doc = await instA.get(`/library-orders/${ids.order}/document?format=csv`);
    expect(doc.status).toBe(200);
    expect(doc.text).toContain('Financial Accounting, S. N. Maheshwari (Vikas)');
    expect((await instA.get(`/library-orders/${ids.order}/document`)).headers['content-type']).toBe('application/pdf');
    o = await instA.postIf(`/library-orders/${ids.order}/close`, o.body.version);
    expect(o.body).toMatchObject({ status: 'closed', received: 2, copies: 7 });
    expect((await instA.postIf(`/library-orders/lines/${line.id}/receive`, line.version, { copies: 1 })).status).toBe(409);

    const list = await instA.get(`/library-orders?institutionId=${w.institutions.a}`);
    expect(list.body.data.find((x: { id: string }) => x.id === ids.order)).toMatchObject({ titles: 2, copies: 7, received: 2, amount: 3355, status: 'closed' });
    expect((await instB.get(`/library-orders/${ids.order}`)).status).toBe(404);
    const audit = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'lib.po_receipts'`)).rows[0].n);
    expect(audit).toBeGreaterThan(0);
  });

  it('cancels a placed order with nothing received, and deletes a draft', async () => {
    let o = await instA.post('/library-orders', { institutionId: w.institutions.a, orderNo: `C-${w.suffix}`, vendor: 'Ganesh Book Depot' });
    o = await instA.post(`/library-orders/${o.body.id}/lines`, { titleId: ids.t2, quantity: 1, unitPrice: 400 });
    o = await instA.postIf(`/library-orders/${o.body.id}/place`, o.body.version);
    o = await instA.postIf(`/library-orders/${o.body.id}/cancel`, o.body.version, { reason: 'Out of print' });
    expect(o.body).toMatchObject({ status: 'cancelled', cancelReason: 'Out of print' });
    const d = await instA.post('/library-orders', { institutionId: w.institutions.a, orderNo: `D-${w.suffix}`, vendor: 'Ganesh Book Depot' });
    const withLine = await instA.post(`/library-orders/${d.body.id}/lines`, { titleId: ids.t1, quantity: 1, unitPrice: 650 });
    expect((await instA.del(`/library-orders/${d.body.id}`, withLine.body.version)).status).toBe(204);
  });
});
