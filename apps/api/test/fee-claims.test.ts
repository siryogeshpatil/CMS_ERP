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

type Line = { id: string; version: number; concessionId: string; name: string; amount: number; decision: string; sanctioned: number | null };
type Claim = {
  id: string; version: number; claimNo: string; status: string; students: number; claimed: number; sanctioned: number; rejected: number;
  received: number; outstanding: number; lines: Line[]; receipts: { id: string; version: number; amount: number; cancelReason: string | null }[];
  candidates: { concessionId: string; name: string; rejectedBefore: number }[];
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

describe('government reimbursement claims (FEE-09)', () => {
  it('gathers the year’s approved government concessions into a numbered claim', async () => {
    const list = await instA.get(`/fee-claims?institutionId=${w.institutions.a}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.unclaimed).toEqual([expect.objectContaining({ schemeId: x.gov, students: 3, amount: 15000 })]);
    // Only government schemes, only for those who manage claims, only in one's own institution.
    const body = { institutionId: w.institutions.a, schemeId: x.gov, academicYearId: ids.year };
    expect((await instA.post('/fee-claims', { ...body, schemeId: x.own })).status).toBe(422);
    expect((await faculty.post('/fee-claims', body)).status).toBe(403);
    expect((await instC.post('/fee-claims', body)).status).toBe(404);
    expect((await instC.get(`/fee-claims?institutionId=${w.institutions.a}`)).status).toBe(404);

    const r = await instA.post('/fee-claims', { ...body, addAll: false });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    let c = r.body as Claim;
    expect(c.claimNo).toMatch(/\/CLM\/\d{4}\/00001$/);
    expect(c.candidates.map((k) => k.name).sort()).toEqual(['Asha Rao', 'Bala Rao', 'Chitra Rao']);
    c = (await instA.post(`/fee-claims/${c.id}/lines`, { concessionIds: c.candidates.map((k) => k.concessionId) })).body;
    expect(c).toMatchObject({ students: 3, claimed: 15000, pending: 3, candidates: [] });
    x.claim = c.id;
    // A concession goes into one live claim only.
    const second = await instA.post('/fee-claims', body);
    expect(second.body.students).toBe(0);
    expect((await instA.post(`/fee-claims/${second.body.id}/lines`, { concessionIds: [c.lines[0].concessionId] })).status).toBe(409);
    expect((await instA.del(`/fee-claims/${second.body.id}`, second.body.version)).status).toBe(204);

    // Submitting needs the portal reference; after that the lines are fixed.
    expect((await instA.postIf(`/fee-claims/${c.id}/submit`, c.version, { submittedOn: day(0) })).status).toBe(422);
    const sub = await instA.postIf(`/fee-claims/${c.id}/submit`, c.version, { reference: 'MAHADBT/CLM/2026/778', submittedOn: day(0) });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.status).toBe('submitted');
    expect((await instA.del(`/fee-claim-lines/${c.lines[0].id}`, c.lines[0].version)).status).toBe(409);
    expect((await instA.del(`/fee-claims/${c.id}`, sub.body.version)).status).toBe(409);
  });

  it('records sanctions, a rejection and money received, and keeps receipts within what was sanctioned', async () => {
    let c = (await instA.get(`/fee-claims/${x.claim}`)).body as Claim;
    const by = (name: string) => c.lines.find((l) => l.name === name)!;
    // Asha is sanctioned ₹4,000 of ₹5,000; Bala is turned down; Chitra goes through with the rest.
    expect((await instA.postIf(`/fee-claim-lines/${by('Asha Rao').id}/decision`, by('Asha Rao').version, { decision: 'sanctioned', amount: 6000, decidedOn: day(0) })).status).toBe(422);
    let r = await instA.postIf(`/fee-claim-lines/${by('Asha Rao').id}/decision`, by('Asha Rao').version, { decision: 'sanctioned', amount: 4000, decidedOn: day(0) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    c = r.body;
    expect((await instA.postIf(`/fee-claim-lines/${by('Bala Rao').id}/decision`, by('Bala Rao').version, { decision: 'rejected', decidedOn: day(0) })).status).toBe(422);
    c = (await instA.postIf(`/fee-claim-lines/${by('Bala Rao').id}/decision`, by('Bala Rao').version, { decision: 'rejected', reason: 'Income certificate expired', decidedOn: day(0) })).body;
    expect((await instA.postIf(`/fee-claims/${x.claim}/close`, (c as Claim).version)).status).toBe(409);
    c = (await instA.post(`/fee-claims/${x.claim}/sanction-rest`, { decidedOn: day(0) })).body;
    expect(c).toMatchObject({ pending: 0, claimed: 15000, sanctioned: 9000, rejected: 5000, received: 0, outstanding: 9000 });

    // Money arrives in two parts; more than sanctioned is refused.
    expect((await instA.post(`/fee-claims/${x.claim}/receipts`, { receivedOn: day(0), amount: 9500, reference: 'UTR-1' })).status).toBe(409);
    c = (await instA.post(`/fee-claims/${x.claim}/receipts`, { receivedOn: day(0), amount: 6000, reference: 'UTR-SBIN-0001' })).body;
    expect(c).toMatchObject({ received: 6000, outstanding: 3000 });
    // A receipt entered wrongly is cancelled with a reason, not changed.
    const wrong = (await instA.post(`/fee-claims/${x.claim}/receipts`, { receivedOn: day(0), amount: 300, reference: 'UTR-TYPO' })).body.receipts.find((k: { amount: number }) => k.amount === 300);
    const cancelled = await instA.postIf(`/fee-claim-receipts/${wrong.id}/cancel`, wrong.version, { reason: 'Entered against the wrong claim' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    c = cancelled.body;
    expect(c).toMatchObject({ received: 6000, outstanding: 3000 });
    // A sanction cannot drop below what has been received.
    const asha = c.lines.find((l) => l.name === 'Asha Rao')!;
    const chitra = c.lines.find((l) => l.name === 'Chitra Rao')!;
    expect((await instA.postIf(`/fee-claim-lines/${chitra.id}/decision`, chitra.version, { decision: 'rejected', reason: 'Recovered', decidedOn: day(0) })).status).toBe(409);
    expect(asha.sanctioned).toBe(4000);

    c = (await instA.postIf(`/fee-claims/${x.claim}/close`, c.version)).body;
    expect(c.status).toBe('closed');
    expect((await instA.post(`/fee-claims/${x.claim}/receipts`, { receivedOn: day(0), amount: 100, reference: 'UTR-LATE' })).status).toBe(409);
    c = (await instA.postIf(`/fee-claims/${x.claim}/reopen`, c.version)).body;
    c = (await instA.post(`/fee-claims/${x.claim}/receipts`, { receivedOn: day(0), amount: 3000, reference: 'UTR-SBIN-0002' })).body;
    expect(c).toMatchObject({ received: 9000, outstanding: 0 });
  });

  it('lets a turned-down student go into a later claim and reports where every concession stands', async () => {
    const list = await instA.get(`/fee-claims?institutionId=${w.institutions.a}`);
    expect(list.body.unclaimed).toEqual([expect.objectContaining({ students: 1, amount: 5000 })]);
    const again = await instA.post('/fee-claims', { institutionId: w.institutions.a, schemeId: x.gov, academicYearId: ids.year });
    expect(again.body.lines.map((l: Line) => l.name)).toEqual(['Bala Rao']);

    const report = await instA.get(`/reports/fee-reimbursements?institutionId=${w.institutions.a}&limit=50`);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const rows = report.body.rows as { name: string; status: string; sanctioned: number | null; scheme: string }[];
    expect(rows.map((r) => `${r.name}: ${r.status}`).sort()).toEqual(['Asha Rao: Sanctioned', 'Bala Rao: In a draft claim', 'Chitra Rao: Sanctioned']);
    expect(rows.every((r) => r.scheme.startsWith('GOI-FS'))).toBe(true);

    const audited = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type in ('fin.claims', 'fin.claim_lines', 'fin.claim_receipts') and group_id = $1`, [w.groups.g1])).rows[0].n);
    expect(audited).toBeGreaterThan(10);
  });
});
