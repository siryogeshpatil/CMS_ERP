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
const emailOf = (k: string) => `${k}.reval.${w.suffix}@example.test`.toLowerCase();
type Item = { markId: string; subjectCode: string; componentName: string; marks: number; maxMarks: number; open: boolean; openUntil: string;
  request: null | { id: string; status: string; finalMarks: number | null; note: string | null } };
const mine = async (k: 'Asha' | 'Bala' | 'Chitra') => (await students[k].get(`/me/enrolments/${ids[k]}/revaluations`)).body.data as Item[];
const ext = (items: Item[]) => items.find((x) => x.subjectCode === 'ECO101')!;

/**
 * BCom 2026 (see seed-class) with a second subject, ECO101, assessed only by a university paper
 * out of 100 whose exam type can be revalued. Asha scored 30 (a fail, beyond the grace limit),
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
  expect(type.body.revaluable).toBe(false);
  expect((await faculty.patch(`/exam-types/${type.body.id}`, { revaluable: true }, type.body.version)).status).toBe(403);
  const on = await groupAdmin.patch(`/exam-types/${type.body.id}`, { revaluable: true }, type.body.version);
  expect(on.body.revaluable).toBe(true);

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

/** Changes the regulation's revaluation rule in place, which a published version never allows through the app. */
async function setRevaluationRule(rule: string, minChange: number) {
  await owner((c) =>
    c.query(`alter table acad.regulation_versions disable trigger user;
             update acad.regulation_versions set rules = jsonb_set(rules, '{revaluation}', '{"windowDays": 15, "rule": "${rule}", "minChangeToApply": ${minChange}}')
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
const subjectOf = (run: { results: { enrolmentId: string; subjects: { code: string; total: number; passed: boolean }[] }[] }, k: string, code: string) =>
  run.results.find((x) => x.enrolmentId === ids[k])!.subjects.find((s) => s.code === code)!;

describe('revaluation', () => {
  it('offers students only marks from revaluable exam types, once results are published, within the window', async () => {
    // Bala has no published result for the period yet, so nothing to revalue.
    expect(await mine('Bala')).toEqual([]);
    const run = await republish('Semester 1 results');
    expect(ext(await mine('Bala'))).toMatchObject({ marks: 70, open: true });
    expect(subjectOf(run, 'Asha', 'ECO101')).toMatchObject({ total: 30, passed: false });

    const items = await mine('Asha');
    expect(items.map((x) => `${x.subjectCode} ${x.componentName}`)).toEqual(['ECO101 End semester']);
    expect(ext(items)).toMatchObject({ marks: 30, maxMarks: 100, open: true, openUntil: day(15), request: null });
    expect((await students.Bala.get(`/me/enrolments/${ids.Asha}/revaluations`)).status).toBe(404);
  });

  it('takes one request per mark from the student, who may withdraw it while it waits', async () => {
    const a = ext(await mine('Asha'));
    const b = ext(await mine('Bala'));
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/revaluations`, { markId: b.markId })).status).toBe(404);
    const asked = await students.Asha.post(`/me/enrolments/${ids.Asha}/revaluations`, { markId: a.markId, reason: 'I answered all five questions' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(ext(asked.body.data).request).toMatchObject({ status: 'requested', finalMarks: null });
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/revaluations`, { markId: a.markId })).status).toBe(409);

    const bAsk = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: b.markId });
    const rid = ext(bAsk.body.data).request!.id;
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/revaluations/${rid}/withdraw`)).status).toBe(404);
    const gone = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations/${rid}/withdraw`);
    expect(ext(gone.body.data).request).toBeNull();
    // Withdrawn, it can be asked again within the window.
    expect((await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: b.markId })).status).toBe(200);
    const c = ext(await mine('Chitra'));
    expect((await students.Chitra.post(`/me/enrolments/${ids.Chitra}/revaluations`, { markId: c.markId })).status).toBe(200);
  });

  it('lists requests for the examination office of the college only', async () => {
    expect((await faculty.get('/revaluations')).status).toBe(403);
    expect((await students.Asha.get('/revaluations')).status).toBe(403);
    expect((await instC.get('/revaluations')).body.data).toEqual([]);
    const list = (await instA.get(`/revaluations?institutionId=${w.institutions.a}&status=requested`)).body.data;
    expect(list.map((r: { studentName: string }) => r.studentName).sort()).toEqual(['Asha Rao', 'Bala Rao', 'Chitra Rao']);
    expect(list[0]).toMatchObject({ subjectCode: 'ECO101', componentName: 'End semester', originalMarks: expect.any(Number), maxMarks: 100, enteredBy: expect.any(String) });
  });

  it('has someone other than the original evaluator record revalued marks, and applies the regulation\'s rule', async () => {
    const list = (await instA.get(`/revaluations?institutionId=${w.institutions.a}&status=requested`)).body.data as { id: string; version: number; studentName: string }[];
    const of = (n: string) => list.find((r) => r.studentName.startsWith(n))!;
    const asha = of('Asha');
    // Whoever entered the marks cannot revalue them.
    await owner((c) => c.query(`update exm.mark_sheets set submitted_by = $2 where id = (select m.sheet_id from exm.marks m join exm.revaluations r on r.mark_id = m.id where r.id = $1)`, [asha.id, w.users.instAdminA.id]));
    expect((await instA.postIf(`/revaluations/${asha.id}/decide`, asha.version, { revaluedMarks: 44 })).status).toBe(409);
    expect((await groupAdmin.postIf(`/revaluations/${asha.id}/decide`, asha.version, { revaluedMarks: 101 })).status).toBe(422);
    expect((await instC.postIf(`/revaluations/${asha.id}/decide`, asha.version, { revaluedMarks: 44 })).status).toBe(404);
    const done = await groupAdmin.postIf(`/revaluations/${asha.id}/decide`, asha.version, { revaluedMarks: 44, note: 'Question 4 was not totalled' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    // The regulation takes the higher of the two.
    expect(done.body).toMatchObject({ status: 'decided', originalMarks: 30, revaluedMarks: 44, finalMarks: 44, rule: 'higher_of', inResult: false });
    expect((await groupAdmin.postIf(`/revaluations/${asha.id}/decide`, done.body.version, { revaluedMarks: 50 })).status).toBe(409);

    // A lower revalued mark keeps the original under "higher of".
    const bala = of('Bala');
    const kept = await groupAdmin.postIf(`/revaluations/${bala.id}/decide`, bala.version, { revaluedMarks: 64 });
    expect(kept.body).toMatchObject({ originalMarks: 70, finalMarks: 70 });

    // Under "average" with a 10% minimum change, a change of 3 marks leaves the original.
    await setRevaluationRule('average', 10);
    const chitra = of('Chitra');
    const small = await groupAdmin.postIf(`/revaluations/${chitra.id}/decide`, chitra.version, { revaluedMarks: 48 });
    expect(small.body).toMatchObject({ originalMarks: 45, revaluedMarks: 48, finalMarks: 45, rule: 'average' });
    await setRevaluationRule('higher_of', 0);

    const told = (await students.Asha.get('/me/notifications')).body.data.find((x: { kind: string }) => x.kind === 'exam.revaluation');
    expect(told).toMatchObject({ title: 'Revaluation done: ECO101 End semester', body: 'Your marks change from 30 to 44 out of 100. Your result will be revised.' });
    expect(ext(await mine('Asha')).request).toMatchObject({ status: 'decided', finalMarks: 44 });
  });

  it('revises the result with the final marks, leaving the original marks and their history as they were', async () => {
    // Chitra has completed her course meanwhile; the revision still carries her result.
    await owner((c) => c.query(`update stu.enrolments set status = 'completed' where id = $1`, [ids.Chitra]));
    const run = await republish('Revaluation of ECO101');
    expect(subjectOf(run, 'Asha', 'ECO101')).toMatchObject({ total: 44, passed: true });
    expect(subjectOf(run, 'Chitra', 'ECO101')).toMatchObject({ total: 45 });
    expect(subjectOf(run, 'Bala', 'ECO101')).toMatchObject({ total: 70 });
    const asha = ((await instA.get(`/revaluations?institutionId=${w.institutions.a}`)).body.data as { studentName: string; inResult: boolean }[]).find((r) =>
      r.studentName.startsWith('Asha'),
    )!;
    expect(asha.inResult).toBe(true);
    const marks = await owner(async (c) =>
      (await c.query(`select m.marks::float8 as m, (select count(*)::int from exm.mark_history h where h.mark_id = m.id) as h from exm.marks m
                        join exm.revaluations r on r.mark_id = m.id where r.enrolment_id = $1`, [ids.Asha])).rows[0],
    );
    expect(marks).toEqual({ m: 30, h: 1 });
    const audit = await owner(async (c) =>
      (await c.query(`select distinct action from ops.audit_logs where entity_type = 'exm.revaluations' and institution_id = $1 order by 1`, [w.institutions.a])).rows.map((r) => r.action),
    );
    expect(audit).toEqual(['insert', 'update']);
  });

  it('turns a request down only with a reason, and closes requests after the window', async () => {
    await owner((c) => c.query(`delete from exm.revaluations where enrolment_id = $1`, [ids.Bala]));
    const b = ext(await mine('Bala'));
    const asked = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: b.markId });
    const r = (await instA.get(`/revaluations?institutionId=${w.institutions.a}&status=requested`)).body.data.find((x: { studentName: string }) => x.studentName.startsWith('Bala'));
    expect((await instA.postIf(`/revaluations/${r.id}/reject`, r.version, { note: 'no' })).status).toBe(422);
    const no = await instA.postIf(`/revaluations/${r.id}/reject`, r.version, { note: 'The answer book was revalued already for a re-total' });
    expect(no.body).toMatchObject({ status: 'rejected', finalMarks: null });
    expect(ext(await mine('Bala')).request, JSON.stringify(await mine('Bala'))).toMatchObject({ status: 'rejected', note: 'The answer book was revalued already for a re-total' });
    expect(asked.status).toBe(200);

    // Twenty days pass: the window (15 days from the first publication) is over.
    await owner((c) =>
      c.query(`alter table exm.result_runs disable trigger user;
               update exm.result_runs set published_at = published_at - interval '20 days' where batch_id = '${ids.batch}' and published_at is not null;
               alter table exm.result_runs enable trigger user;`),
    );
    await owner((c) => c.query(`delete from exm.revaluations where enrolment_id = $1`, [ids.Bala]));
    const late = ext(await mine('Bala'));
    expect(late.open).toBe(false);
    const refused = await students.Bala.post(`/me/enrolments/${ids.Bala}/revaluations`, { markId: late.markId });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toContain('The window for revaluation closed on');
  });
});
