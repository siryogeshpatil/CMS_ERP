import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let groupAdmin: Client;
let faculty: Client;
let ids: Record<string, string>;
const x: Record<string, string> = {};

type Line = { id: string; version: number; concessionId: string; name: string; amount: number; decision: string; sanctioned: number | null; shortfall: number;
  recovery: { id: string; number: string; status: string; amount: number; balance: number } | null };
type Claim = {
  id: string; version: number; claimNo: string; status: string; students: number; claimed: number; sanctioned: number; rejected: number;
  received: number; outstanding: number; lines: Line[]; receipts: { id: string; version: number; amount: number; cancelReason: string | null }[];
  candidates: { concessionId: string; name: string; rejectedBefore: number }[]; canRecover: boolean; feeHeads: { id: string; code: string }[];
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  // Asha and Bala get the same ₹5,000 tuition invoice Chitra has.
  await owner(async (c) => {
    const inv = (await c.query(`select id, structure_id, due_date from fin.invoices where enrolment_id = $1`, [ids.Chitra])).rows[0];
    x.invChitra = inv.id;
    const head = (await c.query(`select head_id from fin.invoice_lines where invoice_id = $1`, [inv.id])).rows[0].head_id;
    x.head = head;
    for (const name of ['Asha', 'Bala']) {
      const id = (
        await c.query(
          `insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, due_date, total) values ($1, $2, $3, $4, $5, $6, 5000) returning id`,
          [w.groups.g1, w.institutions.a, `INV-${name}-${w.suffix}`, ids[name], inv.structure_id, inv.due_date],
        )
      ).rows[0].id;
      await c.query(`insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount) values ($1, $2, 'Tuition fee', true, 5000)`, [id, head]);
      x[`inv${name}`] = id;
    }
  });
  // Bala can sign in to the portal, so the recovery invoice reaches him.
  const balaStudent = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids.Bala])).rows[0].student_id);
  await owner((c) => c.query(`update stu.students set email = $2 where id = $1`, [balaStudent, `bala.${w.suffix}@student.test`]));
  const access = await instA.post(`/students/${balaStudent}/portal-access`);
  expect(access.status, JSON.stringify(access.body)).toBe(200);
  x.balaUser = access.body.userId;
  await owner((c) => c.query(`update iam.users set status = 'active' where id = $1`, [x.balaUser]));
  const scheme = (b: Record<string, unknown>) => instA.post('/fee-schemes', { institutionId: w.institutions.a, ...b });
  x.gov = (await scheme({ code: 'GOI-FS', name: 'Government freeship', kind: 'freeship', fundedBy: 'government', basis: 'full', headIds: [x.head] })).body.id;
  x.own = (await scheme({ code: 'MERIT-EW', name: 'Merit scholarship', kind: 'scholarship', fundedBy: 'institution', basis: 'percent', value: 50 })).body.id;
  for (const [inv, scheme] of [[x.invAsha, x.gov], [x.invBala, x.gov], [x.invChitra, x.gov]]) {
    const r = await instA.post(`/fee-invoices/${inv}/concessions`, { schemeId: scheme, reference: 'MAHADBT-2026', reason: 'Eligible under the scheme' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const c = r.body.concessions.find((k: { schemeId: string; status: string }) => k.schemeId === scheme && k.status === 'pending');
    const ok = await groupAdmin.postIf(`/fee-concessions/${c.id}/decide`, c.version, { decision: 'approved' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  }
});

afterAll(async () => {
  await t?.close();
});

describe('recovering from the student what the government did not reimburse', () => {
  it('needs the government’s decision first, and nothing is recovered for a student sanctioned in full', async () => {
    let c = (await instA.post('/fee-claims', { institutionId: w.institutions.a, schemeId: x.gov, academicYearId: ids.year })).body as Claim;
    x.claim = c.id;
    expect(c.canRecover).toBe(false);
    const by = (name: string) => c.lines.find((l) => l.name === name)!;
    const recover = (who: Client, line: string, b: Record<string, unknown> = {}) => who.post(`/fee-claim-lines/${line}/recover`, { headId: x.head, dueDate: day(14), ...b });
    expect((await recover(instA, by('Bala Rao').id)).status).toBe(409);
    c = (await instA.postIf(`/fee-claims/${c.id}/submit`, c.version, { reference: 'MAHADBT/CLM/2026/901', submittedOn: day(0) })).body;
    expect((await recover(instA, by('Bala Rao').id)).status).toBe(409);
    c = (await instA.postIf(`/fee-claim-lines/${by('Asha Rao').id}/decision`, by('Asha Rao').version, { decision: 'sanctioned', amount: 4000, decidedOn: day(0) })).body;
    c = (await instA.postIf(`/fee-claim-lines/${by('Bala Rao').id}/decision`, by('Bala Rao').version, { decision: 'rejected', reason: 'Income certificate expired', decidedOn: day(0) })).body;
    c = (await instA.post(`/fee-claims/${x.claim}/sanction-rest`, { decidedOn: day(0) })).body;
    expect(c.canRecover).toBe(true);
    expect(c.feeHeads.map((h) => h.id)).toContain(x.head);
    expect(c.lines.map((l) => `${l.name} ${l.shortfall}`).sort()).toEqual(['Asha Rao 1000', 'Bala Rao 5000', 'Chitra Rao 0']);
    expect((await recover(instA, by('Chitra Rao').id)).status).toBe(409);
    x.bala = by('Bala Rao').id;
    x.asha = by('Asha Rao').id;
  });

  it('bills the student the shortfall on a new invoice, once, and tells them', async () => {
    const recover = (who: Client, line: string, b: Record<string, unknown> = {}) => who.post(`/fee-claim-lines/${line}/recover`, { headId: x.head, dueDate: day(14), ...b });
    // Only for those who manage claims and invoices, in their own institution, with a real head and date.
    expect((await recover(faculty, x.bala)).status).toBe(403);
    expect((await recover(instC, x.bala)).status).toBe(404);
    expect((await recover(instA, x.bala, { dueDate: day(-1) })).status).toBe(422);
    expect((await recover(instA, x.bala, { headId: x.gov })).status).toBe(422);

    const r = await recover(instA, x.bala, { note: 'Pay at the accounts office or online' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const bala = (r.body as Claim).lines.find((l) => l.name === 'Bala Rao')!;
    expect(bala.recovery).toMatchObject({ status: 'issued', amount: 5000, balance: 5000 });
    expect((await recover(instA, x.bala)).status).toBe(409);
    const asha = (await recover(instA, x.asha)).body.lines.find((l: Line) => l.name === 'Asha Rao') as Line;
    expect(asha.recovery).toMatchObject({ amount: 1000 });
    x.balaInvoice = bala.recovery!.id;

    const inv = await instA.get(`/fee-invoices/${bala.recovery!.id}`);
    expect(inv.status, JSON.stringify(inv.body)).toBe(200);
    expect(inv.body).toMatchObject({ total: 5000, balance: 5000 });
    expect(inv.body.title).toBe('Recovery: Government freeship turned down by the government (Income certificate expired)');
    // The original concession stands; the student owes the recovery invoice instead.
    expect((await instA.get(`/fee-invoices/${x.invBala}`)).body.concession).toBe(5000);
    await owner(async (c) => {
      const n = (await c.query(`select title, body from ntf.notifications where source_id = $1 and kind = 'fee.invoice' and user_id = $2`, [bala.recovery!.id, x.balaUser])).rows;
      expect(n).toEqual([expect.objectContaining({ title: expect.stringContaining('Recovery: Government freeship'), body: expect.stringContaining('Pay at the accounts office or online') })]);
    });

    // While it is live, the decision stands and the concession is not claimed again.
    const c = (await instA.get(`/fee-claims/${x.claim}`)).body as Claim;
    const line = c.lines.find((l) => l.name === 'Bala Rao')!;
    expect((await instA.postIf(`/fee-claim-lines/${line.id}/decision`, line.version, { decision: 'sanctioned', decidedOn: day(0) })).status).toBe(409);
    const later = await instA.post('/fee-claims', { institutionId: w.institutions.a, schemeId: x.gov, academicYearId: ids.year });
    expect(later.body.lines).toEqual([]);
    expect((await instA.post(`/fee-claims/${later.body.id}/lines`, { concessionIds: [line.concessionId] })).status).toBe(409);
    x.later = later.body.id;
    const report = await instA.get(`/reports/fee-reimbursements?institutionId=${w.institutions.a}&limit=50`);
    const rows = report.body.rows as { name: string; recoveryInvoice: string | null; recovered: string | null }[];
    expect(rows.find((k) => k.name === 'Bala Rao')).toMatchObject({ recoveryInvoice: inv.body.number, recovered: '5000.00' });
  });

  it('frees the student for a later claim once the recovery invoice is cancelled', async () => {
    const inv = (await instA.get(`/fee-invoices/${x.balaInvoice}`)).body;
    const cancelled = await instA.postIf(`/fee-invoices/${x.balaInvoice}/cancel`, inv.version, { reason: 'The government reopened the application' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const c = (await instA.get(`/fee-claims/${x.later}`)).body as Claim;
    expect(c.candidates.map((k) => k.name)).toEqual(['Bala Rao']);
    const added = await instA.post(`/fee-claims/${x.later}/lines`, { concessionIds: [c.candidates[0].concessionId] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    // The old line can be recovered again only if the concession is not in the new claim.
    expect((await instA.post(`/fee-claim-lines/${x.bala}/recover`, { headId: x.head, dueDate: day(14) })).status).toBe(409);
  });
});
