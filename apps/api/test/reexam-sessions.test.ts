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
const emailOf = (k: string) => `${k}.resit.${w.suffix}@example.test`.toLowerCase();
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
  const on = await groupAdmin.patch(`/exam-types/${type.body.id}`, { reattemptable: true }, type.body.version);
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
let session: { id: string; version: number };
type Ticket = { id: string; number: string; status: string; withheldReason: string | null; enrolmentId: string };
const tickets = async () => (await instA.get(`/exam-sessions/${session.id}/hall-tickets`)).body.data as Ticket[];
const of = async (k: string) => (await tickets()).find((x) => x.enrolmentId === ids[k]);

describe('exam sessions for re-exam rounds', () => {
  it('sets a session for a round, which only that college can choose', async () => {
    await republish('Semester 1 results');
    const head = await instA.post('/fee-heads', { institutionId: w.institutions.a, code: 'EXAMFEE', name: 'Examination fees' });
    await instA.put(`/exam-fees/${w.institutions.a}`, { feeHeadId: head.body.id, revaluationFee: 0, reexamFee: 750, improvementFee: 0, dueDays: 7 });
    roundId = (await instA.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(10) })).body.id;
    await instA.post(`/reexam-rounds/${roundId}/register-failed`, {});
    const b = (await students.Bala.get(`/me/enrolments/${ids.Bala}/reexams`)).body.data.papers.find((p: { subjectCode: string }) => p.subjectCode === 'ECO101');
    expect((await students.Bala.post(`/me/enrolments/${ids.Bala}/reexams`, { roundId, markId: b.markId })).status).toBe(200);

    const body = { institutionId: w.institutions.a, termId: ids.term, code: 'RE-JUN', name: 'Re-exam, June', reexamRoundId: roundId };
    const cRound = (await instC.post('/reexam-rounds', { institutionId: w.institutions.c, name: 'Other college', registrationClosesOn: day(10) })).body.id;
    expect((await instA.post('/exam-sessions', { ...body, reexamRoundId: cRound })).status).toBe(422);
    const r = await instA.post('/exam-sessions', body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ reexamRoundId: roundId, reexamRoundName: 'Re-exam, June' });
    session = r.body;
    const p = await instA.post(`/exam-sessions/${session.id}/papers`, { subjectId: ids.ECO101, batchIds: [ids.batch], examDate: day(20), startsAt: '10:00', endsAt: '13:00' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const cur = (await instA.get(`/exam-sessions/${session.id}`)).body;
    expect((await instA.patch(`/exam-sessions/${session.id}`, { termId: ids.term, code: 'RE-JUN', name: 'Re-exam, June', reexamRoundId: null }, cur.version)).status).toBe(409);
  });

  it('gives hall tickets only to the students registered in the round, withheld while the fee is unpaid', async () => {
    const g = await instA.post(`/exam-sessions/${session.id}/hall-tickets`, {});
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body).toMatchObject({ created: 2 });
    expect(await of('Chitra')).toBeUndefined();
    expect(await of('Bala')).toMatchObject({ status: 'issued', withheldReason: null });
    const asha = (await of('Asha'))!;
    expect(asha.status).toBe('withheld');
    expect(asha.withheldReason).toMatch(/^Re-exam fees not paid \(.+\/INV\/\d{4}\/\d{5}\)$/);
    expect(g.body.session.papers[0]).toMatchObject({ subjectCode: 'ECO101', candidates: 1 });

    const fee = (await instA.get(`/reexam-attempts?roundId=${roundId}`)).body.data.find((a: { enrolmentId: string }) => a.enrolmentId === ids.Asha).fee;
    expect((await instA.post(`/fee-invoices/${fee.invoiceId}/payments`, { amount: 750, mode: 'cash', paidOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) })).status).toBe(201);
    const again = await instA.post(`/exam-sessions/${session.id}/hall-tickets`, {});
    expect(again.body).toMatchObject({ created: 0, changed: 1 });
    expect(await of('Asha')).toMatchObject({ status: 'issued' });
    expect(again.body.session.papers[0].candidates).toBe(2);
  });

  it('shows the student only the papers they registered for, and drops a withdrawn registration', async () => {
    const pub = await instA.postIf(`/exam-sessions/${session.id}/publish`, (await instA.get(`/exam-sessions/${session.id}`)).body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const mine = (await students.Asha.get(`/me/enrolments/${ids.Asha}/exams`)).body.data;
    expect(mine).toHaveLength(1);
    expect(mine[0].papers.map((p: { subjectCode: string }) => p.subjectCode)).toEqual(['ECO101']);
    expect((await students.Chitra.get(`/me/enrolments/${ids.Chitra}/exams`)).body.data).toEqual([]);
    const pdf = await students.Asha.get(`/me/enrolments/${ids.Asha}/exams/${(await of('Asha'))!.id}/hall-ticket`);
    expect(pdf.status).toBe(200);
  });
});
