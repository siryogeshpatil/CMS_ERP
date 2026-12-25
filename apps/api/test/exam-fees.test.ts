import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let ids: Record<string, string>;
let groupAdmin: Client;
let instA: Client;
let instC: Client;
let faculty: Client;
const students: Record<string, Client> = {};
const PASSWORD = 'Student-passphrase-2026';
const emailOf = (k: string) => `${k}.examfee.${w.suffix}@example.test`.toLowerCase();
type Paper = { markId: string; subjectCode: string; componentName: string; kind: string; grade: string; blocked: string | null };
type Attempt = { id: string; roundName: string; subjectCode: string; kind: string; status: string; open: boolean; marks: number | null; attendance: string | null };
type Mine = { rounds: { id: string; name: string; closesOn: string }[]; papers: Paper[]; attempts: Attempt[] };
const mine = async (k: 'Asha' | 'Bala' | 'Chitra') => (await students[k].get(`/me/enrolments/${ids[k]}/reexams`)).body.data as Mine;
const paper = (m: Mine) => m.papers.find((x) => x.subjectCode === 'ECO101');

/**
 * BCom 2026 (see seed-class) with a second subject, ECO101, assessed only by a university paper
 * out of 100 whose exam type can be taken again. Asha scored 30 (a fail, beyond the grace limit),
 * Bala 70 and Chitra 45. Faculty One entered those marks. Period 1 results are then published.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  ids = await seedClass(t, w, { extraSubjects: ['ECO101'] });
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);

  const type = await groupAdmin.post('/exam-types', { groupId: w.groups.g1, code: `EX${w.suffix}`.slice(0, 24), name: 'University paper', head: 'external' });
  expect(type.status, JSON.stringify(type.body)).toBe(201);
  expect(type.body.reattemptable).toBe(false);
  expect((await faculty.patch(`/exam-types/${type.body.id}`, { reattemptable: true }, type.body.version)).status).toBe(403);
  const on = await groupAdmin.patch(`/exam-types/${type.body.id}`, { reattemptable: true, revaluable: true }, type.body.version);
  expect(on.body.reattemptable).toBe(true);

  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    const scheme = (
      await c.query(
        `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
         values ($1, $2, $3, $4, $5, '{"external": {"formula": "sum", "outOf": 100}}') returning id`,
        [g, i, ids.pv, ids.ECO101, ids.year],
      )
    ).rows[0].id;
    const comp = (
      await c.query(
        `insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, 1, 'End semester', 100) returning id`,
        [g, i, scheme, type.body.id],
      )
    ).rows[0].id;
    await c.query(`update exm.schemes set status = 'approved' where id = $1`, [scheme]);
    const sheet = (await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4) returning id`, [g, i, comp, ids.batch]))
      .rows[0].id;
    for (const [e, m] of [[ids.Asha, 30], [ids.Bala, 70], [ids.Chitra, 45]] as const) {
      await c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, marks) values ($1, $2, $3, $4, $5)`, [g, i, sheet, e, m]);
    }
    for (const s of ['submitted', 'reviewed', 'approved']) await c.query(`update exm.mark_sheets set status = $2 where id = $1`, [sheet, s]);
    await c.query(`update exm.mark_sheets set submitted_by = $2 where id = $1`, [sheet, w.users.facultyA.id]);
    for (const k of ['Asha', 'Bala', 'Chitra']) {
      await c.query(`update stu.students set email = $2 where id = (select student_id from stu.enrolments where id = $1)`, [ids[k], emailOf(k)]);
    }
  });

  for (const k of ['Asha', 'Bala', 'Chitra']) {
    const sid = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids[k]])).rows[0].student_id);
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${sid}/portal-access`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
});
afterAll(() => t.close());


/** Changes the regulation's improvement rule in place, which a published version never allows through the app. */
async function setImprovement(rule: string, maxAttempts: number) {
  await owner((c) =>
    c.query(`alter table acad.regulation_versions disable trigger user;
             update acad.regulation_versions set rules = jsonb_set(rules, '{improvement}', '{"rule": "${rule}", "maxAttempts": ${maxAttempts}}')
              where id = (select regulation_version_id from stu.enrolments where id = '${ids.Chitra}');
             alter table acad.regulation_versions enable trigger user;`),
  );
}

/** Revises the period's published results from the current marks and publishes the revision. */
async function republish(note: string) {
  const runs = (await instA.get(`/result-runs?batchId=${ids.batch}&status=published`)).body.data as { id: string }[];
  const r = await instA.post(`/result-runs/${runs[0].id}/revise`, { note });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const run = (await instA.get(`/result-runs/${r.body.id}`)).body;
  const pub = await instA.postIf(`/result-runs/${r.body.id}/publish`, run.version, undefined, note);
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  return (await instA.get(`/result-runs/${r.body.id}`)).body;
}
const subjectOf = (run: { results: { enrolmentId: string; status: string; backlogs: number; subjects: { code: string; total: number; passed: boolean }[] }[] }, k: string, code: string) =>
  run.results.find((x) => x.enrolmentId === ids[k])!.subjects.find((s) => s.code === code)!;


let roundId: string;
let headId: string;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
type Fee = { invoiceId: string; number: string; amount: number; balance: number; status: string; settled: boolean } | null;
const revals = async (k: 'Asha' | 'Bala' | 'Chitra') => (await students[k].get(`/me/enrolments/${ids[k]}/revaluations`)).body.data as { markId: string; subjectCode: string; request: null | { id: string; status: string; fee: Fee } }[];
const reval = async (k: 'Asha' | 'Bala' | 'Chitra') => (await revals(k)).find((x) => x.subjectCode === 'ECO101')!;
const office = async () => (await instA.get('/revaluations')).body.data as { id: string; version: number; enrolmentId: string; status: string; fee: Fee }[];
const pay = async (invoiceId: string, amount: number) => {
  const r = await instA.post(`/fee-invoices/${invoiceId}/payments`, { amount, mode: 'cash', paidOn: today() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};
const invoice = async (id: string) => (await instA.get(`/fee-invoices/${id}`)).body;

describe('fees for revaluation and re-exams', () => {
  it('lets the examination office set a fee per paper under one of its fee heads', async () => {
    expect((await instA.get(`/exam-fees/${w.institutions.a}`)).body).toMatchObject({ feeHeadId: null, revaluationFee: 0, reexamFee: 0, improvementFee: 0, dueDays: 7 });
    const head = await instA.post('/fee-heads', { institutionId: w.institutions.a, code: 'EXAMFEE', name: 'Examination fees', refundable: false });
    expect(head.status, JSON.stringify(head.body)).toBe(201);
    headId = head.body.id;
    const other = await instC.post('/fee-heads', { institutionId: w.institutions.c, code: 'EXAMFEE', name: 'Examination fees' });
    const fees = { feeHeadId: headId, revaluationFee: 500, reexamFee: 750, improvementFee: 1000, dueDays: 7 };
    expect((await faculty.put(`/exam-fees/${w.institutions.a}`, fees)).status).toBe(403);
    expect((await instC.put(`/exam-fees/${w.institutions.a}`, fees)).status).toBe(404);
    expect((await instA.put(`/exam-fees/${w.institutions.a}`, { ...fees, feeHeadId: null })).status).toBe(422);
    expect((await instA.put(`/exam-fees/${w.institutions.a}`, { ...fees, feeHeadId: other.body.id })).status).toBe(422);
    const ok = await instA.put(`/exam-fees/${w.institutions.a}`, fees);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ ...fees, feeHeadName: 'Examination fees' });
    // The marks approval setting is left as it was.
    expect((await instA.get(`/exam-settings/${w.institutions.a}`)).body.reviewRequired).toBe(true);
  });

  it('raises an invoice when a student asks for a revaluation, and records the marks only once it is paid', async () => {
    await republish('Semester 1 results');
    const asked = await students.Asha.post(`/me/enrolments/${ids.Asha}/revaluations`, { markId: (await reval('Asha')).markId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const fee = (await reval('Asha')).request!.fee!;
    expect(fee).toMatchObject({ amount: 500, balance: 500, status: 'issued', settled: false });
    expect(fee.number).toMatch(/\/INV\/\d{4}\/\d{5}$/);

    const mine = (await students.Asha.get(`/me/enrolments/${ids.Asha}/fees`)).body.data.find((i: { id: string }) => i.id === fee.invoiceId);
    expect(mine).toMatchObject({ title: 'Revaluation fee: ECO101 End semester', exam: true, total: 500, balance: 500, academicYear: expect.any(String) });
    const told = (await students.Asha.get('/me/notifications')).body.data.find((x: { kind: string; title: string }) => x.kind === 'fee.invoice');
    expect(told.title).toBe('Fees due: Revaluation fee: ECO101 End semester');
    expect((await instA.get(`/fee-invoices?institutionId=${w.institutions.a}`)).body.data.map((i: { title: string }) => i.title)).toContain('Revaluation fee: ECO101 End semester');

    const r = (await office()).find((x) => x.enrolmentId === ids.Asha)!;
    expect(r.fee).toMatchObject({ number: fee.number, settled: false });
    const early = await groupAdmin.postIf(`/revaluations/${r.id}/decide`, r.version, { revaluedMarks: 44 });
    expect(early.status).toBe(409);
    expect(early.body.detail).toBe(`The revaluation fee (invoice ${fee.number}) is not paid yet`);
    await pay(fee.invoiceId, 200);
    expect((await groupAdmin.postIf(`/revaluations/${r.id}/decide`, r.version, { revaluedMarks: 44 })).status).toBe(409);
    await pay(fee.invoiceId, 300);
    const done = await groupAdmin.postIf(`/revaluations/${r.id}/decide`, r.version, { revaluedMarks: 44 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.fee).toMatchObject({ balance: 0, settled: true });
  });

  it('cancels an unpaid invoice when the request is withdrawn or turned down, and keeps a paid one for a refund', async () => {
    const b = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: (await reval('Bala')).markId });
    expect(b.status).toBe(200);
    const bReq = (await reval('Bala')).request!;
    await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations/${bReq.id}/withdraw`);
    expect((await invoice(bReq.fee!.invoiceId)).status).toBe('cancelled');
    expect((await invoice(bReq.fee!.invoiceId)).cancelReason).toBe('Revaluation request withdrawn');

    await students.Chitra.post(`/me/enrolments/${ids.Chitra}/revaluations`, { markId: (await reval('Chitra')).markId });
    const c = (await office()).find((x) => x.enrolmentId === ids.Chitra && x.status === 'requested')!;
    await instA.postIf(`/revaluations/${c.id}/reject`, c.version, { note: 'Asked after the paper was already rechecked' });
    expect((await invoice(c.fee!.invoiceId)).cancelReason).toBe('Revaluation request turned down');

    // Asked again and paid, then withdrawn: the money stays on the invoice for the usual refund.
    await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: (await reval('Bala')).markId });
    const again = (await reval('Bala')).request!;
    expect(again.fee!.invoiceId).not.toBe(bReq.fee!.invoiceId);
    await pay(again.fee!.invoiceId, 500);
    await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations/${again.id}/withdraw`);
    expect(await invoice(again.fee!.invoiceId)).toMatchObject({ status: 'issued', paid: 500 });
  });

  it('charges re-exam and improvement fees per paper, including for the office\'s bulk registration', async () => {
    const r = await instA.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(10) });
    roundId = r.body.id;
    const mine = (await students.Asha.get(`/me/enrolments/${ids.Asha}/reexams`)).body.data;
    expect(mine.fees).toEqual({ revaluation: 500, reexam: 750, improvement: 1000, dueDays: 7 });
    await instA.post(`/reexam-rounds/${roundId}/register-failed`, {});
    const asha = (await instA.get(`/reexam-attempts?roundId=${roundId}`)).body.data.find((a: { enrolmentId: string }) => a.enrolmentId === ids.Asha);
    expect(asha.fee).toMatchObject({ amount: 750, settled: false });
    expect((await students.Asha.get(`/me/enrolments/${ids.Asha}/reexams`)).body.data.attempts[0].fee).toMatchObject({ amount: 750, balance: 750 });
    const early = await instA.postIf(`/reexam-attempts/${asha.id}/marks`, asha.version, { attendance: 'present', marks: 55 });
    expect(early.status).toBe(409);
    expect(early.body.detail).toBe(`The re-exam fee (invoice ${asha.fee.number}) is not paid yet`);
    await pay(asha.fee.invoiceId, 750);
    expect((await instA.postIf(`/reexam-attempts/${asha.id}/marks`, asha.version, { attendance: 'present', marks: 55 })).status).toBe(200);

    // Improvement: charged, and cancelled when withdrawn unpaid. Free when the fee is 0.
    const paper = (await students.Chitra.get(`/me/enrolments/${ids.Chitra}/reexams`)).body.data.papers.find((p: { subjectCode: string }) => p.subjectCode === 'ECO101');
    const reg = await students.Chitra.post(`/me/enrolments/${ids.Chitra}/reexams`, { roundId, markId: paper.markId });
    const att = reg.body.data.attempts[0];
    expect(att.fee).toMatchObject({ amount: 1000 });
    await students.Chitra.post(`/me/enrolments/${ids.Chitra}/reexams/${att.id}/withdraw`);
    expect((await invoice(att.fee.invoiceId)).cancelReason).toBe('Registration withdrawn');
    await instA.put(`/exam-fees/${w.institutions.a}`, { feeHeadId: headId, revaluationFee: 500, reexamFee: 750, improvementFee: 0, dueDays: 7 });
    const free = await students.Chitra.post(`/me/enrolments/${ids.Chitra}/reexams`, { roundId, markId: paper.markId });
    expect(free.body.data.attempts[0].fee).toBeNull();
    const row = (await instA.get(`/reexam-attempts?roundId=${roundId}&status=registered`)).body.data.find((a: { enrolmentId: string }) => a.enrolmentId === ids.Chitra);
    expect((await instA.postIf(`/reexam-attempts/${row.id}/marks`, row.version, { attendance: 'absent' })).status).toBe(200);
  });

  it('shows exam fees in the fee reports', async () => {
    const asha = (await instA.get(`/reexam-attempts?roundId=${roundId}`)).body.data.find((a: { enrolmentId: string }) => a.enrolmentId === ids.Asha);
    const rep = await instA.get(`/reports/fee-collection?institutionId=${w.institutions.a}`);
    expect(rep.status, JSON.stringify(rep.body).slice(0, 300)).toBe(200);
    expect(rep.body.rows.map((r: { invoiceNo: string }) => r.invoiceNo)).toContain(asha.fee.number);
    // Registered again but not paid: outstanding.
    const bala = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: (await reval('Bala')).markId });
    expect(bala.status).toBe(200);
    const number = (await reval('Bala')).request!.fee!.number;
    const due = (await instA.get(`/reports/fee-dues?institutionId=${w.institutions.a}`)).body.rows as { invoiceNo: string; balance: number }[];
    expect(due.find((r) => r.invoiceNo === number)).toMatchObject({ balance: '500.00' });
  });
});
