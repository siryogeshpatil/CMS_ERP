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
const emailOf = (k: string) => `${k}.reexam.${w.suffix}@example.test`.toLowerCase();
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
type Row = { id: string; version: number; enrolmentId: string; kind: string; status: string; subjectCode: string; marks: number | null; inResult: boolean };
const attempts = async () => (await instA.get(`/reexam-attempts?roundId=${roundId}`)).body.data as Row[];
const of = async (k: string) => (await attempts()).find((a) => a.enrolmentId === ids[k] && a.subjectCode === 'ECO101' && a.status !== 'withdrawn')!;

describe('re-exams and improvement', () => {
  it('offers papers that can be taken again once results are published: a re-exam after failing, improvement after passing', async () => {
    // Bala has no published result for the period yet.
    expect((await mine('Bala')).papers).toEqual([]);
    const run = await republish('Semester 1 results');
    expect(subjectOf(run, 'Asha', 'ECO101')).toMatchObject({ total: 30, passed: false });

    const a = await mine('Asha');
    expect(a.rounds).toEqual([]);
    // Only the paper whose exam type can be taken again; the unit test is not offered.
    expect(a.papers.map((p) => `${p.subjectCode} ${p.componentName} ${p.kind}`)).toEqual(['ECO101 End semester reexam']);
    expect(paper(await mine('Bala'))).toMatchObject({ kind: 'improvement', blocked: null });
    expect((await students.Bala.get(`/me/enrolments/${ids.Asha}/reexams`)).status).toBe(404);
  });

  it('lets the examination office open a round for its own college', async () => {
    expect((await faculty.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(10) })).status).toBe(403);
    expect((await instC.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(10) })).status).toBe(404);
    const r = await instA.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(10) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ name: 'Re-exam, June', registrationClosesOn: day(10), open: true, registrations: 0 });
    roundId = r.body.id;
    expect((await instA.post('/reexam-rounds', { institutionId: w.institutions.a, name: 'Re-exam, June', registrationClosesOn: day(5) })).status).toBe(409);
    expect((await instC.get('/reexam-rounds')).body.data.map((x: { id: string }) => x.id)).not.toContain(roundId);
    expect((await instA.patch(`/reexam-rounds/${roundId}`, { registrationClosesOn: day(12) }, 99)).status).toBe(412);
    const moved = await instA.patch(`/reexam-rounds/${roundId}`, { registrationClosesOn: day(11) }, r.body.version);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await mine('Asha')).rounds).toEqual([{ id: roundId, name: 'Re-exam, June', closesOn: day(11) }]);
  });

  it('registers every student who failed a paper in one go, and students register themselves', async () => {
    const reg = await instA.post(`/reexam-rounds/${roundId}/register-failed`, {});
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    expect(reg.body).toMatchObject({ added: 1, registrations: 1 });
    expect((await instA.post(`/reexam-rounds/${roundId}/register-failed`, {})).body).toMatchObject({ added: 0, registrations: 1 });
    expect((await instC.post(`/reexam-rounds/${roundId}/register-failed`, {})).status).toBe(404);

    const a = await mine('Asha');
    expect(paper(a)).toBeUndefined();
    expect(a.attempts).toMatchObject([{ roundName: 'Re-exam, June', subjectCode: 'ECO101', kind: 'reexam', status: 'registered', open: true }]);

    const b = paper(await mine('Bala'))!;
    // Not someone else's paper.
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/reexams`, { roundId, markId: b.markId })).status).toBe(404);
    const done = await students.Bala.post(`/me/enrolments/${ids.Bala}/reexams`, { roundId, markId: b.markId });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.attempts).toMatchObject([{ kind: 'improvement', status: 'registered' }]);
    expect((await students.Bala.post(`/me/enrolments/${ids.Bala}/reexams`, { roundId, markId: b.markId })).body.detail).toBe('You are already registered for this paper');
    const gone = await students.Bala.post(`/me/enrolments/${ids.Bala}/reexams/${done.body.data.attempts[0].id}/withdraw`);
    expect(gone.body.data.attempts).toEqual([]);
    expect((await students.Bala.post(`/me/enrolments/${ids.Bala}/reexams`, { roundId, markId: b.markId })).status).toBe(200);
    const c = paper(await mine('Chitra'))!;
    expect((await students.Chitra.post(`/me/enrolments/${ids.Chitra}/reexams`, { roundId, markId: c.markId })).status).toBe(200);
    expect((await attempts()).filter((x) => x.status === 'registered').map((x) => x.kind).sort()).toEqual(['improvement', 'improvement', 'reexam']);
    expect((await instC.get(`/reexam-attempts?roundId=${roundId}`)).body.data).toEqual([]);
  });

  it('takes marks from the paper\'s evaluator or the office, and approval from someone else', async () => {
    const asha = await of('Asha');
    // Faculty One neither teaches nor evaluates ECO101 yet.
    expect((await faculty.get(`/reexam-attempts?roundId=${roundId}`)).body.data).toEqual([]);
    expect((await faculty.postIf(`/reexam-attempts/${asha.id}/marks`, asha.version, { attendance: 'present', marks: 55 })).status).toBe(404);
    await owner((c) =>
      c.query(`alter table exm.scheme_components disable trigger user;
               update exm.scheme_components set evaluator_user_id = '${w.users.facultyA.id}' where name = 'End semester' and scheme_id in (select id from exm.schemes where subject_id = '${ids.ECO101}');
               alter table exm.scheme_components enable trigger user;`),
    );
    expect((await faculty.get('/reexam-rounds')).body.data.map((x: { id: string }) => x.id)).toContain(roundId);
    expect((await faculty.get(`/reexam-attempts?roundId=${roundId}`)).body.data.filter((x: Row) => x.status !== 'withdrawn')).toHaveLength(3);
    expect((await faculty.postIf(`/reexam-attempts/${asha.id}/marks`, asha.version, { attendance: 'present', marks: 101 })).status).toBe(422);
    const e1 = await faculty.postIf(`/reexam-attempts/${asha.id}/marks`, asha.version, { attendance: 'present', marks: 52 });
    expect(e1.status, JSON.stringify(e1.body)).toBe(200);
    // Corrected before approval.
    const e2 = await faculty.postIf(`/reexam-attempts/${asha.id}/marks`, e1.body.version, { attendance: 'present', marks: 55 });
    expect(e2.body).toMatchObject({ status: 'entered', marks: 55, enteredByMe: true, earlierMarks: 30 });
    expect((await faculty.postIf(`/reexam-attempts/${asha.id}/approve`, e2.body.version)).status).toBe(403);
    expect((await faculty.post(`/reexam-rounds/${roundId}/register-failed`, {})).status).toBe(403);
    expect((await instA.postIf(`/reexam-attempts/${asha.id}/approve`, e2.body.version - 1)).status).toBe(412);
    const ok = await instA.postIf(`/reexam-attempts/${asha.id}/approve`, e2.body.version);
    expect(ok.body).toMatchObject({ status: 'approved', marks: 55, inResult: false });
    expect((await instA.postIf(`/reexam-attempts/${asha.id}/marks`, ok.body.version, { attendance: 'present', marks: 60 })).status).toBe(409);
    expect((await instA.postIf(`/reexam-attempts/${asha.id}/withdraw`, ok.body.version)).status).toBe(409);

    const bala = await of('Bala');
    const self = await instA.postIf(`/reexam-attempts/${bala.id}/marks`, bala.version, { attendance: 'present', marks: 71 });
    // Whoever entered the marks cannot approve them.
    expect((await instA.postIf(`/reexam-attempts/${bala.id}/approve`, self.body.version)).status).toBe(409);
    const absent = await instA.postIf(`/reexam-attempts/${bala.id}/marks`, self.body.version, { attendance: 'absent' });
    await groupAdmin.postIf(`/reexam-attempts/${bala.id}/approve`, absent.body.version);
    const chitra = await of('Chitra');
    const lower = await instA.postIf(`/reexam-attempts/${chitra.id}/marks`, chitra.version, { attendance: 'present', marks: 40 });
    await groupAdmin.postIf(`/reexam-attempts/${chitra.id}/approve`, lower.body.version);

    const told = (await students.Asha.get('/me/notifications')).body.data.find((x: { kind: string }) => x.kind === 'exam.reattempt');
    expect(told).toMatchObject({ title: 'Re-exam marks: ECO101 End semester', body: 'You scored 55 out of 100. Your result will be revised.' });
    const away = (await students.Bala.get('/me/notifications')).body.data.find((x: { kind: string }) => x.kind === 'exam.reattempt');
    expect(away).toMatchObject({ title: 'Improvement marks: ECO101 End semester', body: 'You were marked absent, so your earlier marks stay.' });
    expect((await mine('Asha')).attempts[0]).toMatchObject({ status: 'approved', marks: 55, attendance: 'present' });
  });

  it('revises the result with the attempts, leaving the original marks and their history as they were', async () => {
    const run = await republish('Re-exam, June');
    // Re-exam: the new marks count. Absent: the earlier marks stay. Improvement, best of: 45 stays over 40.
    expect(subjectOf(run, 'Asha', 'ECO101')).toMatchObject({ total: 55, passed: true });
    expect(subjectOf(run, 'Bala', 'ECO101')).toMatchObject({ total: 70 });
    expect(subjectOf(run, 'Chitra', 'ECO101')).toMatchObject({ total: 45 });
    expect((await of('Asha')).inResult).toBe(true);

    const original = await owner(async (c) =>
      (await c.query(`select m.marks::float8 as marks, (select count(*)::int from exm.mark_history h where h.mark_id = m.id) as changes
                        from exm.reattempts a join exm.marks m on m.id = a.mark_id where a.enrolment_id = $1`, [ids.Asha])).rows[0],
    );
    expect(original).toEqual({ marks: 30, changes: 1 });
    const audit = await owner(async (c) =>
      (await c.query(`select distinct entity_type, action from ops.audit_logs where entity_type in ('exm.reattempts', 'exm.reexam_rounds') and institution_id = $1 order by 1, 2`, [w.institutions.a])).rows.map((r) => `${r.entity_type} ${r.action}`),
    );
    expect(audit).toEqual(['exm.reattempts insert', 'exm.reattempts update', 'exm.reexam_rounds insert', 'exm.reexam_rounds update']);

    // Under "latest", the improvement attempt counts even when lower.
    await setImprovement('latest', 1);
    expect(subjectOf(await republish('Improvement rule check'), 'Chitra', 'ECO101')).toMatchObject({ total: 40 });
    await setImprovement('best_of', 1);
  });

  it('keeps to the regulation: improvement attempts are limited, and none when it does not allow them', async () => {
    // Chitra used her one improvement attempt; Asha, now passed, may try to improve.
    expect(paper(await mine('Chitra'))).toMatchObject({ kind: 'improvement', blocked: 'you have used the 1 improvement attempt your regulation allows' });
    const c = paper(await mine('Chitra'))!;
    expect((await students.Chitra.post(`/me/enrolments/${ids.Chitra}/reexams`, { roundId, markId: c.markId })).body.detail).toBe(
      'You have used the 1 improvement attempt your regulation allows',
    );
    expect(paper(await mine('Asha'))).toMatchObject({ kind: 'improvement', blocked: null });
    await setImprovement('not_allowed', 0);
    expect(paper(await mine('Asha'))).toBeUndefined();
    await setImprovement('best_of', 1);
  });

  it('closes registration on the round\'s last day', async () => {
    await owner((c) => c.query(`update exm.reexam_rounds set registration_closes_on = $2 where id = $1`, [roundId, day(-1)]));
    const a = await mine('Asha');
    expect(a.rounds).toEqual([]);
    const r = await students.Asha.post(`/me/enrolments/${ids.Asha}/reexams`, { roundId, markId: paper(a)!.markId });
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/^Registration for Re-exam, June closed on /);
  });
});
