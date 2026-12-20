import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUrl, Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
let hr: Client;
const ids: Record<string, string> = {};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (n: number) => iso(new Date(Date.now() + n * 86_400_000));
const plus = (s: string, n: number) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
const inbox = async (c: Client, kind: string) => (await c.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === kind);
const me = async (c: Client) => {
  const r = await c.get(`/me/hr?leaveYear=${monday.slice(0, 4)}`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.data[0];
};
const balance = async (c: Client, code: string) => (await me(c)).balances.find((b: { code: string }) => b.code === code);

/** A Monday at least two weeks away whose working week stays in one calendar year. */
let monday = '';

/**
 * College A: Faculty A (Commerce) teaches; HOD A heads Commerce; an HR administrator keeps
 * the records. College C is another group's college and must see nothing.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const hrUser = await owner(async (c) => {
    const email = `hr-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Harini HR', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('hr_admin'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  ids.hrUser = hrUser.id;
  hr = await Client.signIn(t, hrUser);

  let m = new Date(Date.now() + 14 * 86_400_000);
  while (m.getUTCDay() !== 1) m = new Date(m.getTime() + 86_400_000);
  monday = iso(m);
  if (plus(monday, 4).slice(0, 4) !== monday.slice(0, 4)) monday = plus(monday, 7);

  // A small timetable for the workload: one subject taught by Faculty A, three hours a week.
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University H') returning id`, [`UH${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RH', name: 'Regulation H' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2023-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  const batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-H', startDate: day(-60), endDate: day(300) })).body.id;
  const term = await instA.post('/academic-terms', {
    academicYearId: ids.year, programmeVersionId: pv.body.id, periodSeq: 1, label: 'Semester 1', startDate: day(-60), endDate: day(200),
  });
  expect(term.status, JSON.stringify(term.body)).toBe(201);
  const a = await instA.post('/teaching-assignments', { termId: term.body.id, batchId: batch, subjectId: sub.body.id, facultyUserId: w.users.facultyA.id });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  expect((await instA.post(`/teaching-assignments/${a.body.id}/slots`, { weekday: 1, startTime: '09:00', endTime: '10:00' })).status).toBe(201);
  expect((await instA.post(`/teaching-assignments/${a.body.id}/slots`, { weekday: 3, startTime: '09:00', endTime: '11:00' })).status).toBe(201);
  const l1 = await instA.post('/lectures', { assignmentId: a.body.id, lectureDate: day(-3), startTime: '20:00', endTime: '21:00' });
  const l2 = await instA.post('/lectures', { assignmentId: a.body.id, lectureDate: day(-2), startTime: '20:00', endTime: '21:30' });
  expect([l1.status, l2.status]).toEqual([201, 201]);
  await owner((c) => c.query(`update tt.lectures set status = 'completed', topic_covered = 'Journal entries', completed_at = now() where id = $1`, [l1.body.id]));
  // A holiday in the leave week.
  await owner((c) =>
    c.query(`insert into acad.calendar_events (group_id, institution_id, academic_year_id, event_type, title, start_date, end_date) values ($1, $2, $3, 'holiday', 'Founders day', $4, $4)`, [
      w.groups.g1, w.institutions.a, ids.year, plus(monday, 2),
    ]),
  );
});
afterAll(() => t.close());

describe('staff profiles', () => {
  it('links user accounts to staff profiles, behind the HR permissions', async () => {
    const f = await hr.post('/staff', {
      institutionId: w.institutions.a, email: w.users.facultyA.email, employeeCode: 'T-001', departmentId: w.departments.a, category: 'teaching',
      employment: 'permanent', designation: 'Assistant Professor', joinedOn: '2020-06-15', expectedWeeklyHours: 16, priorExperienceMonths: 24,
    });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    ids.faculty = f.body.id;
    expect(f.body).toMatchObject({ name: 'faculty-a', departmentName: 'Commerce', status: 'active', canManage: true, qualifications: [] });
    const h = await hr.post('/staff', {
      institutionId: w.institutions.a, email: w.users.hodA.email, employeeCode: 'T-002', departmentId: w.departments.a, category: 'teaching',
      employment: 'permanent', designation: 'Associate Professor', joinedOn: '2012-07-01',
    });
    ids.hod = h.body.id;
    const self = await hr.post('/staff', {
      institutionId: w.institutions.a, email: `hr-a.${w.suffix.toLowerCase()}@example.test`, employeeCode: 'A-001', category: 'non_teaching',
      employment: 'contract', designation: 'HR Officer', joinedOn: '2024-01-01',
    });
    ids.hrStaff = self.body.id;

    expect((await hr.post('/staff', { institutionId: w.institutions.a, email: w.users.noRoles.email, employeeCode: 'T-001', category: 'teaching', employment: 'visiting', designation: 'Guest', joinedOn: '2024-01-01' })).status).toBe(409);
    expect((await hr.post('/staff', { institutionId: w.institutions.a, email: w.users.facultyA.email, employeeCode: 'T-009', category: 'teaching', employment: 'visiting', designation: 'Guest', joinedOn: '2024-01-01' })).status).toBe(409);
    const nobody = await hr.post('/staff', { institutionId: w.institutions.a, email: 'nobody@example.test', employeeCode: 'T-010', category: 'teaching', employment: 'visiting', designation: 'Guest', joinedOn: '2024-01-01' });
    expect(nobody.status).toBe(422);
    expect(nobody.body.detail).toMatch(/Invite them under Users/);
    const otherDept = await hr.post('/staff', { institutionId: w.institutions.a, email: w.users.noRoles.email, employeeCode: 'T-011', departmentId: w.departments.b, category: 'teaching', employment: 'visiting', designation: 'Guest', joinedOn: '2024-01-01' });
    expect(otherDept.status).toBe(409);

    expect((await faculty.get('/staff')).status).toBe(403);
    expect((await faculty.post('/staff', {})).status).toBe(403);
    expect((await instC.get(`/staff/${ids.faculty}`)).status).toBe(404);
    // The head of department sees their department only.
    const hodList = (await hod.get(`/staff?institutionId=${w.institutions.a}`)).body.data.map((s: { employeeCode: string }) => s.employeeCode);
    expect(hodList.sort()).toEqual(['T-001', 'T-002']);
    expect((await hod.get(`/staff/${ids.hrStaff}`)).status).toBe(404);
    expect((await hod.patch(`/staff/${ids.faculty}`, { designation: 'Professor' }, f.body.version)).status).toBe(403);
    const up = await hr.patch(`/staff/${ids.faculty}`, { designation: 'Assistant Professor (Stage 2)' }, f.body.version);
    expect(up.body.designation).toBe('Assistant Professor (Stage 2)');
    expect((await hr.patch(`/staff/${ids.faculty}`, { designation: 'X Y' }, f.body.version)).status).toBe(412);
  });

  it('lets staff keep their own profile and records, which HR verifies', async () => {
    const mine = await me(faculty);
    expect(mine).toMatchObject({ id: ids.faculty, employeeCode: 'T-001', institutionId: w.institutions.a });
    const p = await faculty.patch(`/me/hr/${ids.faculty}/profile`, { specialisation: 'Financial accounting', orcid: '0000-0002-1825-0097' }, mine.version);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect((await faculty.patch(`/me/hr/${ids.faculty}/profile`, { designation: 'Principal' }, p.body.version)).status).toBe(422);
    expect((await faculty.patch(`/me/hr/${ids.hod}/profile`, { bio: 'x' }, 1)).status).toBe(404);

    const q = await faculty.post(`/me/hr/${ids.faculty}/records/qualifications`, { level: 'doctorate', degree: 'PhD', subject: 'Commerce', awardedBy: 'University of Pune', year: 2019 });
    expect(q.status, JSON.stringify(q.body)).toBe(201);
    expect(q.body.verifiedAt).toBeNull();
    const net = await faculty.post(`/me/hr/${ids.faculty}/records/qualifications`, { level: 'eligibility_test', degree: 'UGC-NET', awardedBy: 'UGC', year: 2016 });
    const v = await hr.postIf(`/staff-records/qualifications/${q.body.id}/verify`, q.body.version, { verified: true });
    expect(v.body).toMatchObject({ verifiedBy: 'Harini HR' });
    expect(v.body.verifiedAt).not.toBeNull();
    await hr.postIf(`/staff-records/qualifications/${net.body.id}/verify`, net.body.version, { verified: true });
    // Changing a verified entry clears the verification.
    const e = await faculty.patch(`/me/hr/records/qualifications/${q.body.id}`, { grade: 'Awarded' }, v.body.version);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect(e.body.verifiedAt).toBeNull();
    const v2 = await hr.postIf(`/staff-records/qualifications/${q.body.id}/verify`, e.body.version, { verified: true });
    expect((await faculty.del(`/me/hr/records/qualifications/${q.body.id}`, v2.body.version)).status).toBe(409);
    expect((await hod.del(`/me/hr/records/qualifications/${q.body.id}`, v2.body.version)).status).toBe(404);

    const article = { kind: 'journal_article', title: 'GST and small traders', venue: 'Indian Journal of Commerce', year: 2025, identifier: '10.1000/ijc.2025.7', indexing: ['ugc_care'], role: 'First author' };
    const r = await faculty.post(`/me/hr/${ids.faculty}/records/research`, article);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await hr.postIf(`/staff-records/research/${r.body.id}/verify`, r.body.version, { verified: true });
    expect((await faculty.post(`/me/hr/${ids.faculty}/records/research`, { ...article, amount: 50000 })).status).toBe(422);
    const project = await hr.post(`/staff/${ids.faculty}/research`, { kind: 'funded_project', title: 'Rural credit study', venue: 'ICSSR', year: 2026, amount: 450000, role: 'Principal investigator' });
    expect(project.body.verifiedAt).not.toBeNull(); // entered by HR
    const unverified = await faculty.post(`/me/hr/${ids.faculty}/records/research`, { kind: 'conference_paper', title: 'Draft paper', year: 2026 });
    expect(unverified.body.verifiedAt).toBeNull();

    const fdp = await faculty.post(`/me/hr/${ids.faculty}/records/development`, {
      kind: 'fdp', title: 'Outcome-based education', organiser: 'UGC-HRDC Pune', mode: 'online', startDate: day(-40), endDate: day(-35),
    });
    expect(fdp.body).toMatchObject({ days: 6, role: 'participant' });
    await hr.postIf(`/staff-records/development/${fdp.body.id}/verify`, fdp.body.version, { verified: true });
    expect((await faculty.post(`/me/hr/${ids.faculty}/records/development`, { kind: 'fdp', title: 'Backwards', organiser: 'Someone', mode: 'online', startDate: day(-1), endDate: day(-5) })).status).toBe(422);
    expect((await faculty.post(`/me/hr/${ids.faculty}/records/awards`, {})).status).toBe(422);

    const detail = await hod.get(`/staff/${ids.faculty}`);
    expect(detail.body.qualifications).toHaveLength(2);
    expect(detail.body.research.map((x: { title: string }) => x.title)).toEqual(expect.arrayContaining(['GST and small traders', 'Rural credit study']));
    expect(detail.body.canManage).toBe(false);
  });
});

describe('leave', () => {
  it('sets the leave year, weekly off days and leave types', async () => {
    expect((await faculty.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7] })).status).toBe(403);
    const s = await hr.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [6, 7] });
    expect(s.body).toMatchObject({ weeklyOff: [6, 7], version: 1 });
    expect((await hr.put('/hr/settings', { institutionId: w.institutions.a, leaveYearStartMonth: 1, weeklyOff: [7] })).status).toBe(428);
    expect((await instC.get(`/hr/settings?institutionId=${w.institutions.a}`)).status).toBe(404);

    const cl = await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'CL', name: 'Casual leave', annualQuota: 8, maxDaysAtOnce: 5 });
    expect(cl.status, JSON.stringify(cl.body)).toBe(201);
    ids.cl = cl.body.id;
    ids.ml = (await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'ML', name: 'Medical leave', annualQuota: 10, halfDayAllowed: false })).body.id;
    ids.dl = (await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'DL', name: 'Duty leave', annualQuota: null, minNoticeDays: 3, forCategory: 'teaching' })).body.id;
    expect((await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'cl', name: 'Again', annualQuota: 1 })).status).toBe(409);
    expect((await hr.post('/leave-types', { institutionId: w.institutions.a, code: 'XL', name: 'Odd', annualQuota: 1.3 })).status).toBe(422);
    // Duty leave is for teaching staff only.
    expect((await me(hr)).balances.map((b: { code: string }) => b.code)).toEqual(['CL', 'ML']);
  });

  it('counts working days only and keeps the balance, holding pending requests', async () => {
    // Monday to Friday, with a holiday on Wednesday: four days.
    const r = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: monday, toDate: plus(monday, 4), reason: 'Family wedding' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ days: 4, status: 'pending', typeCode: 'CL' });
    ids.req1 = r.body.id;
    expect(await balance(faculty, 'CL')).toMatchObject({ quota: 8, pending: 4, taken: 0, available: 4 });

    const tooMany = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 7), toDate: plus(monday, 11), reason: 'Travel' });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.detail).toMatch(/only 4 days of Casual leave are left/i);
    expect((await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.ml, fromDate: plus(monday, 1), toDate: plus(monday, 1), reason: 'Overlap' })).status).toBe(409);
    expect((await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 5), toDate: plus(monday, 6), reason: 'Weekend' })).body.detail).toMatch(/no working days/i);
    expect((await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.ml, fromDate: plus(monday, 7), toDate: plus(monday, 7), half: 'first_half', reason: 'Half' })).status).toBe(422);
    expect((await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.dl, fromDate: day(1), toDate: day(1), reason: 'Exam duty' })).body.detail).toMatch(/3 days' notice/i);
    expect((await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: day(-45), toDate: day(-45), reason: 'Old' })).body.detail).toMatch(/entered by HR/i);

    const half = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 7), toDate: plus(monday, 7), half: 'second_half', reason: 'Bank work' });
    expect(half.body.days).toBe(0.5);
    ids.req2 = half.body.id;
    // Nobody applies on someone else's profile.
    expect((await faculty.post(`/me/hr/${ids.hod}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 14), toDate: plus(monday, 14), reason: 'Not mine' })).status).toBe(404);
  });

  it('lets the head of department decide, never on their own leave, and tells the staff member', async () => {
    expect((await faculty.get('/leave-requests')).status).toBe(403);
    const pending = (await hod.get(`/leave-requests?status=pending`)).body.data;
    const req = pending.find((p: { id: string }) => p.id === ids.req1);
    expect(req).toMatchObject({ staffName: 'faculty-a', days: 4, available: 3.5, canDecide: true });
    expect((await hod.postIf(`/leave-requests/${ids.req1}/decide`, req.version, { approve: false, note: 'no' })).status).toBe(422);
    const ok = await hod.postIf(`/leave-requests/${ids.req1}/decide`, req.version, { approve: true, note: 'Enjoy' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', decidedBy: 'hod-a' });
    expect((await hod.postIf(`/leave-requests/${ids.req1}/decide`, ok.body.version, { approve: true })).status).toBe(409);
    expect((await hod.postIf(`/leave-requests/${ids.req1}/decide`, req.version, { approve: true })).status).toBe(412);
    expect((await inbox(faculty, 'hr.leave'))[0]).toMatchObject({ title: 'Casual leave approved', link: '/my-hr' });
    expect(await balance(faculty, 'CL')).toMatchObject({ taken: 4, pending: 0.5, available: 3.5 });

    const own = await hod.post(`/me/hr/${ids.hod}/leave`, { leaveTypeId: ids.ml, fromDate: plus(monday, 8), toDate: plus(monday, 8), reason: 'Check-up' });
    expect((await hod.postIf(`/leave-requests/${own.body.id}/decide`, own.body.version, { approve: true })).status).toBe(403);
    const byHr = await hr.postIf(`/leave-requests/${own.body.id}/decide`, own.body.version, { approve: true });
    expect(byHr.body.status).toBe('approved');
    // HR's own staff record is outside the head of department's department.
    const hrLeave = await hr.post(`/me/hr/${ids.hrStaff}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 8), toDate: plus(monday, 8), reason: 'Personal' });
    expect((await hod.postIf(`/leave-requests/${hrLeave.body.id}/decide`, hrLeave.body.version, { approve: true })).status).toBe(404);
    expect((await instC.postIf(`/leave-requests/${hrLeave.body.id}/decide`, hrLeave.body.version, { approve: true })).status).toBe(404);
  });

  it('lets staff withdraw, HR cancel approved leave and adjust balances', async () => {
    const w2 = await faculty.post(`/me/hr/leave/${ids.req2}/withdraw`);
    expect(w2.body.status).toBe('withdrawn');
    expect((await faculty.post(`/me/hr/leave/${ids.req2}/withdraw`)).status).toBe(409);
    expect((await hod.post(`/me/hr/leave/${ids.req1}/withdraw`)).status).toBe(404);

    const req = (await hr.get(`/leave-requests?staffId=${ids.faculty}&status=approved`)).body.data[0];
    expect((await hr.postIf(`/leave-requests/${req.id}/cancel`, req.version, { reason: 'x' })).status).toBe(422);
    const c = await hr.postIf(`/leave-requests/${req.id}/cancel`, req.version, { reason: 'Wedding postponed' });
    expect(c.body).toMatchObject({ status: 'cancelled', cancelReason: 'Wedding postponed' });
    expect((await inbox(faculty, 'hr.leave_cancelled'))[0].body).toMatch(/Wedding postponed/);
    expect(await balance(faculty, 'CL')).toMatchObject({ taken: 0, pending: 0, available: 8 });

    const year = Number(monday.slice(0, 4));
    const adj = await hr.post('/leave-adjustments', { staffId: ids.faculty, leaveTypeId: ids.cl, leaveYear: year, days: 2, reason: 'Carried forward from last year' });
    expect(adj.status, JSON.stringify(adj.body)).toBe(201);
    expect((await hod.post('/leave-adjustments', { staffId: ids.faculty, leaveTypeId: ids.cl, leaveYear: year, days: 2, reason: 'Not allowed' })).status).toBe(403);
    const other = await instC.post('/leave-types', { institutionId: w.institutions.c, code: 'CL', name: 'Casual leave', annualQuota: 12 });
    expect((await hr.post('/leave-adjustments', { staffId: ids.faculty, leaveTypeId: other.body.id, leaveYear: year, days: 2, reason: 'Wrong college' })).status).toBe(409);
    // HR enters leave already taken, on a weekday about seven weeks ago (Saturday and Sunday are off).
    let back = -50;
    while ([0, 6].includes(new Date(`${day(back)}T00:00:00Z`).getUTCDay())) back -= 1;
    const entered = await hr.post('/leave-requests', { staffId: ids.faculty, leaveTypeId: ids.ml, fromDate: day(back), toDate: day(back), reason: 'Fever, informed by phone' });
    expect(entered.status, JSON.stringify(entered.body)).toBe(201);
    const detail = await hr.get(`/staff/${ids.faculty}?leaveYear=${year}`);
    expect(detail.body.adjustments[0]).toMatchObject({ typeCode: 'CL', days: 2, createdBy: 'Harini HR' });
    expect(detail.body.balances.find((b: { code: string }) => b.code === 'CL').available).toBe(10);
  });
});

describe('workload', () => {
  it('reads timetabled hours and lectures taken against the expected load', async () => {
    expect((await faculty.get(`/hr/workload?institutionId=${w.institutions.a}&from=${day(-30)}&to=${day(0)}`)).status).toBe(403);
    const r = await hod.get(`/hr/workload?institutionId=${w.institutions.a}&from=${day(-30)}&to=${day(0)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const f = r.body.data.find((x: { staffId: string }) => x.staffId === ids.faculty);
    expect(f).toMatchObject({ timetableHours: 3, lecturesTaken: 1, hoursTaught: 1, notMarked: 1, expectedWeeklyHours: 16, flag: 'under' });
    expect(r.body.data.map((x: { employeeCode: string }) => x.employeeCode)).not.toContain('A-001');
    expect((await instC.get(`/hr/workload?institutionId=${w.institutions.a}&from=${day(-30)}&to=${day(0)}`)).status).toBe(404);
  });
});

describe('appraisal', () => {
  const criteria = [
    { key: 'teaching', label: 'Teaching and learning', max: 40 },
    { key: 'research', label: 'Research and publications', max: 30 },
    { key: 'service', label: 'Service to the institution', max: 30 },
  ];
  it('runs a cycle: self-appraisal, review by the head of department, acknowledgement', async () => {
    expect((await hr.post('/appraisal-cycles', { institutionId: w.institutions.a, title: 'Bad', periodFrom: day(-300), periodTo: day(-1), criteria: [...criteria, criteria[0]] })).status).toBe(422);
    const c = await hr.post('/appraisal-cycles', { institutionId: w.institutions.a, title: 'Annual appraisal', periodFrom: '2025-01-01', periodTo: day(10), criteria, forCategory: 'teaching' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({ status: 'draft', maxTotal: 100 });
    expect((await me(faculty)).appraisals).toHaveLength(0);
    expect((await faculty.put(`/me/hr/${ids.faculty}/appraisals/${c.body.id}`, { scores: {}, submit: false })).status).toBe(404);
    const open = await hr.postIf(`/appraisal-cycles/${c.body.id}/open`, c.body.version);
    expect(open.body.status).toBe('open');
    expect((await hr.patch(`/appraisal-cycles/${c.body.id}`, { title: 'Renamed', criteria: criteria.slice(0, 2) }, open.body.version)).status).toBe(409);

    const mine = (await me(faculty)).appraisals[0];
    expect(mine).toMatchObject({ appraisal: null, facts: { research: 3, indexedResearch: 1, programmes: 1, programmeDays: 6, lecturesTaken: 1 } });
    const save = (scores: Record<string, number>, submit: boolean) => faculty.put(`/me/hr/${ids.faculty}/appraisals/${c.body.id}`, { scores, note: 'Taught three courses', submit });
    expect((await save({ teaching: 41 }, false)).status).toBe(422);
    expect((await save({ teaching: 35, extra: 1 }, false)).status).toBe(422);
    const draft = await save({ teaching: 35 }, false);
    expect(draft.body.status).toBe('draft');
    let cycle = await hod.get(`/appraisal-cycles/${c.body.id}`);
    expect(cycle.body.staff.find((s: { staffId: string }) => s.staffId === ids.faculty)).toMatchObject({ status: 'draft', appraisalId: null, selfTotal: null });
    expect((await hod.get(`/appraisals/${draft.body.id}`)).status).toBe(404);
    expect((await save({ teaching: 35 }, true)).body.detail).toMatch(/score every criterion/i);
    const sub = await save({ teaching: 35, research: 22.5, service: 20 }, true);
    expect(sub.body.status).toBe('submitted');
    expect((await save({ teaching: 40, research: 30, service: 30 }, true)).status).toBe(409);
    // Non-teaching staff are not in a teaching cycle.
    expect((await hr.put(`/me/hr/${ids.hrStaff}/appraisals/${c.body.id}`, { scores: {}, submit: false })).status).toBe(409);

    cycle = await hod.get(`/appraisal-cycles/${c.body.id}`);
    const row = cycle.body.staff.find((s: { staffId: string }) => s.staffId === ids.faculty);
    expect(row).toMatchObject({ status: 'submitted', selfTotal: 77.5, canReview: true });
    const a = await hod.get(`/appraisals/${row.appraisalId}`);
    expect(a.body).toMatchObject({ staffName: 'faculty-a', selfNote: 'Taught three courses', canReview: true, facts: { programmeDays: 6 } });
    expect((await faculty.get(`/appraisals/${row.appraisalId}`)).status).toBe(403);
    expect((await hod.postIf(`/appraisals/${row.appraisalId}/review`, a.body.version, { scores: { teaching: 30 }, note: 'Good teaching' })).status).toBe(422);
    const rv = await hod.postIf(`/appraisals/${row.appraisalId}/review`, a.body.version, { scores: { teaching: 34, research: 20, service: 22 }, note: 'Strong teaching; publish more' });
    expect(rv.status, JSON.stringify(rv.body)).toBe(200);
    expect(rv.body).toMatchObject({ status: 'reviewed', reviewedBy: 'hod-a' });
    expect((await inbox(faculty, 'hr.appraisal'))[0].body).toBe('Annual appraisal');

    const hodOwn = await hod.put(`/me/hr/${ids.hod}/appraisals/${c.body.id}`, { scores: { teaching: 40, research: 30, service: 30 }, submit: true });
    expect((await hod.postIf(`/appraisals/${hodOwn.body.id}/review`, hodOwn.body.version, { scores: { teaching: 40, research: 30, service: 30 }, note: 'Excellent me' })).status).toBe(403);

    const ack = await faculty.post(`/me/hr/appraisals/${row.appraisalId}/acknowledge`, { comment: 'Thank you' });
    expect(ack.body).toMatchObject({ status: 'acknowledged', staffComment: 'Thank you' });
    expect((await faculty.post(`/me/hr/appraisals/${row.appraisalId}/acknowledge`, {})).status).toBe(409);
    expect((await hod.postIf(`/appraisals/${row.appraisalId}/review`, ack.body.version, { scores: { teaching: 1, research: 1, service: 1 }, note: 'Changed my mind' })).status).toBe(409);
    expect((await me(faculty)).appraisals[0].appraisal).toMatchObject({ status: 'acknowledged', reviewNote: 'Strong teaching; publish more' });

    const closed = await hr.postIf(`/appraisal-cycles/${c.body.id}/close`, (await hr.get(`/appraisal-cycles/${c.body.id}`)).body.version);
    expect(closed.body.status).toBe('closed');
    expect((await hr.del(`/appraisal-cycles/${c.body.id}`, closed.body.version)).status).toBe(409);
    expect((await instC.get(`/appraisal-cycles/${c.body.id}`)).status).toBe(404);
  });
});

describe('report and integrity', () => {
  it('reports staff, qualifications, verified research and programmes, and leave taken', async () => {
    expect((await faculty.get(`/hr/report?institutionId=${w.institutions.a}`)).status).toBe(403);
    const r = await hr.get(`/hr/report?institutionId=${w.institutions.a}&fromYear=2020&toYear=2030`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.teaching).toMatchObject({ total: 2, doctorates: 1, eligibilityTests: 1, permanent: 2 });
    const research = r.body.research.filter((x: { kind: string }) => x.kind === 'journal_article' || x.kind === 'funded_project' || x.kind === 'conference_paper');
    expect(research.map((x: { kind: string }) => x.kind).sort()).toEqual(['funded_project', 'journal_article']); // the unverified paper is left out
    expect(research.find((x: { kind: string }) => x.kind === 'funded_project').amount).toBe(450000);
    expect(r.body.development[0]).toMatchObject({ kind: 'fdp', n: 1, days: 6 });
    expect(r.body.byDesignation.length).toBe(3);
  });

  it('relieves staff, cancelling approved leave after they leave', async () => {
    const s = await hr.get(`/staff/${ids.hod}`);
    const rel = await hr.postIf(`/staff/${ids.hod}/relieve`, s.body.version, { relievedOn: plus(monday, 7), reason: 'Retired on superannuation' });
    expect(rel.status, JSON.stringify(rel.body)).toBe(200);
    expect(rel.body).toMatchObject({ status: 'relieved' });
    expect(rel.body.leave.find((l: { fromDate: string }) => l.fromDate === plus(monday, 8)).status).toBe('cancelled');
    expect((await hod.post(`/me/hr/${ids.hod}/leave`, { leaveTypeId: ids.cl, fromDate: plus(monday, 1), toDate: plus(monday, 1), reason: 'After leaving' })).status).toBe(409);
  });

  it('lets no one change leave decisions or appraisals by going around the API', async () => {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query(`update hrm.leave_requests set status = 'approved'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update hrm.appraisals set review_scores = '{}'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`select hrm.tell(null, null, null, 'x', 'x', 'x', null)`)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
    await expect(owner((o) => o.query(`update hrm.leave_adjustments set days = 100`))).rejects.toMatchObject({ code: '42501' });
    const audited = await owner(async (o) =>
      (await o.query(`select distinct entity_type from ops.audit_logs where entity_type like 'hrm.%' and group_id = $1 order by 1`, [w.groups.g1])).rows.map((r) => r.entity_type),
    );
    expect(audited).toEqual(
      expect.arrayContaining(['hrm.appraisal_cycles', 'hrm.appraisals', 'hrm.development', 'hrm.leave_adjustments', 'hrm.leave_requests', 'hrm.leave_types', 'hrm.qualifications', 'hrm.research', 'hrm.settings', 'hrm.staff']),
    );
  });
});
