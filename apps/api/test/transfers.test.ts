import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let instC: Client;
let faculty: Client;
let ids: Record<string, string>;
const enrolment = (id: string) => owner(async (c) => (await c.query('select * from stu.enrolments where id = $1', [id])).rows[0]);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  // Asha passed COM101 (4 credits, grade A) in the published semester 1 result.
  await owner(async (c) => {
    await c.query('alter table exm.results disable trigger user');
    await c.query(
      `update exm.results set subjects = jsonb_build_array(jsonb_build_object('subjectId', $2::text, 'code', 'COM101', 'name', 'Accounts',
                                                                              'credits', 4, 'passed', true, 'grade', 'A', 'points', 9)) where enrolment_id = $1`,
      [ids.Asha, ids.subject],
    );
    await c.query('alter table exm.results enable trigger user');
  });
  // College B (same group) runs BCom too, with its own accounts subject ACC1 in semester 1.
  const pv = (await instA.get(`/programme-versions/${ids.pv}`)).body;
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UGT', name: 'Undergraduate T' });
  ids.accB = (await instB.post('/subjects', { institutionId: w.institutions.b, departmentId: w.departments.b, code: 'ACC1', name: 'Accounting I', subjectType: 'theory', credits: 4 })).body.id;
  const p = await instB.post('/programmes', { institutionId: w.institutions.b, departmentId: w.departments.b, categoryId: cat.body.id, code: 'BCB', name: 'BCom' });
  const pvB = await instB.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: pv.regulationVersionId, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instB.get(`/programme-versions/${pvB.body.id}/structure`)).body;
  await instB.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids.accB });
  await instB.postIf(`/programme-versions/${pvB.body.id}/publish`, (await instB.get(`/programme-versions/${pvB.body.id}`)).body.version);
  ids.batchB = (await instB.post('/batches', { programmeVersionId: pvB.body.id, code: 'BCB-26', name: 'BCom B 2026', admissionYear: 2026 })).body.id;
  ids.batchA27 = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCW-27', name: 'BCom 2027', admissionYear: 2027 })).body.id;
  ids.d1 = (await instA.post(`/batches/${ids.batch}/divisions`, { code: 'D1' })).body.id;
  ids.d2 = (await instA.post(`/batches/${ids.batch}/divisions`, { code: 'D2', capacity: 1 })).body.id;
  await owner((c) => c.query('update stu.enrolments set division_id = $2 where id = any ($1::uuid[])', [[ids.Bala, ids.Chitra], ids.d1]));
});
afterAll(() => t.close());

describe('within the college', () => {
  it('moves a student to another division at once, within its capacity', async () => {
    const body = { kind: 'division', toDivisionId: ids.d2, effectiveOn: day(0), reason: 'Moved to the morning division' };
    expect((await faculty.post(`/enrolments/${ids.Bala}/transfers`, body)).status).toBe(403);
    expect((await instB.post(`/enrolments/${ids.Bala}/transfers`, body)).status).toBe(404);
    const r = await instA.post(`/enrolments/${ids.Bala}/transfers`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ kind: 'division', status: 'completed', fromDivision: 'D1', toDivision: 'D2' });
    expect((await enrolment(ids.Bala)).division_id).toBe(ids.d2);
    const full = await instA.post(`/enrolments/${ids.Chitra}/transfers`, { ...body, reason: 'Wants the morning division' });
    expect(full.status).toBe(409);
    expect(full.body.detail).toMatch(/Division is full/);
  });

  it('moves a student to another batch, closing the old enrolment and opening a new one', async () => {
    const r = await instA.post(`/enrolments/${ids.Chitra}/transfers`, {
      kind: 'batch', batchId: ids.batchA27, effectiveOn: day(0), reason: 'Rejoins with the next batch after a break', periodSeq: 1,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ kind: 'batch', status: 'completed', fromBatch: 'BCW-26', toBatch: 'BCW-27' });
    const old = await enrolment(ids.Chitra);
    const now = await enrolment(r.body.toEnrolmentId);
    expect(old.status).toBe('transferred');
    expect([now.status, now.student_id, now.batch_id]).toEqual(['active', old.student_id, ids.batchA27]);
    const history = await owner(async (c) => (await c.query('select to_status, reason from stu.enrolment_status_history where enrolment_id = $1 order by changed_at', [ids.Chitra])).rows);
    expect(history.at(-1)).toMatchObject({ to_status: 'transferred', reason: 'Transferred: Rejoins with the next batch after a break' });
  });
});

describe('between colleges', () => {
  it('the receiving college sees the request, places the student and carries over credits', async () => {
    const r = await instA.post(`/enrolments/${ids.Asha}/transfers`, {
      kind: 'institution', toInstitutionId: w.institutions.b, effectiveOn: day(0), reason: 'Family moved to the other campus city',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe('pending');
    ids.tAsha = r.body.id;
    expect((await instA.post(`/enrolments/${ids.Asha}/transfers`, { kind: 'institution', toInstitutionId: w.institutions.b, effectiveOn: day(0), reason: 'Again please' })).status).toBe(409);
    expect((await instA.post(`/enrolments/${ids.Bala}/transfers`, { kind: 'institution', toInstitutionId: w.institutions.c, effectiveOn: day(0), reason: 'Other group' })).status).toBe(422);

    const incoming = (await instB.get(`/transfers?institutionId=${w.institutions.b}&direction=incoming&status=pending`)).body.data;
    expect(incoming).toHaveLength(1);
    expect(incoming[0]).toMatchObject({ studentName: 'Asha Rao', fromInstitutionId: w.institutions.a, fromBatch: 'BCW-26' });
    expect(incoming[0].passed.map((s: { code: string; credits: number }) => [s.code, Number(s.credits)])).toEqual([['COM101', 4]]);
    // Before it completes, college B still cannot open Asha's record.
    const sid = (await enrolment(ids.Asha)).student_id;
    expect((await instB.get(`/students/${sid}`)).status).toBe(404);
    expect((await instC.get(`/transfers/${ids.tAsha}`)).status).toBe(404);
    expect((await instA.post(`/transfers/${ids.tAsha}/accept`, { batchId: ids.batchB })).status).toBe(403);

    const badCredit = await instB.post(`/transfers/${ids.tAsha}/accept`, { batchId: ids.batchB, credits: [{ fromSubjectId: ids.accB, toSubjectId: ids.accB }] });
    expect(badCredit.status).toBe(422);
    const ok = await instB.post(`/transfers/${ids.tAsha}/accept`, { batchId: ids.batchB, credits: [{ fromSubjectId: ids.subject, toSubjectId: ids.accB }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'completed', toBatch: 'BCB-26' });
    expect(ok.body.credits).toEqual([{ subjectId: ids.accB, code: 'ACC1', name: 'Accounting I', fromSubjectCode: 'COM101', credits: 4, grade: 'A', points: 9 }]);
    expect((await enrolment(ids.Asha)).status).toBe('transferred');
    const now = await enrolment(ok.body.toEnrolmentId);
    expect([now.institution_id, now.status]).toEqual([w.institutions.b, 'active']);
    expect((await instB.get(`/students/${sid}`)).status).toBe(200);
    // The credited subject counts as done: she is not on its class list.
    expect(await owner(async (c) => (await c.query('select acad.takes($1, $2) as x', [now.id, ids.accB])).rows[0].x)).toBe(false);
    // Both colleges see the completed transfer; it cannot be accepted twice.
    expect((await instA.get(`/transfers/${ids.tAsha}`)).body.status).toBe('completed');
    expect((await instB.post(`/transfers/${ids.tAsha}/accept`, { batchId: ids.batchB })).status).toBe(409);
  });

  it('the receiving college can turn a request down and the sending college can withdraw one', async () => {
    const ask = () => instA.post(`/enrolments/${ids.Bala}/transfers`, { kind: 'institution', toInstitutionId: w.institutions.b, effectiveOn: day(0), reason: 'Wants to study closer to home' });
    const first = (await ask()).body.id;
    expect((await instA.post(`/transfers/${first}/reject`, { note: 'Not ours to decide' })).status).toBe(403);
    const rej = await instB.post(`/transfers/${first}/reject`, { note: 'No seats in BCom this year' });
    expect(rej.body).toMatchObject({ status: 'rejected', decisionNote: 'No seats in BCom this year' });
    const second = (await ask()).body.id;
    expect((await instB.post(`/transfers/${second}/cancel`, { note: 'x'.repeat(5) })).status).toBe(403);
    expect((await instA.post(`/transfers/${second}/cancel`, { note: 'The student changed her mind' })).body.status).toBe('cancelled');
    expect((await enrolment(ids.Bala)).status).toBe('active');

    const audit = await owner(async (c) =>
      (await c.query(`select distinct action from ops.audit_logs where entity_type = 'stu.transfers' and institution_id = $1 order by 1`, [w.institutions.a])).rows.map((r) => r.action),
    );
    expect(audit).toEqual(['insert', 'update']);
  });
});
