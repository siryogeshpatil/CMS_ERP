import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let instC: Client;
let faculty: Client;
let student: Client;
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const isoWeekday = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.${w.suffix}@example.test`.toLowerCase();

/**
 * College A: BCOM with COM101 in semester 1, a batch, a term around today, three students
 * (s1 and s2 with email addresses, s3 without), a COM101 timetable slot and one marked lecture.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University P') returning id`, [`UP${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RP', name: 'Regulation P' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  ids.COM101 = (
    await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 })
  ).body.id;
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids.COM101 });
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-P', startDate: day(-200), endDate: day(150) })).body.id;
  ids.term = (
    await instA.post('/academic-terms', {
      academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100),
    })
  ).body.id;
  for (const [k, name, email] of [['s1', 'Asha', true], ['s2', 'Bala', true], ['s3', 'Charu', false]] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2005-03-14', email: email ? emailOf(k) : null, consent,
    });
    ids[`${k}Student`] = s.body.id;
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, admittedOn: day(-90) });
    expect(e.status, k).toBe(201);
    ids[k] = e.body.id;
  }

  // Timetable and one lecture, marked: s1 present, s2 absent.
  const a = await instA.post('/teaching-assignments', { termId: ids.term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });
  ids.assignment = a.body.id;
  await instA.post(`/teaching-assignments/${ids.assignment}/slots`, { weekday: isoWeekday(day(0)), startTime: '09:00', endTime: '10:00' });
  const codes: Record<string, string> = {};
  for (const [code, label, kind] of [['P', 'Present', 'present'], ['A', 'Absent', 'absent']]) {
    const c = await groupAdmin.post('/attendance-status-codes', { groupId: w.groups.g1, code, label, kind });
    expect(c.status, code).toBe(201);
    codes[code] = c.body.id;
  }
  await instA.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 72, warningMarginPercent: 5 });
  const lec = await instA.post('/lectures', { assignmentId: ids.assignment, lectureDate: day(-1), startTime: '09:00', endTime: '10:00' });
  const marked = await faculty.put(`/lectures/${lec.body.id}/attendance`, {
    topicCovered: 'Journal entries',
    marks: [
      { enrolmentId: ids.s1, statusCodeId: codes.P },
      { enrolmentId: ids.s2, statusCodeId: codes.A },
      { enrolmentId: ids.s3, statusCodeId: codes.P },
    ],
  });
  expect(marked.status).toBe(200);

  // A published result for period 1 and a draft for period 2 (the exams tests cover how they are made).
  await owner(async (c) => {
    const run = async (period: number, publish: boolean) => {
      const r = (
        await c.query(
          `insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id, revision, computed_at)
           values ($1, $2, $3, $4, $5, 1, now()) returning id`,
          [w.groups.g1, w.institutions.a, ids.batch, period, ids.year],
        )
      ).rows[0].id;
      for (const k of ['s1', 's2']) {
        await c.query(
          `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, sgpa, cgpa, credits_attempted, credits_earned, backlogs, subjects)
           values ($1, $2, $3, $4, 'pass', 8.5, 8.5, 4, 4, 0, '[{"code":"COM101","grade":"A","points":8}]')`,
          [w.groups.g1, w.institutions.a, r, ids[k]],
        );
      }
      if (publish) await c.query(`update exm.result_runs set status = 'published', published_at = now() where id = $1`, [r]);
    };
    await run(1, true);
    await run(2, false);
  });
});
afterAll(() => t.close());

describe('giving students portal access', () => {
  it('lets only staff with the permission, in the student\'s institution, give access', async () => {
    expect((await faculty.post(`/students/${ids.s1Student}/portal-access`)).status).toBe(403);
    expect((await instB.post(`/students/${ids.s1Student}/portal-access`)).status).toBe(404);
    expect((await instC.get(`/students/${ids.s1Student}/portal-access`)).status).toBe(404);
    const noEmail = await instA.post(`/students/${ids.s3Student}/portal-access`);
    expect(noEmail.status).toBe(422);
    expect(JSON.stringify(noEmail.body)).toMatch(/email address first/);
    expect((await instA.get(`/students/${ids.s1Student}/portal-access`)).body).toMatchObject({ status: 'none', email: emailOf('s1') });
  });

  it('creates the account, sends the sign-in link, and refuses a second grant', async () => {
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${ids.s1Student}/portal-access`);
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ status: 'invited', email: emailOf('s1') });
    ids.s1User = g.body.userId;
    const mail = t.mailer.outbox.slice(sent);
    expect(mail.map((m) => [m.to, m.template])).toEqual([[emailOf('s1'), 'account_invite']]);
    expect((await instA.post(`/students/${ids.s1Student}/portal-access`)).status).toBe(409);
    await instA.post(`/students/${ids.s2Student}/portal-access`);

    // The student sets a password from the link and signs in.
    const set = await request(t.http).post('/api/v1/auth/password/reset').send({ token: mail[0].data.token, newPassword: PASSWORD });
    expect(set.status).toBe(204);
    student = await Client.signIn(t, { id: ids.s1User, email: emailOf('s1') }, PASSWORD);
    const me = await student.get('/auth/me');
    expect(me.body.permissions).toEqual(expect.arrayContaining(['portal.self.view']));
    expect((await instA.get(`/students/${ids.s1Student}/portal-access`)).body.status).toBe('active');
  });
});

describe('the student portal', () => {
  it('shows the student their own enrolment, timetable, attendance and published results', async () => {
    const e = await student.get('/me/enrolments');
    expect(e.status).toBe(200);
    expect(e.body.data).toHaveLength(1);
    expect(e.body.data[0]).toMatchObject({ enrolmentId: ids.s1, firstName: 'Asha', programmeLabel: 'BCOM 2026', batchCode: 'BCOM-26', status: 'admitted' });

    const tt = await student.get(`/me/enrolments/${ids.s1}/timetable`);
    expect(tt.body.data).toEqual([
      expect.objectContaining({ weekday: isoWeekday(day(0)), startTime: '09:00', endTime: '10:00', subjectCode: 'COM101', facultyName: 'faculty-a' }),
    ]);
    expect((await student.get(`/me/enrolments/${ids.s1}/timetable?on=${day(150)}`)).body.data).toEqual([]);

    const att = await student.get(`/me/enrolments/${ids.s1}/attendance`);
    expect(att.body.rules).toMatchObject({ minimumPercent: 75 });
    expect(att.body.terms).toEqual([
      expect.objectContaining({ termLabel: 'Semester 1', percent: 100, standing: 'eligible', subjects: [expect.objectContaining({ subjectCode: 'COM101', conducted: 1, present: 1 })] }),
    ]);

    const res = await student.get(`/me/enrolments/${ids.s1}/results`);
    expect(res.body.data).toEqual([expect.objectContaining({ periodSeq: 1, status: 'pass', sgpa: 8.5 })]); // the draft for period 2 is not shown
  });

  it("never shows another student's records or any staff screen", async () => {
    for (const path of ['timetable', 'attendance', 'results']) {
      expect((await student.get(`/me/enrolments/${ids.s2}/${path}`)).status, path).toBe(404);
    }
    expect((await student.get(`/students/${ids.s2Student}`)).status).toBe(403);
    expect((await student.get('/students')).status).toBe(403);
    expect((await student.get(`/result-runs?batchId=${ids.batch}`)).status).toBe(403);
    expect((await student.post(`/students/${ids.s2Student}/portal-access`)).status).toBe(403);
    // The student role may list institutions, but their session sees no institution data at all.
    expect((await student.get('/institutions')).body.data).toEqual([]);
    expect((await faculty.get('/me/enrolments')).status).toBe(403);
  });
});

describe('taking access away', () => {
  it('needs a reason, signs the student out and is audited', async () => {
    expect((await instA.del(`/students/${ids.s1Student}/portal-access`)).status).toBe(422);
    expect((await instB.del(`/students/${ids.s1Student}/portal-access`)).status).toBe(404);
    const r = await instA.agent
      .delete(`/api/v1/students/${ids.s1Student}/portal-access`)
      .set('X-CSRF-Token', instA.csrf)
      .set('X-Reason', encodeURIComponent('Left the college'));
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('revoked');
    expect((await student.get('/me/enrolments')).status).toBe(401);
    const audit = await owner(
      async (c) =>
        (await c.query(`select reason from ops.audit_logs where entity_type = 'iam.user_role_assignments' and entity_id in (select id from iam.user_role_assignments where user_id = $1) and reason is not null`, [ids.s1User])).rows,
    );
    expect(audit.map((a) => a.reason)).toContain('Left the college');

    // Access can be given again; the student keeps their password.
    const sent = t.mailer.outbox.length;
    expect((await instA.post(`/students/${ids.s1Student}/portal-access`)).body.status).toBe('active');
    expect(t.mailer.outbox.length).toBe(sent);
    const back = await Client.signIn(t, { id: ids.s1User, email: emailOf('s1') }, PASSWORD);
    expect((await back.get('/me/enrolments')).body.data).toHaveLength(1);
  });
});
