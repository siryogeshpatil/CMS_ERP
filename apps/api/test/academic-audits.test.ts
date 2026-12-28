import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
const ids: Record<string, string> = {};

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-AAA', startDate: days(-200), endDate: days(160) })).body.id;
  ids.yearB = (await instB.post('/academic-years', { institutionId: w.institutions.b, label: 'AY-AAB', startDate: days(-200), endDate: days(160) })).body.id;
});
afterAll(() => t.close());

describe('academic audits', () => {
  it('records a department audit with findings and recommendations, and fixes it once approved', async () => {
    const body = { institutionId: w.institutions.a, academicYearId: ids.year, departmentId: w.departments.a, kind: 'external', auditDate: days(-20), auditors: 'Dr A. Kulkarni (external expert); IQAC coordinator', scope: 'Teaching plans, mentoring, results' };
    expect((await hod.post('/accreditation/audits', body)).status).toBe(403);
    expect((await instB.post('/accreditation/audits', body)).status).toBe(404);
    // The year and department must be the institution's own.
    expect((await instA.post('/accreditation/audits', { ...body, academicYearId: ids.yearB })).status).toBe(422);
    const a = await instA.post('/accreditation/audits', body);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body).toMatchObject({ status: 'draft', kind: 'external', yearLabel: 'AY-AAA', departmentName: expect.any(String), recommendations: [] });
    ids.audit = a.body.id;
    let d = await instA.post(`/accreditation/audits/${ids.audit}/recommendations`, { recommendation: 'Publish lesson plans before term starts', responsible: 'HOD', dueOn: days(-2) });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    d = await instA.post(`/accreditation/audits/${ids.audit}/recommendations`, { recommendation: 'Hold remedial classes for slow learners', responsible: 'Class teachers', dueOn: days(40) });
    expect(d.body.recommendations.map((r: { seq: number }) => r.seq)).toEqual([1, 2]);

    expect((await instA.postIf(`/accreditation/audits/${ids.audit}/approve`, d.body.version)).status).toBe(409);
    const written = await instA.patch(`/accreditation/audits/${ids.audit}`, { findings: 'Lesson plans were incomplete in two of five courses. Mentoring records are good.' }, d.body.version);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect((await hod.postIf(`/accreditation/audits/${ids.audit}/approve`, written.body.version)).status).toBe(403);
    const ok = await instA.postIf(`/accreditation/audits/${ids.audit}/approve`, written.body.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', approvedBy: expect.any(String) });
    expect((await instA.patch(`/accreditation/audits/${ids.audit}`, { findings: 'Changed' }, ok.body.version)).status).toBe(409);
    expect((await instA.post(`/accreditation/audits/${ids.audit}/recommendations`, { recommendation: 'Late', responsible: 'Someone' })).status).toBe(409);
    expect((await instA.del(`/accreditation/audits/${ids.audit}`, ok.body.version)).status).toBe(409);
    expect((await instB.get(`/accreditation/audits/${ids.audit}`)).status).toBe(404);
    expect((await hod.get(`/accreditation/audits/${ids.audit}`)).body).toMatchObject({ canManage: false, canApprove: false });
  });

  it('tracks compliance with each recommendation and reports it for the year', async () => {
    const a = (await instA.get(`/accreditation/audits/${ids.audit}`)).body;
    const [r1, r2] = a.recommendations;
    expect([r1.overdue, r2.overdue]).toEqual([true, false]);
    expect((await instA.patch(`/accreditation/audits/recommendations/${r1.id}`, { status: 'complied' }, r1.version)).status).toBe(422);
    expect((await instA.patch(`/accreditation/audits/recommendations/${r1.id}`, { recommendation: 'Reworded' }, r1.version)).status).toBe(409);
    const done = await instA.patch(`/accreditation/audits/recommendations/${r1.id}`, { status: 'complied', compliance: 'Lesson plans of all courses are on the portal' }, r1.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.recommendations[0]).toMatchObject({ status: 'complied', overdue: false, closedOn: days(0) });

    // A draft audit is left out of the report.
    const draft = await instA.post('/accreditation/audits', { institutionId: w.institutions.a, academicYearId: ids.year, auditDate: days(-1), auditors: 'IQAC team' });
    expect(draft.body).toMatchObject({ departmentName: null, kind: 'internal' });
    await instA.post(`/accreditation/audits/${draft.body.id}/recommendations`, { recommendation: 'Review library hours', responsible: 'Librarian' });

    const list = await hod.get(`/accreditation/audits?institutionId=${w.institutions.a}`);
    expect(list.body.data.map((x: { unitName: string }) => x.unitName)).toEqual(['Whole institution', expect.any(String)]);
    expect(list.body.data[1]).toMatchObject({ recommendations: 2, pending: 1, overdue: 0, status: 'approved' });
    expect((await instB.get(`/accreditation/audits?institutionId=${w.institutions.a}`)).status).toBe(404);

    const report = await hod.get(`/accreditation/audits/compliance?institutionId=${w.institutions.a}&academicYearId=${ids.year}`);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body).toMatchObject({ yearLabel: 'AY-AAA', totals: { recommendations: 2, complied: 1, inProgress: 0, open: 1, dropped: 0, overdue: 0 } });
    expect((await hod.get(`/accreditation/audits/compliance?institutionId=${w.institutions.a}&academicYearId=${ids.yearB}`)).status).toBe(404);
    const csv = await hod.get(`/accreditation/audits/compliance?institutionId=${w.institutions.a}&academicYearId=${ids.year}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Lesson plans of all courses are on the portal');
    const xlsx = await hod.get(`/accreditation/audits/compliance?institutionId=${w.institutions.a}&academicYearId=${ids.year}&format=xlsx`).buffer(true);
    expect(xlsx.status).toBe(200);

    const cur = (await instA.get(`/accreditation/audits/${draft.body.id}`)).body;
    expect((await instA.del(`/accreditation/audits/${draft.body.id}`, cur.version)).status).toBe(204);
    const audit = await owner(async (c) => (await c.query(`select action from ops.audit_logs where entity_type = 'qa.audit_recommendations' and entity_id = $1 order by at`, [r1.id])).rows);
    expect(audit.map((x) => x.action)).toEqual(['insert', 'update']);
  });
});
