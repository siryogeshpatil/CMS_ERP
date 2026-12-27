import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUrl, Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instC: Client;
let faculty: Client;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.fin.${w.suffix}@example.test`.toLowerCase();
const inv = async (k: string) => (await instA.get(`/fee-invoices/${ids[`inv_${k}`]}`)).body;

/** College A: a batch with two students who use the portal; Bala is in the OBC category. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University F') returning id`, [`UF${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RF', name: 'Regulation F' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  ids.obc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'OBC', name: 'Other Backward Classes' })).body.id;
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-F', startDate: day(-100), endDate: day(250) })).body.id;

  for (const [k, name, category] of [['s1', 'Asha', null], ['s2', 'Bala', ids.obc]] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: ids.batch, admittedOn: day(-90), categoryId: category });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    ids[k] = e.body.id;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
});
afterAll(() => t.close());

describe('fee configuration', () => {
  it('keeps heads and schemes per institution, behind the finance permissions', async () => {
    const head = (code: string, name: string, refundable = true) => instA.post('/fee-heads', { institutionId: w.institutions.a, code, name, refundable });
    expect((await faculty.post('/fee-heads', { institutionId: w.institutions.a, code: 'TUI', name: 'Tuition' })).status).toBe(403);
    expect((await faculty.get('/fee-heads')).status).toBe(403);
    ids.tuition = (await head('tuition', 'Tuition fee')).body.id;
    ids.exam = (await head('EXAM', 'Examination fee')).body.id;
    const dev = await head('DEV', 'Development fee', false);
    expect(dev.body).toMatchObject({ code: 'DEV', refundable: false, active: true });
    ids.dev = dev.body.id;
    expect((await head('EXAM', 'Again')).status).toBe(409);
    // A partial update changes only what it sends.
    const renamed = await instA.patch(`/fee-heads/${ids.dev}`, { name: 'Development charges' }, dev.body.version);
    expect(renamed.body).toMatchObject({ name: 'Development charges', refundable: false });

    const scheme = (b: Record<string, unknown>) => instA.post('/fee-schemes', { institutionId: w.institutions.a, ...b });
    expect((await scheme({ code: 'BAD', name: 'Bad', kind: 'discount', fundedBy: 'institution', basis: 'fixed', value: 500, headIds: [ids.tuition] })).status).toBe(422);
    expect((await scheme({ code: 'BAD', name: 'Bad', kind: 'discount', fundedBy: 'institution', basis: 'percent', value: 120 })).status).toBe(422);
    expect((await scheme({ code: 'BAD', name: 'Bad', kind: 'freeship', fundedBy: 'government', basis: 'full', value: 10 })).status).toBe(422);
    const free = await scheme({ code: 'FREESHIP', name: 'Government freeship', kind: 'freeship', fundedBy: 'government', basis: 'full', headIds: [ids.tuition] });
    expect(free.status, JSON.stringify(free.body)).toBe(201);
    expect(free.body).toMatchObject({ kind: 'freeship', fundedBy: 'government', basis: 'full', value: null, headNames: ['Tuition fee'] });
    ids.freeship = free.body.id;
    ids.merit = (await scheme({ code: 'MERIT', name: 'Merit scholarship', kind: 'scholarship', fundedBy: 'institution', basis: 'percent', value: 50, headIds: [ids.tuition] })).body.id;
    const sib = await scheme({ code: 'SIBLING', name: 'Sibling discount', kind: 'discount', fundedBy: 'institution', basis: 'fixed', value: 2000 });
    ids.sibling = sib.body.id;
    const tidy = await instA.patch(`/fee-schemes/${ids.sibling}`, { description: 'For a second child at the college' }, sib.body.version);
    expect(tidy.body).toMatchObject({ basis: 'fixed', value: 2000, kind: 'discount' });
    expect((await scheme({ code: 'X', name: 'Other college head', kind: 'discount', fundedBy: 'institution', basis: 'full', headIds: [w.institutions.a] })).status).toBe(409);

    expect((await instC.get('/fee-heads')).body.data).toEqual([]);
    expect((await instC.get('/fee-schemes')).body.data).toEqual([]);
  });

  it('prices a structure per head and category, freezes it on publishing and raises one invoice per student', async () => {
    const s = await instA.post('/fee-structures', {
      institutionId: w.institutions.a, code: 'BCOM-Y1', name: 'BCom first year 2026-27', batchId: ids.batch, academicYearId: ids.year, dueDate: day(20),
    });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    ids.structure = s.body.id;
    expect((await instA.postIf(`/fee-structures/${ids.structure}/publish`, s.body.version)).status).toBe(409);
    const lines = await instA.postIf(`/fee-structures/${ids.structure}/lines`, s.body.version, {
      lines: [
        { headId: ids.tuition, amount: 30000 },
        { headId: ids.tuition, categoryId: ids.obc, amount: 15000 },
        { headId: ids.exam, amount: 2000 },
        { headId: ids.dev, amount: 5000.5 },
      ],
    });
    expect(lines.status, JSON.stringify(lines.body)).toBe(200);
    expect(lines.body.lines).toHaveLength(4);
    expect((await instA.postIf(`/fee-structures/${ids.structure}/lines`, s.body.version, { lines: [] })).status).toBe(412);
    expect((await instA.postIf(`/fee-structures/${ids.structure}/lines`, lines.body.version, { lines: [{ headId: ids.exam, amount: 1.234 }] })).status).toBe(422);
    expect((await instA.post(`/fee-structures/${ids.structure}/invoices`)).status).toBe(409);
    const pub = await instA.postIf(`/fee-structures/${ids.structure}/publish`, lines.body.version);
    expect(pub.body.status).toBe('published');
    expect((await instA.postIf(`/fee-structures/${ids.structure}/lines`, pub.body.version, { lines: [] })).status).toBe(409);
    expect((await instA.patch(`/fee-structures/${ids.structure}`, { dueDate: day(30) }, pub.body.version)).status).toBe(409);

    const raised = await instA.post(`/fee-structures/${ids.structure}/invoices`);
    expect(raised.body).toMatchObject({ raised: 2, structure: { invoiceCount: 2, studentCount: 2 } });
    expect((await instA.post(`/fee-structures/${ids.structure}/invoices`)).body.raised).toBe(0);

    const list = (await instA.get(`/fee-invoices?structureId=${ids.structure}`)).body.data;
    const byName = Object.fromEntries(list.map((i: { studentName: string }) => [i.studentName, i]));
    expect(byName['Asha Rao']).toMatchObject({ total: 37000.5, balance: 37000.5, categoryCode: null, status: 'issued' });
    expect(byName['Bala Rao']).toMatchObject({ total: 22000.5, balance: 22000.5, categoryCode: 'OBC' });
    expect(byName['Asha Rao'].number).toMatch(new RegExp(`^A${w.suffix}/INV/\\d{4}/00001$`));
    ids.inv_s1 = byName['Asha Rao'].id;
    ids.inv_s2 = byName['Bala Rao'].id;

    const n = (await students.s2.get('/me/notifications')).body.data.find((x: { kind: string }) => x.kind === 'fee.invoice');
    expect(n).toMatchObject({ title: 'Fees due: BCom first year 2026-27', link: '/portal/fees' });
    expect(n.body).toMatch(/^Pay ₹22,000\.50 by /);
    expect((await instC.get(`/fee-invoices/${ids.inv_s1}`)).status).toBe(404);
    expect((await faculty.get(`/fee-invoices/${ids.inv_s1}`)).status).toBe(403);
  });
});

describe('payments and receipts', () => {
  it('records payments up to the balance with numbered receipts, and cancels a receipt only with a reason', async () => {
    const url = `/fee-invoices/${ids.inv_s1}/payments`;
    expect((await faculty.post(url, { amount: 10, mode: 'cash', paidOn: day(0) })).status).toBe(403);
    expect((await instA.post(url, { amount: 100, mode: 'cheque', paidOn: day(0) })).status).toBe(422);
    expect((await instA.post(url, { amount: 100, mode: 'cash', paidOn: day(2) })).status).toBe(422);
    const over = await instA.post(url, { amount: 37000.51, mode: "cash", paidOn: day(0) }); expect(over.status, JSON.stringify(over.body)).toBe(409);
    const r = await instA.post(url, { amount: 10000, mode: 'cash', paidOn: day(0) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ amount: 10000, mode: 'cash', studentName: 'Asha Rao', balanceAfter: 27000.5, receivedBy: 'instadmin-a', status: 'recorded' });
    expect(r.body.receiptNo).toMatch(/\/RCT\/\d{4}\/00001$/);
    ids.pay1 = r.body.id;

    const mine = await students.s1.get(`/me/enrolments/${ids.s1}/fees/receipts/${ids.pay1}`);
    expect(mine.body).toMatchObject({ receiptNo: r.body.receiptNo, amount: 10000 });
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/fees/receipts/${ids.pay1}`)).status).toBe(404);
    expect((await students.s2.get(`/me/enrolments/${ids.s1}/fees`)).status).toBe(404);
    expect((await students.s1.get('/me/notifications')).body.data.map((x: { kind: string }) => x.kind)).toContain('fee.receipt');

    expect((await instA.post(`/fee-payments/${ids.pay1}/cancel`, { reason: 'x' })).status).toBe(422);
    const c = await instA.post(`/fee-payments/${ids.pay1}/cancel`, { reason: 'Entered against the wrong student' });
    expect(c.body).toMatchObject({ status: 'cancelled', balanceAfter: 37000.5 });
    expect((await instA.post(`/fee-payments/${ids.pay1}/cancel`, { reason: 'Entered again by mistake' })).status).toBe(409);
    const again = await instA.post(url, { amount: 10000, mode: 'upi', reference: 'UPI-4471', paidOn: day(-1) });
    expect(again.body.receiptNo).toMatch(/\/RCT\/\d{4}\/00002$/);
    expect((await inv('s1'))).toMatchObject({ paid: 10000, balance: 27000.5 });

    // Anyone shown a receipt can check it online with the code printed on it; a cancelled one says so.
    const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });
    expect(again.body.verifyCode).toMatch(/^[0-9A-F]{12}$/);
    const ok = await check(again.body.receiptNo, again.body.verifyCode);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ kind: 'fee receipt', number: again.body.receiptNo, issuedTo: 'Asha Rao', cancelled: false, details: { Amount: '₹10,000.00' } });
    expect((await check(c.body.receiptNo, c.body.verifyCode)).body).toMatchObject({ cancelled: true, cancelledOn: expect.any(String) });
    expect((await check(again.body.receiptNo, c.body.verifyCode)).status).toBe(404);
  });
});

describe('scholarships, freeships, discounts and concessions', () => {
  it('works out what a scheme is worth and needs someone else to approve it', async () => {
    expect((await instA.get(`/fee-invoices/${ids.inv_s2}/scheme-amount?schemeId=${ids.freeship}`)).body).toEqual({ amount: 15000 });
    expect((await instA.get(`/fee-invoices/${ids.inv_s1}/scheme-amount?schemeId=${ids.merit}`)).body).toEqual({ amount: 15000 });
    const req = await instA.post(`/fee-invoices/${ids.inv_s2}/concessions`, { schemeId: ids.freeship, reference: 'MAHADBT-2026-118', reason: 'Eligible under the state freeship' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    const c = req.body.concessions[0];
    expect(c).toMatchObject({ kind: 'freeship', fundedBy: 'government', schemeName: 'Government freeship', amount: 15000, status: 'pending' });
    expect(req.body.balance).toBe(22000.5);
    expect((await instA.post(`/fee-invoices/${ids.inv_s2}/concessions`, { schemeId: ids.freeship, reason: 'Asked twice' })).status).toBe(409);

    expect((await instA.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved' })).status).toBe(403);
    expect((await faculty.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved' })).status).toBe(403);
    const ok = await groupAdmin.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved', note: 'Sanction letter seen' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', decidedBy: 'groupadmin' });
    expect((await groupAdmin.postIf(`/fee-concessions/${c.id}/decide`, ok.body.version, { decision: 'rejected' })).status).toBe(409);
    expect(await inv('s2')).toMatchObject({ concession: 15000, balance: 7000.5 });

    // Half of a tuition fee that is already waived would take the bill below zero.
    expect((await instA.post(`/fee-invoices/${ids.inv_s2}/concessions`, { schemeId: ids.merit, reason: 'Topper of the entrance' })).status).toBe(422);
    const d = await instA.post(`/fee-invoices/${ids.inv_s1}/concessions`, { schemeId: ids.sibling, reason: 'Brother in the third year' });
    const pending = (await groupAdmin.get('/fee-concessions?status=pending')).body.data;
    expect(pending.map((x: { schemeName: string }) => x.schemeName)).toEqual(['Sibling discount']);
    const dc = d.body.concessions[0];
    await groupAdmin.postIf(`/fee-concessions/${dc.id}/decide`, dc.version, { decision: 'rejected', note: 'Sibling has left the college' });
    expect(await inv('s1')).toMatchObject({ concession: 0, balance: 27000.5 });

    const portal = (await students.s2.get(`/me/enrolments/${ids.s2}/fees`)).body.data[0];
    expect(portal).toMatchObject({ total: 22000.5, concession: 15000, balance: 7000.5, concessions: [{ kind: 'freeship', scheme: 'Government freeship', amount: 15000 }] });
  });
});

describe('refunds', () => {
  it('refunds only money beyond what is owed, after a second person approves and records how it was paid', async () => {
    expect((await instA.post(`/fee-invoices/${ids.inv_s1}/refunds`, { amount: 100, reason: 'Asked for some back' })).status).toBe(422);
    await instA.post(`/fee-invoices/${ids.inv_s2}/payments`, { amount: 7000.5, mode: 'bank_transfer', reference: 'NEFT-99812', paidOn: day(0) });
    expect((await instA.get(`/fee-invoices?status=paid`)).body.data.map((x: { id: string }) => x.id)).toEqual([ids.inv_s2]);
    // A discount approved after full payment leaves a credit.
    const d = await instA.post(`/fee-invoices/${ids.inv_s2}/concessions`, { schemeId: ids.sibling, reason: 'Sister in the second year' });
    const dc = d.body.concessions.find((x: { schemeName: string }) => x.schemeName === 'Sibling discount');
    await groupAdmin.postIf(`/fee-concessions/${dc.id}/decide`, dc.version, { decision: 'approved' });
    expect(await inv('s2')).toMatchObject({ balance: -2000 });
    expect((await instA.get(`/fee-invoices?status=credit`)).body.data.map((x: { id: string }) => x.id)).toEqual([ids.inv_s2]);

    expect((await instA.post(`/fee-invoices/${ids.inv_s2}/refunds`, { amount: 2000.01, reason: 'Return the discount' })).status).toBe(422);
    const r = await instA.post(`/fee-invoices/${ids.inv_s2}/refunds`, { amount: 2000, reason: 'Return the discount' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await instA.post(`/fee-invoices/${ids.inv_s2}/refunds`, { amount: 1, reason: 'Second request' })).status).toBe(422);
    const rf = r.body.refunds[0];
    expect((await instA.postIf(`/fee-refunds/${rf.id}/decide`, rf.version, { decision: 'approved', mode: 'cash' })).status).toBe(403);
    expect((await groupAdmin.postIf(`/fee-refunds/${rf.id}/decide`, rf.version, { decision: 'approved' })).status).toBe(422);
    expect((await groupAdmin.postIf(`/fee-refunds/${rf.id}/decide`, rf.version, { decision: 'approved', mode: 'upi' })).status).toBe(422);
    const ok = await groupAdmin.postIf(`/fee-refunds/${rf.id}/decide`, rf.version, { decision: 'approved', mode: 'upi', reference: 'UPI-REF-1' });
    expect(ok.body).toMatchObject({ status: 'approved', mode: 'upi' });
    expect(ok.body.refundNo).toMatch(/\/RFD\/\d{4}\/00001$/);
    expect(await inv('s2')).toMatchObject({ paid: 7000.5, refunded: 2000, balance: 0 });
  });

  it('cancels an invoice with a reason, after which only refunds are possible', async () => {
    const i = await inv('s1');
    expect((await instA.postIf(`/fee-invoices/${ids.inv_s1}/cancel`, i.version, { reason: 'no' })).status).toBe(422);
    const c = await instA.postIf(`/fee-invoices/${ids.inv_s1}/cancel`, i.version, { reason: 'Student withdrew admission' });
    expect(c.body).toMatchObject({ status: 'cancelled', balance: 0, cancelReason: 'Student withdrew admission' });
    expect((await instA.post(`/fee-invoices/${ids.inv_s1}/payments`, { amount: 1, mode: 'cash', paidOn: day(0) })).status).toBe(409);
    const r = await instA.post(`/fee-invoices/${ids.inv_s1}/refunds`, { amount: 10000, reason: 'Admission withdrawn' });
    const rf = r.body.refunds[0];
    await groupAdmin.postIf(`/fee-refunds/${rf.id}/decide`, rf.version, { decision: 'approved', mode: 'cash' });
    expect(await inv('s1')).toMatchObject({ paid: 10000, refunded: 10000 });
    // The structure can now raise a fresh invoice for her.
    expect((await instA.post(`/fee-structures/${ids.structure}/invoices`)).body.raised).toBe(1);
  });
});

describe('reports and guard rails', () => {
  it('reports dues, relief by kind and funder, and collections by mode', async () => {
    expect((await faculty.get(`/fees/report?institutionId=${w.institutions.a}&from=${day(-7)}&to=${day(0)}`)).status).toBe(403);
    // The report counts by the institution's day (Indian time), which is a day ahead of UTC late in the UTC evening.
    const r = await instA.get(`/fees/report?institutionId=${w.institutions.a}&from=${day(-7)}&to=${day(1)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.summary).toMatchObject({ invoices: 2, billed: 59001, relief: 17000, netPaid: 5000.5, outstanding: 37000.5 });
    expect(r.body.relief).toEqual([
      { kind: 'discount', fundedBy: 'institution', count: 1, amount: 2000 },
      { kind: 'freeship', fundedBy: 'government', count: 1, amount: 15000 },
    ]);
    expect(r.body.collections).toEqual([
      { mode: 'bank_transfer', count: 1, amount: 7000.5 },
      { mode: 'upi', count: 1, amount: 10000 },
    ]);
    expect(r.body.collected).toBe(17000.5);
    expect(r.body.refunds).toEqual({ count: 2, amount: 12000 });
  });

  it('lets no one change the money by going around the API, and audits every money row', async () => {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query('update fin.invoices set paid = 0')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('delete from fin.payments')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('update fin.payments set amount = 1')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
    await expect(owner((o) => o.query('update fin.invoice_lines set amount = 1 where invoice_id = $1', [ids.inv_s2]))).rejects.toMatchObject({ code: '55000' });
    const actions = await owner(async (o) =>
      (await o.query(`select entity_type, count(*)::int as n from ops.audit_logs where entity_type like 'fin.%' and group_id = $1 group by 1 order by 1`, [w.groups.g1])).rows,
    );
    expect(actions.map((a) => a.entity_type)).toEqual(['fin.concessions', 'fin.fee_heads', 'fin.fee_structures', 'fin.invoices', 'fin.payments', 'fin.refunds', 'fin.schemes']);
  });
});
