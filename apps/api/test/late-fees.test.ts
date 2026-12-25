import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeesService } from '../src/fin/fees.service';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instC: Client;
let faculty: Client;
let fees: FeesService;
let today: string;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

/** Dates counted from the institution's own today, which is what fines are worked out against. */
const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.late.${w.suffix}@example.test`.toLowerCase();
const invoice = async (k: string) => (await instA.get(`/fee-invoices/${ids[`inv_${k}`]}`)).body;
const charge = () => fees.chargeLateFees();

/** College A: a batch of two portal students, Asha (general) and Bala (OBC, cheaper tuition), and three fee heads. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  fees = t.app.get(FeesService);
  today = await owner(async (c) => (await c.query('select lib.today($1)::text as d', [w.institutions.a])).rows[0].d);
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University L') returning id`, [`UL${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RL', name: 'Regulation L' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  ids.obc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'OBC', name: 'Other Backward Classes' })).body.id;
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'ECO101', name: 'Economics', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BA', name: 'BA' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BA-26', name: 'BA 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-L', startDate: day(-100), endDate: day(250) })).body.id;
  ids.tuition = (await instA.post('/fee-heads', { institutionId: w.institutions.a, code: 'TUI', name: 'Tuition fee' })).body.id;
  ids.exam = (await instA.post('/fee-heads', { institutionId: w.institutions.a, code: 'EXAM', name: 'Examination fee' })).body.id;

  for (const [k, name, category] of [['s1', 'Asha', null], ['s2', 'Bala', ids.obc]] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Kale', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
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

const structure = (b: Record<string, unknown>) =>
  instA.post('/fee-structures', { institutionId: w.institutions.a, batchId: ids.batch, academicYearId: ids.year, ...b });
const lines = (id: string, version: number) =>
  instA.postIf(`/fee-structures/${id}/lines`, version, {
    lines: [{ headId: ids.tuition, amount: 30000 }, { headId: ids.tuition, categoryId: ids.obc, amount: 15000 }, { headId: ids.exam, amount: 2000.5 }],
  });

describe('instalment plans and late fee rules on a fee structure', () => {
  it('checks the plan and the rule, takes the due date from the last instalment and freezes both on publishing', async () => {
    const bad = (lateFee: Record<string, unknown>) => structure({ code: 'BAD', name: 'Bad rule', dueDate: day(10), lateFee });
    expect((await bad({ basis: 'fixed' })).status).toBe(422);
    expect((await bad({ basis: 'none', amount: 100 })).status).toBe(422);
    expect((await bad({ basis: 'fixed', amount: 100, cap: 500 })).status).toBe(422);
    expect((await bad({ basis: 'per_day', amount: 100, cap: 50 })).status).toBe(422);
    expect((await faculty.post('/fee-structures', { institutionId: w.institutions.a, code: 'X', name: 'Nope', batchId: ids.batch, academicYearId: ids.year, dueDate: day(1) })).status).toBe(403);

    const s = await structure({ code: 'BA-Y1', name: 'BA first year', dueDate: day(30), lateFee: { basis: 'per_day', amount: 10, graceDays: 2, cap: 50 } });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.body).toMatchObject({ lateFee: { basis: 'per_day', amount: 10, graceDays: 2, cap: 50 }, instalments: [] });
    ids.plan = s.body.id;
    const url = `/fee-structures/${ids.plan}/instalments`;
    expect((await instA.putIf(url, s.body.version, { instalments: [{ dueDate: day(-10), percent: 40 }, { dueDate: day(20), percent: 50 }] })).status).toBe(422);
    expect((await instA.putIf(url, s.body.version, { instalments: [{ dueDate: day(20), percent: 40 }, { dueDate: day(-10), percent: 60 }] })).status).toBe(422);
    const plan = await instA.putIf(url, s.body.version, { instalments: [{ dueDate: day(-10), percent: 40 }, { dueDate: day(20), percent: 60 }] });
    expect(plan.status, JSON.stringify(plan.body)).toBe(200);
    expect(plan.body).toMatchObject({ dueDate: day(20), instalments: [{ seq: 1, dueDate: day(-10), percent: 40 }, { seq: 2, dueDate: day(20), percent: 60 }] });
    expect((await instA.putIf(url, s.body.version, { instalments: [] })).status).toBe(412);
    // The due date belongs to the plan now.
    expect((await instA.patch(`/fee-structures/${ids.plan}`, { dueDate: day(25) }, plan.body.version)).status).toBe(422);
    const ln = await lines(ids.plan, plan.body.version);
    const pub = await instA.postIf(`/fee-structures/${ids.plan}/publish`, ln.body.version);
    expect(pub.body.status).toBe('published');
    expect((await instA.putIf(url, pub.body.version, { instalments: [] })).status).toBe(409);
    expect((await instA.patch(`/fee-structures/${ids.plan}`, { lateFee: { basis: 'none' } }, pub.body.version)).status).toBe(409);
  });

  it('splits each invoice by the plan and fines an instalment already late as soon as it is raised', async () => {
    const raised = await instA.post(`/fee-structures/${ids.plan}/invoices`);
    expect(raised.status, JSON.stringify(raised.body)).toBe(200);
    expect(raised.body.raised).toBe(2);
    const list = (await instA.get(`/fee-invoices?structureId=${ids.plan}`)).body.data;
    const by = Object.fromEntries(list.map((i: { studentName: string }) => [i.studentName, i]));
    ids.inv_s1 = by['Asha Kale'].id;
    ids.inv_s2 = by['Bala Kale'].id;

    // Asha's bill is ₹32,000.50: 40% then the rest, so the paise land on the last instalment.
    const a = await invoice('s1');
    expect(a.instalments).toEqual([
      { seq: 1, dueDate: day(-10), amount: 12800.2, state: 'overdue', outstanding: 12800.2 },
      { seq: 2, dueDate: day(20), amount: 19200.3, state: 'due', outstanding: 19200.3 },
    ]);
    // Ten days late, two of grace: eight days at ₹10 is ₹80, capped at ₹50.
    expect(a.lateFees).toMatchObject([{ seq: 1, dueDate: day(-10), basis: 'per_day', daysLate: 8, amount: 50, status: 'charged' }]);
    expect(a).toMatchObject({ dueDate: day(20), lateFee: 50, total: 32050.5, balance: 32050.5, overdue: true, overdueAmount: 12800.2 });
    const b = await invoice('s2');
    expect(b.instalments.map((x: { amount: number }) => x.amount)).toEqual([6800.2, 10200.3]);
    expect(b.lateFee).toBe(50);

    // Checking again changes nothing, and the student was told once.
    expect(await charge()).toBe(0);
    const told = (await students.s1.get('/me/notifications')).body.data.filter((x: { kind: string }) => x.kind === 'fee.late');
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain('₹50.00');
    expect((await instA.get(`/fee-invoices?structureId=${ids.plan}&status=overdue`)).body.data).toHaveLength(2);
  });

  it('counts a missed instalment as overdue in the fee report, the dashboard, the dues report and early warnings', async () => {
    // ₹12,800.20 and ₹6,800.20 missed, plus ₹50 of fines each; the later instalments are not due yet.
    const rep = (await instA.get(`/fees/report?institutionId=${w.institutions.a}&from=${day(-30)}&to=${day(0)}`)).body;
    expect(rep.summary).toMatchObject({ overdue: 19700.4, overdueInvoices: 2 });
    const cards = Object.fromEntries(((await instA.get('/dashboard')).body.cards as { key: string; value: number; detail: string }[]).map((x) => [x.key, x]));
    expect(cards['fees-overdue']).toMatchObject({ value: 19700.4, detail: '2 students' });
    const dues = (await instA.get(`/reports/fee-dues?institutionId=${w.institutions.a}`)).body.rows as { invoiceNo: string; daysOverdue: number }[];
    expect(dues.map((r) => r.daysOverdue)).toEqual([10, 10]);

    const rule = await instA.post('/early-warning/rules', {
      institutionId: w.institutions.a, severity: 'low', name: 'Fees overdue', kind: 'fees_overdue', params: { graceDays: 5, minAmount: 1000 },
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    expect((await instA.post('/early-warning/run', { institutionId: w.institutions.a })).body).toMatchObject({ raised: 2 });
    const flags = (await instA.get(`/early-warning/flags?institutionId=${w.institutions.a}`)).body.data as { studentName: string; lastValue: number; detail: string }[];
    const asha = flags.find((f) => f.studentName.startsWith('Asha'))!;
    expect(asha.lastValue).toBe(12850.2);
    expect(asha.detail).toContain('oldest due');
    // Paying the missed instalment clears it; switch the rule off so it does not linger in later checks.
    await instA.patch(`/early-warning/rules/${rule.body.id}`, { active: false }, rule.body.version);
  });

  it('stops fining an instalment once it is paid, and the fine itself is paid like any other fee', async () => {
    const paid = await instA.post(`/fee-invoices/${ids.inv_s1}/payments`, { amount: 12800.2, mode: 'cash', paidOn: day(0) });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const a = await invoice('s1');
    expect(a.instalments[0]).toMatchObject({ state: 'paid', outstanding: 0 });
    expect(a).toMatchObject({ overdue: false, overdueAmount: 0, lateFee: 50, balance: 19250.3 });
    expect((await instA.get(`/fee-invoices?structureId=${ids.plan}&status=overdue`)).body.data.map((i: { id: string }) => i.id)).toEqual([ids.inv_s2]);
    expect(await charge()).toBe(0);
  });

  it('lets the office move one instalment on one invoice, in order, and fines the moved instalment from its new date', async () => {
    const url = (seq: number) => `/fee-invoices/${ids.inv_s1}/instalments/${seq}`;
    expect((await faculty.put(url(2), { dueDate: day(-5) })).status).toBe(403);
    expect((await instA.put(url(2), { dueDate: day(-20) })).status).toBe(422);
    expect((await instA.put(url(3), { dueDate: day(40) })).status).toBe(404);
    const moved = await instA.put(url(2), { dueDate: day(-5) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ dueDate: day(-5), instalments: [{ seq: 1 }, { seq: 2, dueDate: day(-5), state: 'overdue' }] });
    // The invoice's own due date follows the plan and cannot be set apart from it.
    expect((await instA.patch(`/fee-invoices/${ids.inv_s1}`, { dueDate: day(60) }, moved.body.version)).status).toBe(409);

    expect(await charge()).toBe(1);
    const a = await invoice('s1');
    expect(a.lateFees).toMatchObject([{ seq: 1, amount: 50 }, { seq: 2, daysLate: 3, amount: 30, status: 'charged' }]);
    expect(a).toMatchObject({ lateFee: 80, balance: 19280.3 });
    expect((await instC.put(url(2), { dueDate: day(-4) })).status).toBe(404);
  });

  it('lets someone who approves fee relief waive a fine with a reason, for good', async () => {
    const a = await invoice('s1');
    const fine = a.lateFees[1];
    const url = `/fee-late-fees/${fine.id}/waive`;
    expect((await faculty.post(url, { reason: 'Hospitalised that week' })).status).toBe(403);
    expect((await students.s1.post(url, { reason: 'Hospitalised that week' })).status).toBe(403);
    expect((await instC.post(url, { reason: 'Hospitalised that week' })).status).toBe(404);
    expect((await instA.post(url, { reason: 'no' })).status).toBe(422);
    const waived = await instA.post(url, { reason: 'Hospitalised that week' });
    expect(waived.status, JSON.stringify(waived.body)).toBe(200);
    expect(waived.body.lateFees[1]).toMatchObject({ status: 'waived', waiveReason: 'Hospitalised that week', amount: 30 });
    expect(waived.body.lateFees[1].waivedBy).toBeTruthy();
    expect(waived.body).toMatchObject({ lateFee: 50, balance: 19250.3 });
    expect((await instA.post(url, { reason: 'Hospitalised that week' })).status).toBe(409);
    // A waived fine never comes back, even though the instalment is still unpaid.
    expect(await charge()).toBe(0);
    expect((await invoice('s1')).lateFees[1].status).toBe('waived');

    const audit = await owner(async (c) =>
      (await c.query(`select action from ops.audit_logs where entity_type = 'fin.late_fees' and entity_id = $1 order by at`, [fine.id])).rows.map((r) => r.action),
    );
    expect(audit).toEqual(['insert', 'update']);
  });

  it('shows the student their plan and fines, and only their own', async () => {
    const mine = (await students.s1.get(`/me/enrolments/${ids.s1}/fees`)).body.data;
    const i = mine.find((x: { id: string }) => x.id === ids.inv_s1);
    expect(i).toMatchObject({
      lateFee: 50, overdue: 19200.3, lateFeeRule: { basis: 'per_day', amount: 10, graceDays: 2, cap: 50 },
      instalments: [{ seq: 1, state: 'paid' }, { seq: 2, state: 'overdue', outstanding: 19200.3 }],
      lateFees: [{ seq: 1, amount: 50, status: 'charged' }, { seq: 2, amount: 30, status: 'waived' }],
    });
    expect(i.lateFees[1].waiveReason).toBeUndefined();
    expect((await students.s2.get(`/me/enrolments/${ids.s1}/fees`)).status).toBe(404);
    expect((await instC.get(`/fee-invoices/${ids.inv_s1}`)).status).toBe(404);
  });
});

describe('a fixed late fee on a single payment', () => {
  it('charges the fixed fine once after the grace days, and nothing before them', async () => {
    const s = await structure({ code: 'BA-EXAM', name: 'BA exam fee', dueDate: day(-3), lateFee: { basis: 'fixed', amount: 500, graceDays: 2 } });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const ln = await instA.postIf(`/fee-structures/${s.body.id}/lines`, s.body.version, { lines: [{ headId: ids.exam, amount: 1500 }] });
    await instA.postIf(`/fee-structures/${s.body.id}/publish`, ln.body.version);
    const g = await structure({ code: 'BA-LAB', name: 'BA lab fee', dueDate: day(-2), lateFee: { basis: 'fixed', amount: 500, graceDays: 2 } });
    const gl = await instA.postIf(`/fee-structures/${g.body.id}/lines`, g.body.version, { lines: [{ headId: ids.exam, amount: 800 }] });
    await instA.postIf(`/fee-structures/${g.body.id}/publish`, gl.body.version);
    await instA.post(`/fee-structures/${s.body.id}/invoices`);
    await instA.post(`/fee-structures/${g.body.id}/invoices`);

    const late = (await instA.get(`/fee-invoices?structureId=${s.body.id}&enrolmentId=${ids.s1}`)).body.data[0];
    expect(late).toMatchObject({ total: 2000, lateFee: 500, balance: 2000 });
    const detail = (await instA.get(`/fee-invoices/${late.id}`)).body;
    expect(detail.instalments).toEqual([]);
    expect(detail.lateFees).toMatchObject([{ seq: 1, basis: 'fixed', daysLate: 1, amount: 500 }]);
    // Two days late with two days of grace: no fine yet.
    const grace = (await instA.get(`/fee-invoices?structureId=${g.body.id}&enrolmentId=${ids.s1}`)).body.data[0];
    expect(grace).toMatchObject({ total: 800, lateFee: 0, overdue: true });
    expect(await charge()).toBe(0);

    // The whole balance, fine included, is paid in one receipt; more than that is refused.
    expect((await instA.post(`/fee-invoices/${late.id}/payments`, { amount: 2000.01, mode: 'cash', paidOn: day(0) })).status).toBe(409);
    expect((await instA.post(`/fee-invoices/${late.id}/payments`, { amount: 2000, mode: 'cash', paidOn: day(0) })).status).toBe(201);
    expect((await instA.get(`/fee-invoices/${late.id}`)).body).toMatchObject({ balance: 0, overdue: false });
  });
});
