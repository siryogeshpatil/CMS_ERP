import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

const KEY_ID = 'rzp_test_ucmaqs';
const KEY_SECRET = 'key-secret-for-tests';
const HOOK_SECRET = 'webhook-secret-for-tests';
const hmac = (s: string | Buffer, secret: string) => createHmac('sha256', secret).update(s).digest('hex');

// A stand-in for Razorpay's payment links API.
type FakeLink = { id: string; amount: number; amount_paid: number; status: string; reference_id: string; short_url: string; payments: { payment_id: string; status: string }[] | null };
const links = new Map<string, FakeLink>();
const created: { auth: string; body: Record<string, unknown> }[] = [];
const fake = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}`) return send(401, { error: { description: 'bad key' } });
    if (req.method === 'POST' && req.url === '/v1/payment_links') {
      const body = JSON.parse(data);
      created.push({ auth: req.headers.authorization, body });
      const id = `plink_${links.size + 1}`;
      const l = { id, amount: body.amount, amount_paid: 0, status: 'created', reference_id: body.reference_id, short_url: `https://rzp.io/i/${id}`, payments: null };
      links.set(id, l);
      return send(200, l);
    }
    const m = req.url?.match(/^\/v1\/payment_links\/(plink_\d+)$/);
    if (req.method === 'GET' && m && links.has(m[1])) return send(200, links.get(m[1]));
    send(404, { error: { description: 'not found' } });
  });
});
const pay = (id: string) => {
  const l = links.get(id)!;
  l.status = 'paid';
  l.amount_paid = l.amount;
  l.payments = [{ payment_id: `pay_${id.slice(6)}`, status: 'captured' }];
  return l;
};
const callbackOf = (l: FakeLink, secret = KEY_SECRET) => {
  const paymentId = `pay_${l.id.slice(6)}`;
  return {
    razorpay_payment_id: paymentId,
    razorpay_payment_link_id: l.id,
    razorpay_payment_link_reference_id: l.reference_id,
    razorpay_payment_link_status: l.status,
    razorpay_signature: hmac(`${l.id}|${l.reference_id}|${l.status}|${paymentId}`, secret),
  };
};
const webhookOf = (l: FakeLink, event = 'payment_link.paid') =>
  Buffer.from(
    JSON.stringify({
      entity: 'event',
      event,
      payload: {
        payment_link: { entity: { id: l.id, amount: l.amount, amount_paid: l.amount_paid, status: l.status, reference_id: l.reference_id } },
        payment: { entity: { id: `pay_${l.id.slice(6)}`, amount: l.amount_paid, method: 'upi', status: 'captured' } },
      },
    }),
  );

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let chitra: Client;
let asha: Client;
let ids: Record<string, string>;
let invoiceId: string;
const hook = (body: Buffer, sig: string) =>
  request(t.http).post('/api/v1/payments/razorpay/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).send(body.toString('utf8'));
const invoice = async () => (await owner(async (c) => (await c.query('select paid::float8 as paid from fin.invoices where id = $1', [invoiceId])).rows[0])) as { paid: number };
const receipts = () => owner(async (c) => (await c.query(`select receipt_no, amount::float8 as amount, mode, reference from fin.payments where invoice_id = $1 order by created_at`, [invoiceId])).rows);

async function portalUser(enrolmentId: string, name: string) {
  const email = `${name}.${w.suffix.toLowerCase()}@student.test`;
  const studentId = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [enrolmentId])).rows[0].student_id;
    await c.query('update stu.students set email = $2 where id = $1', [id, email]);
    return id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  return Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
}

beforeAll(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  t = await startApp({
    PAYMENT_GATEWAY: 'razorpay',
    RAZORPAY_KEY_ID: KEY_ID,
    RAZORPAY_KEY_SECRET: KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: HOOK_SECRET,
    RAZORPAY_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
    WEB_BASE_URL: 'https://erp.college.test',
  });
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  ids = await seedClass(t, w);
  invoiceId = await owner(async (c) => (await c.query('select id from fin.invoices where enrolment_id = $1', [ids.Chitra])).rows[0].id);
  chitra = await portalUser(ids.Chitra, 'chitra');
  asha = await portalUser(ids.Asha, 'asha');
});

afterAll(async () => {
  await t?.close();
  fake.close();
});

const start = (amount?: number) => chitra.post(`/me/enrolments/${ids.Chitra}/invoices/${invoiceId}/pay`, amount === undefined ? {} : { amount });

describe('online fee payments (FIN)', () => {
  it('stays off until the college turns it on, and never shows the gateway keys', async () => {
    const r = await start();
    expect(r.status).toBe(409);
    expect(r.body.detail).toBe('Your college does not take fees online yet');
    const put = await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: null, onlinePayments: true });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ onlinePayments: true, gateway: 'razorpay' });
    expect(JSON.stringify(put.body)).not.toContain(KEY_SECRET);
    // Changing the relief workflow later leaves the switch alone.
    const again = await instA.agent
      .put('/api/v1/fee-settings')
      .set('X-CSRF-Token', instA.csrf)
      .set('If-Match', `"${put.body.version}"`)
      .send({ institutionId: w.institutions.a, concessionWorkflowId: null });
    expect(again.body.onlinePayments).toBe(true);
  });

  it('starts a payment on the gateway\'s hosted page for the student\'s own invoice only', async () => {
    expect((await start(6000)).status).toBe(422);
    expect((await asha.post(`/me/enrolments/${ids.Chitra}/invoices/${invoiceId}/pay`, {})).status).toBe(404);
    expect((await asha.post(`/me/enrolments/${ids.Asha}/invoices/${invoiceId}/pay`, {})).status).toBe(404);
    const r = await start(2000);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.payUrl).toBe('https://rzp.io/i/plink_1');
    const sent = created[0].body;
    expect(sent).toMatchObject({ amount: 200000, currency: 'INR', callback_method: 'get', reference_id: r.body.id.replace(/-/g, '') });
    expect(sent.callback_url).toBe(`https://erp.college.test/portal/fees/paid?payment=${r.body.id}`);
    expect((sent.customer as { name: string }).name).toBe('Chitra Rao');
    ids.first = r.body.id;
    const all = (await chitra.get(`/me/enrolments/${ids.Chitra}/online-payments`)).body;
    expect(all.enabled).toBe(true);
    const mine = all.data;
    expect(mine[0]).toMatchObject({ status: 'created', amount: 2000, payUrl: 'https://rzp.io/i/plink_1' });
    expect((await asha.get(`/me/online-payments/${ids.first}`)).status).toBe(404);
  });

  it('issues a receipt once for a signed redirect, and refuses one that is not signed', async () => {
    const l = pay('plink_1');
    const forged = await request(t.http).post('/api/v1/payments/razorpay/callback').send(callbackOf(l, 'wrong-secret'));
    expect(forged.status).toBe(400);
    expect(await receipts()).toEqual([]);
    const ok = await request(t.http).post('/api/v1/payments/razorpay/callback').send(callbackOf(l));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ outcome: 'paid', id: ids.first });
    expect((await request(t.http).post('/api/v1/payments/razorpay/callback').send(callbackOf(l))).body.outcome).toBe('paid');
    // The webhook for the same payment changes nothing either.
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    const r = await receipts();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ amount: 2000, mode: 'online', reference: 'pay_1' });
    expect((await invoice()).paid).toBe(2000);
    expect((await chitra.get(`/me/online-payments/${ids.first}`)).body).toMatchObject({ status: 'paid', receiptNo: r[0].receipt_no });
    const inbox = (await chitra.get('/me/notifications')).body.data as { kind: string; title: string }[];
    expect(inbox.some((n) => n.kind === 'fee.receipt' && n.title === 'Payment received: ₹2,000.00')).toBe(true);
  });

  it('settles from the signed webhook, and lets the office check a payment whose confirmation never came', async () => {
    ids.second = (await start(2000)).body.id;
    ids.third = (await start(1000)).body.id;
    const l2 = pay('plink_2');
    const body = webhookOf(l2);
    expect((await hook(body, hmac(body, 'wrong'))).status).toBe(400);
    expect((await hook(body, hmac(body, HOOK_SECRET))).body).toMatchObject({ outcome: 'paid', id: ids.second });
    expect((await invoice()).paid).toBe(4000);

    pay('plink_3');
    expect((await instB.post(`/online-payments/${ids.third}/check`)).status).toBe(404);
    const c = await instA.post(`/online-payments/${ids.third}/check`);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ status: 'paid', amount: 1000 });
    expect((await invoice()).paid).toBe(5000);
    expect((await instA.post(`/online-payments/${ids.third}/check`)).status).toBe(409);
  });

  it('keeps a payment that no longer fits the invoice for the office instead of applying it', async () => {
    expect((await start()).body.detail).toBe('Nothing is due on this invoice');
    // A link opened before the counter took the rest of the fees.
    await owner((c) => c.query('update fin.invoices set total = total + 500 where id = $1', [invoiceId]));
    ids.fourth = (await start()).body.id;
    await owner((c) => c.query('update fin.invoices set total = total - 500 where id = $1', [invoiceId]));
    const l = pay('plink_4');
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('review');
    const list = (await instA.get(`/online-payments?institutionId=${w.institutions.a}&status=review`)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].note).toMatch(/^paid online, but the payment is more than the balance due .*; refund it or apply it by hand$/);
    expect((await receipts()).length).toBe(3);
  });

  it('closes expired links, logs every gateway message, and keeps other institutions out', async () => {
    ids.fifth = await owner(async (c) => {
      await c.query('update fin.invoices set total = total + 100 where id = $1', [invoiceId]);
      return null;
    }).then(async () => (await start(100)).body.id);
    const l = links.get('plink_5')!;
    l.status = 'expired';
    const b = webhookOf(l, 'payment_link.expired');
    expect((await hook(b, hmac(b, HOOK_SECRET))).body.outcome).toBe('noted');
    expect((await chitra.get(`/me/online-payments/${ids.fifth}`)).body.status).toBe('expired');
    expect((await instB.get(`/online-payments?institutionId=${w.institutions.a}`)).status).toBe(404);
    await owner(async (c) => {
      const ev = (await c.query(`select source, signature_ok, outcome from fin.gateway_events where gateway_ref like 'plink_%' order by received_at`)).rows;
      expect(ev.filter((e) => !e.signature_ok).length).toBe(2);
      expect(ev.some((e) => e.outcome === 'receipt issued' && e.source === 'check')).toBe(true);
      expect(ev.some((e) => e.outcome === 'already settled')).toBe(true);
      const audit = (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'fin.online_payments'`)).rows[0].n;
      expect(audit).toBeGreaterThan(5);
    });
  });
});

describe('alumni gifts paid online', () => {
  it('lets an alumnus pay a pledged gift online, receives it once with the alumni receipt, and keeps a changed gift for review', async () => {
    const year = new Date().getFullYear();
    await owner((c) => c.query(`update stu.enrolments set status = 'completed' where id = $1`, [ids.Asha]));
    const conv = await instA.post('/alumni/convert', { enrolmentIds: [ids.Asha], graduationYear: year });
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const me = (await asha.get('/me/alumni')).body.data[0];
    const pledge = async (body: object) => (await asha.post(`/me/alumni/${me.id}/contributions`, body)).body.data[0].contributions[0].id as string;
    const gift = await pledge({ kind: 'monetary', purpose: 'Library fund', amount: 2500 });
    const books = await pledge({ kind: 'in_kind', purpose: 'Books', description: 'Twenty accounting textbooks' });
    expect((await asha.get(`/me/alumni/${me.id}/online-payments`)).body).toEqual({ enabled: true, data: [] });

    const payGift = (cid: string, who = asha, alumni = me.id) => who.post(`/me/alumni/${alumni}/contributions/${cid}/pay`, {});
    expect((await payGift(books)).status).toBe(409);
    expect((await payGift(gift, chitra)).status).toBe(403);
    const before = created.length;
    const started = await payGift(gift);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body.payUrl).toMatch(/^https:\/\/rzp\.io\/i\/plink_\d+$/);
    expect(created).toHaveLength(before + 1);
    expect(created.at(-1)?.body).toMatchObject({ amount: 250000, description: 'Gift: Library fund', callback_url: `https://erp.college.test/portal/alumni/paid?payment=${started.body.id}` });
    // Pressing Pay again reuses the open link.
    expect((await payGift(gift)).body).toEqual(started.body);
    expect(created).toHaveLength(before + 1);

    const linkId = started.body.payUrl.split('/').at(-1) as string;
    const l = pay(linkId);
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    const outcome = (await asha.get(`/me/online-payments/${started.body.id}`)).body;
    expect(outcome).toMatchObject({ status: 'paid', amount: 2500, contributionId: gift, alumniId: me.id, purpose: 'Library fund', invoiceNumber: null });
    expect(outcome.receiptNo).toMatch(/-ALU-\d{4}-\d{5}$/);
    const office = (await instA.get(`/alumni-contributions?alumniId=${me.id}`)).body.data.find((c: { id: string }) => c.id === gift);
    expect(office).toMatchObject({ status: 'received', paymentMode: 'online', paymentRef: `pay_${linkId.slice(6)}`, receiptNo: outcome.receiptNo, online: { status: 'paid' } });
    expect((await asha.get('/me/notifications')).body.data.map((n: { title: string }) => n.title)).toContain('Thank you for your contribution');
    expect((await payGift(gift)).status).toBe(409);

    // Received at the office while the alumnus was paying: kept for the office to refund or apply.
    const second = await pledge({ kind: 'monetary', purpose: 'Sports day', amount: 1000 });
    const s2 = await payGift(second);
    const c2 = (await instA.get(`/alumni-contributions?alumniId=${me.id}`)).body.data.find((c: { id: string }) => c.id === second);
    expect((await instA.postIf(`/alumni-contributions/${second}/receive`, c2.version, { receivedOn: new Date().toISOString().slice(0, 10), paymentMode: 'cash' })).status).toBe(201);
    const l2 = pay(s2.body.payUrl.split('/').at(-1) as string);
    expect((await hook(webhookOf(l2), hmac(webhookOf(l2), HOOK_SECRET))).body.outcome).toBe('review');
    const after = (await instA.get(`/alumni-contributions?alumniId=${me.id}`)).body.data.find((c: { id: string }) => c.id === second);
    expect(after.paymentMode).toBe('cash');
    expect(after.online.status).toBe('review');
    expect(after.online.note).toBe('paid online, but this contribution is already received; refund it or apply it by hand');

    // Gifts stay out of the fee office's list, and another institution sees nothing.
    expect((await instA.get(`/online-payments?institutionId=${w.institutions.a}`)).body.data.some((o: { id: string }) => o.id === started.body.id)).toBe(false);
    expect((await instB.get(`/alumni-contributions?alumniId=${me.id}`)).body.data).toEqual([]);
  });
  it('lets an alumnus give online without pledging first, and keeps nothing when the college is not taking payments online', async () => {
    const me = (await asha.get('/me/alumni')).body.data[0];
    const give = (body: object, who = asha, alumni = me.id) => who.post(`/me/alumni/${alumni}/give`, body);
    expect((await give({ purpose: 'Scholarship fund', amount: 0 })).status).toBe(422);
    expect((await give({ purpose: 'Scholarship fund', amount: 10.005 })).status).toBe(422);
    expect((await give({ purpose: 'Scholarship fund', amount: 500 }, chitra)).status).toBe(403);
    const count = async () => (await owner((c) => c.query('select count(*)::int as n from alu.contributions where alumni_id = $1', [me.id]))).rows[0].n;
    const n = await count();
    await owner((c) => c.query('update fin.settings set online_payments = false where institution_id = $1', [w.institutions.a]));
    const off = await give({ purpose: 'Scholarship fund', amount: 500 });
    expect(off.status).toBe(409);
    expect(await count()).toBe(n);
    await owner((c) => c.query('update fin.settings set online_payments = true where institution_id = $1', [w.institutions.a]));

    const before = created.length;
    const started = await give({ purpose: 'Scholarship fund', amount: 3000 });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(created).toHaveLength(before + 1);
    expect(created.at(-1)?.body).toMatchObject({ amount: 300000, description: 'Gift: Scholarship fund' });
    const mine = (await asha.get('/me/alumni')).body.data[0].contributions.find((c: { purpose: string }) => c.purpose === 'Scholarship fund');
    expect(mine).toMatchObject({ kind: 'monetary', amount: 3000, status: 'pledged', startedOnline: true });
    // Left half-way: paying later reuses the open link.
    expect((await asha.post(`/me/alumni/${me.id}/contributions/${mine.id}/pay`, {})).body).toEqual(started.body);

    const l = pay(started.body.payUrl.split('/').at(-1) as string);
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    const office = (await instA.get(`/alumni-contributions?alumniId=${me.id}`)).body.data.find((c: { id: string }) => c.id === mine.id);
    expect(office).toMatchObject({ status: 'received', paymentMode: 'online', startedOnline: true, pledgedBySelf: true });
    expect(office.receiptNo).toMatch(/-ALU-\d{4}-\d{5}$/);
  });
});

describe('library fines paid online (LIB with FIN)', () => {
  it("lets a student pay a library fine online, receipts it once on the fine, and keeps a fine settled meanwhile for review", async () => {
    const fine = (amount: number) =>
      owner(async (c) =>
        (await c.query(`insert into lib.fines (group_id, institution_id, borrower_kind, enrolment_id, kind, amount) values ($1, $2, 'student', $3, 'lost', $4) returning id, version`, [
          w.groups.g1, w.institutions.a, ids.Chitra, amount,
        ])).rows[0] as { id: string; version: number },
      );
    const lost = await fine(450);
    const payFine = (id: string, who = chitra, enrolment = ids.Chitra) => who.post(`/me/enrolments/${enrolment}/library/fines/${id}/pay`, {});
    expect((await payFine(lost.id, chitra, ids.Asha)).status).toBe(404);
    expect((await payFine('01890000-0000-7000-8000-000000000000')).status).toBe(404);
    expect((await payFine(lost.id, instA)).status).toBe(403);

    const before = created.length;
    const started = await payFine(lost.id);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(created).toHaveLength(before + 1);
    expect(created.at(-1)?.body).toMatchObject({ amount: 45000, description: 'Library fine', callback_url: `https://erp.college.test/portal/library/paid?payment=${started.body.id}` });
    // Pressing Pay again reuses the open link.
    expect((await payFine(lost.id)).body).toEqual(started.body);
    expect(created).toHaveLength(before + 1);

    const l = pay(started.body.payUrl.split('/').at(-1) as string);
    expect((await chitra.post('/payments/razorpay/callback', callbackOf(l))).body.outcome).toBe('paid');
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    const outcome = (await chitra.get(`/me/online-payments/${started.body.id}`)).body;
    expect(outcome).toMatchObject({ status: 'paid', amount: 450, fineId: lost.id, purpose: 'Library fine', invoiceNumber: null, receiptId: null });
    expect(outcome.receiptNo).toMatch(/\/LIB\/\d{4}\/\d{5}$/);
    const row = await owner(async (c) => (await c.query('select status, receipt_no, paid_mode, paid_reference, settled_by from lib.fines where id = $1', [lost.id])).rows[0]);
    expect(row).toEqual({ status: 'paid', receipt_no: outcome.receiptNo, paid_mode: 'online', paid_reference: `pay_${l.id.slice(6)}`, settled_by: null });
    const library = (await chitra.get(`/me/enrolments/${ids.Chitra}/library`)).body;
    expect(library.fines.find((f: { id: string }) => f.id === lost.id)).toMatchObject({ status: 'paid', receiptNo: outcome.receiptNo });
    expect((await chitra.get('/me/notifications')).body.data.map((n: { title: string }) => n.title)).toContain(`Library fine paid: receipt ${outcome.receiptNo}`);
    expect((await payFine(lost.id)).status).toBe(409);
    // The fee office sees it beside fee payments; no fee receipt or invoice is touched.
    const office = (await instA.get(`/online-payments?institutionId=${w.institutions.a}`)).body.data.find((o: { id: string }) => o.id === started.body.id);
    expect(office).toMatchObject({ status: 'paid', invoiceNumber: 'Library fine', fineId: lost.id, receiptNo: outcome.receiptNo, paymentId: null, studentName: expect.stringContaining('Chitra') });
    expect((await instB.get(`/online-payments?institutionId=${w.institutions.a}`)).status).toBe(404);

    // Waived at the counter while the student was paying: kept for the office to refund.
    const late = await fine(30);
    const s2 = await payFine(late.id);
    await owner((c) => c.query(`update lib.fines set status = 'waived', waive_reason = 'First time late', settled_at = now() where id = $1`, [late.id]));
    const l2 = pay(s2.body.payUrl.split('/').at(-1) as string);
    expect((await hook(webhookOf(l2), hmac(webhookOf(l2), HOOK_SECRET))).body.outcome).toBe('review');
    const kept = (await instA.get(`/online-payments?institutionId=${w.institutions.a}&status=review`)).body.data.find((o: { id: string }) => o.id === s2.body.id);
    expect(kept.note).toBe('paid online, but the fine was waived meanwhile; refund it');
    expect(await owner(async (c) => (await c.query('select status from lib.fines where id = $1', [late.id])).rows[0].status)).toBe('waived');

    // Nothing starts when the college is not taking payments online.
    const third = await fine(10);
    await owner((c) => c.query('update fin.settings set online_payments = false where institution_id = $1', [w.institutions.a]));
    expect((await payFine(third.id)).status).toBe(409);
    await owner((c) => c.query('update fin.settings set online_payments = true where institution_id = $1', [w.institutions.a]));
  });

  it('lets a member of staff pay their own library fine online from My library', async () => {
    const faculty = await Client.signIn(t, w.users.facultyA);
    const fine = await owner(async (c) =>
      (await c.query(`insert into lib.fines (group_id, institution_id, borrower_kind, user_id, kind, amount) values ($1, $2, 'staff', $3, 'lost', 320) returning id`, [
        w.groups.g1, w.institutions.a, w.users.facultyA.id,
      ])).rows[0].id as string,
    );
    const mine = (await faculty.get('/me/library')).body.data.find((d: { institutionId: string }) => d.institutionId === w.institutions.a);
    expect(mine).toMatchObject({ payOnline: true, fines: [expect.objectContaining({ id: fine, status: 'due' })] });
    // Nobody else can pay it: not a student with an enrolment, not another member of staff.
    expect((await chitra.post(`/me/library/fines/${fine}/pay`, {})).status).toBe(404);
    expect((await instA.post(`/me/library/fines/${fine}/pay`, {})).status).toBe(404);

    const before = created.length;
    const started = await faculty.post(`/me/library/fines/${fine}/pay`, {});
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(created.at(-1)?.body).toMatchObject({
      amount: 32000,
      description: 'Library fine',
      callback_url: `https://erp.college.test/my-library/paid?payment=${started.body.id}`,
      customer: expect.objectContaining({ email: w.users.facultyA.email }),
    });
    expect((await faculty.post(`/me/library/fines/${fine}/pay`, {})).body).toEqual(started.body);
    expect(created).toHaveLength(before + 1);

    const l = pay(started.body.payUrl.split('/').at(-1) as string);
    expect((await hook(webhookOf(l), hmac(webhookOf(l), HOOK_SECRET))).body.outcome).toBe('paid');
    const outcome = (await faculty.get(`/me/online-payments/${started.body.id}`)).body;
    expect(outcome).toMatchObject({ status: 'paid', fineId: fine, enrolmentId: null });
    const receipt = (await faculty.get(`/me/library/receipts/${fine}`)).body;
    expect(receipt).toMatchObject({ receiptNo: outcome.receiptNo, mode: 'online', reference: `pay_${l.id.slice(6)}`, amount: 320 });
    expect((await faculty.post(`/me/library/fines/${fine}/pay`, {})).status).toBe(409);
    const office = (await instA.get(`/online-payments?institutionId=${w.institutions.a}`)).body.data.find((o: { id: string }) => o.id === started.body.id);
    expect(office).toMatchObject({ payer: 'staff', invoiceNumber: 'Library fine', enrolmentNo: w.users.facultyA.email, receiptNo: outcome.receiptNo, status: 'paid' });
  });
});
