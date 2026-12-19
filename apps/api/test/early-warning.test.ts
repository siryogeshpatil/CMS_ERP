import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
const ids: Record<string, string> = {};
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

type Flag = { id: string; studentName: string; ruleName: string; status: string; lastValue: number; detail: string; version: number; canAct: boolean; mentorName: string | null };
const flags = async (c: Client, q = '') => {
  const r = await c.get(`/early-warning/flags?institutionId=${w.institutions.a}${q}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as Flag[];
};
const names = (fs: Flag[]) => fs.map((f) => `${f.studentName.split(' ')[0]}:${f.ruleName}`).sort();

/**
 * BCom 2026 with three active students. Over the last week Bala attended 1 of 4 lectures and
 * scored 5 of 20 in an approved unit test; Asha attended 4 of 4 and scored 18. Chitra owes
 * ₹5,000 due 30 days ago and has 2 backlogs in her latest published result.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University W') returning id`, [`UW${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RW', name: 'Regulation W' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2025-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UGW', name: 'Undergraduate' });
  ids.subject = (await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounts', subjectType: 'theory', credits: 4 })).body.id;
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCW', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids.subject });
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCW-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-W', startDate: day(-200), endDate: day(150) })).body.id;
  ids.term = (
    await instA.post('/academic-terms', { academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100) })
  ).body.id;
  for (const name of ['Asha', 'Bala', 'Chitra']) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2006-01-10', consent: { noticeVersion: 'N1', givenBy: 'self' },
    });
    ids[name] = (await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, admittedOn: '2026-07-01' })).body.id;
  }

  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    await c.query(`update stu.enrolments set status = 'active' where id = any ($1::uuid[])`, [[ids.Asha, ids.Bala, ids.Chitra]]);
    // Attendance: four lectures in the last week.
    const code = async (k: string, kind: string) =>
      (await c.query(`insert into att.status_codes (group_id, code, label, kind) values ($1, $2, $3, $4) returning id`, [g, `${k}${w.suffix}`.slice(0, 8), `Status ${k}`, kind])).rows[0].id;
    const present = await code('P', 'present');
    const absent = await code('A', 'absent');
    const ta = (
      await c.query(
        `insert into tt.teaching_assignments (group_id, institution_id, term_id, batch_id, subject_id, faculty_user_id) values ($1, $2, $3, $4, $5, $6) returning id`,
        [g, i, ids.term, ids.batch, ids.subject, w.users.facultyA.id],
      )
    ).rows[0].id;
    await c.query(`insert into att.settings (group_id, institution_id, marking_window_hours, warning_margin_percent) values ($1, $2, 720, 5)`, [g, i]);
    for (const n of [1, 2, 3, 4]) {
      const l = (
        await c.query(
          `insert into tt.lectures (group_id, institution_id, lecture_no, assignment_id, term_id, batch_id, subject_id, kind, faculty_user_id,
                                    scheduled_faculty_user_id, lecture_date, start_time, end_time, status, topic_covered)
           values ($1, $2, $3, $4, $5, $6, $7, 'lecture', $8, $8, $9, '09:00', '10:00', 'completed', 'Journal entries') returning id`,
          [g, i, `EW${w.suffix}-${n}`, ta, ids.term, ids.batch, ids.subject, w.users.facultyA.id, day(-n)],
        )
      ).rows[0].id;
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [g, i, l, ids.Asha, present]);
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [g, i, l, ids.Bala, n === 1 ? present : absent]);
    }
    // Marks: an approved unit test.
    const type = (await c.query(`insert into exm.exam_types (group_id, code, name, head) values ($1, $2, 'Internal', 'internal') returning id`, [g, `IW${w.suffix}`])).rows[0].id;
    const scheme = (
      await c.query(
        `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
         values ($1, $2, $3, $4, $5, '{"internal": {"formula": "sum", "outOf": 20}}') returning id`,
        [g, i, ids.pv, ids.subject, ids.year],
      )
    ).rows[0].id;
    const comp = (
      await c.query(`insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, 1, 'UT1', 20) returning id`, [
        g, i, scheme, type,
      ])
    ).rows[0].id;
    await c.query(`update exm.schemes set status = 'approved' where id = $1`, [scheme]);
    const sheet = (await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4) returning id`, [g, i, comp, ids.batch])).rows[0].id;
    for (const [e, m] of [[ids.Asha, 18], [ids.Bala, 5], [ids.Chitra, null]] as const) {
      await c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks) values ($1, $2, $3, $4, $5, $6)`, [
        g, i, sheet, e, m === null ? 'exempt' : 'present', m,
      ]);
    }
    for (const s of ['submitted', 'reviewed', 'approved']) await c.query(`update exm.mark_sheets set status = $2 where id = $1`, [sheet, s]);
    // Fees: ₹5,000 due 30 days ago.
    const fs = (
      await c.query(`insert into fin.fee_structures (group_id, institution_id, code, name, batch_id, academic_year_id, due_date) values ($1, $2, 'EW', 'Tuition', $3, $4, $5) returning id`, [
        g, i, ids.batch, ids.year, day(-30),
      ])
    ).rows[0].id;
    await c.query(
      `insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, due_date, total) values ($1, $2, $3, $4, $5, $6, 5000)`,
      [g, i, `INV-EW-${w.suffix}`, ids.Chitra, fs, day(-30)],
    );
    // Results: Chitra has 2 backlogs.
    const run = (
      await c.query(`insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id) values ($1, $2, $3, 1, $4) returning id`, [g, i, ids.batch, ids.year])
    ).rows[0].id;
    for (const [e, backlogs] of [[ids.Asha, 0], [ids.Chitra, 2]] as const) {
      await c.query(
        `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, credits_attempted, credits_earned, backlogs, subjects)
         values ($1, $2, $3, $4, $5, 20, $6, $7, '[]')`,
        [g, i, run, e, backlogs ? 'atkt' : 'pass', 20 - backlogs * 4, backlogs],
      );
    }
    await c.query(`update exm.result_runs set status = 'published' where id = $1`, [run]);
  });
});

afterAll(() => t?.close());

describe('early warning (DSH-02)', () => {
  it('lets the institution set its own rules, each checked for its settings', async () => {
    const base = { institutionId: w.institutions.a, severity: 'high' };
    // Settings must fit the kind of rule.
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Low attendance', kind: 'attendance_below', params: { percent: 75 } })).status).toBe(422);
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Low attendance', kind: 'attendance_below', params: { percent: 175, days: 7, minLectures: 3 } })).status).toBe(422);
    const rules = [
      { name: 'Attendance under 60% this week', kind: 'attendance_below', params: { percent: 60, days: 7, minLectures: 3 } },
      { name: 'Unit tests under 40%', kind: 'marks_below', params: { percent: 40, days: 30, minAssessments: 1 }, severity: 'medium' },
      { name: 'Fees overdue', kind: 'fees_overdue', params: { graceDays: 15, minAmount: 1000 }, severity: 'low' },
      { name: 'Two or more backlogs', kind: 'backlogs', params: { count: 2 } },
    ];
    for (const r of rules) {
      const res = await instA.post('/early-warning/rules', { ...base, ...r });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      ids[r.kind] = res.body.id;
    }
    expect((await instA.post('/early-warning/rules', { ...base, ...rules[0] })).status).toBe(409);
    // Only those who manage rules set them; nobody outside the institution sees them.
    expect((await hod.post('/early-warning/rules', { ...base, ...rules[3], name: 'Other' })).status).toBe(403);
    expect((await instB.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await faculty.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).status).toBe(200);
  });

  it('assigns mentors from the institution’s staff', async () => {
    const staff = await instA.get(`/early-warning/staff?institutionId=${w.institutions.a}`);
    expect(staff.body.data.map((s: { id: string }) => s.id)).toContain(w.users.facultyA.id);
    expect(staff.body.data.map((s: { id: string }) => s.id)).not.toContain(w.users.instAdminB.id);
    expect((await instA.put('/early-warning/mentors', { enrolmentIds: [ids.Bala], mentorUserId: w.users.instAdminB.id })).status).toBe(409);
    expect((await faculty.put('/early-warning/mentors', { enrolmentIds: [ids.Bala], mentorUserId: w.users.facultyA.id })).status).toBe(403);
    // The HOD assigns mentors in the department.
    const r = await hod.put('/early-warning/mentors', { enrolmentIds: [ids.Bala, ids.Chitra], mentorUserId: w.users.facultyA.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const list = await hod.get(`/early-warning/mentors?batchId=${ids.batch}`);
    expect(Object.fromEntries(list.body.data.map((s: { name: string; mentorName: string | null }) => [s.name.split(' ')[0], s.mentorName]))).toEqual({
      Asha: null, Bala: 'faculty-a', Chitra: 'faculty-a',
    });
    expect((await instB.get(`/early-warning/mentors?batchId=${ids.batch}`)).status).toBe(404);
  });

  it('flags students by the rules, tells the mentor, and keeps flags to those who may see them', async () => {
    expect((await hod.post('/early-warning/run', { institutionId: w.institutions.a })).status).toBe(403);
    const run = await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body).toEqual({ raised: 4, live: 4 });
    const all = await flags(instA);
    expect(names(all)).toEqual(['Bala:Attendance under 60% this week', 'Bala:Unit tests under 40%', 'Chitra:Fees overdue', 'Chitra:Two or more backlogs']);
    const att = all.find((f) => f.ruleName.startsWith('Attendance'))!;
    expect(att.lastValue).toBe(25);
    expect(att.detail).toBe('Attendance 25% over the last 7 days (4 lectures)');
    expect(all.find((f) => f.ruleName === 'Fees overdue')!.detail).toMatch(/^₹5000 overdue on 1 invoice/);
    // Checking again raises nothing new.
    expect((await instA.post('/early-warning/run', { institutionId: w.institutions.a })).body).toEqual({ raised: 0, live: 4 });

    // The mentor was told once per flag.
    const told = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ntf.notifications where user_id = $1 and kind = 'ews.flag'`, [w.users.facultyA.id])).rows[0].n,
    );
    expect(told).toBe(4);
    // The mentor sees their mentees' flags; HOD sees the department's; another institution sees nothing.
    expect(await flags(faculty, '&mine=true')).toHaveLength(4);
    expect(await flags(hod)).toHaveLength(4);
    expect((await instB.get(`/early-warning/flags?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await instB.get(`/early-warning/flags/${att.id}`)).status).toBe(404);
    // Flags never change the student's records: attendance and marks are as they were.
    const marks = await owner(async (c) => (await c.query(`select count(*)::int as n from att.marks where enrolment_id = $1`, [ids.Bala])).rows[0].n);
    expect(marks).toBe(4);
  });

  it('records interventions and closes a flag with its outcome; clears flags whose condition no longer holds', async () => {
    const all = await flags(faculty, '&mine=true');
    const att = all.find((f) => f.ruleName.startsWith('Attendance'))!;
    expect(att.canAct).toBe(true);
    expect((await faculty.post(`/early-warning/flags/${att.id}/interventions`, { kind: 'meeting', happenedOn: day(1), notes: 'Met Bala' })).status).toBe(422);
    const i = await faculty.post(`/early-warning/flags/${att.id}/interventions`, {
      kind: 'meeting', happenedOn: day(0), notes: 'Met Bala; she was unwell. Agreed a catch-up plan.', followUpOn: day(7),
    });
    expect(i.status, JSON.stringify(i.body)).toBe(201);
    expect(i.body.status).toBe('in_progress');
    expect(i.body.interventionList).toHaveLength(1);
    expect(i.body.interventionList[0].by).toBe('faculty-a');
    const closed = await faculty.postIf(`/early-warning/flags/${att.id}/close`, i.body.version, { outcome: 'Attendance back above 80% after the plan.' });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect((await faculty.post(`/early-warning/flags/${att.id}/interventions`, { kind: 'other', happenedOn: day(0), notes: 'Late note' })).status).toBe(409);

    // Chitra pays: on the next check her fees flag clears by itself.
    await owner(async (c) => {
      await c.query(`update fin.invoices set paid = 5000 where enrolment_id = $1`, [ids.Chitra]);
    });
    const run = await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    // Bala's attendance still matches, so a new flag is raised after the closed one.
    expect(run.body).toEqual({ raised: 1, live: 3 });
    const fees = (await flags(instA, '&status=cleared'))[0];
    expect(fees.ruleName).toBe('Fees overdue');
    // Switching a rule off clears its flags.
    const rules = (await instA.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).body.data as { id: string; kind: string; version: number }[];
    const backlog = rules.find((r) => r.kind === 'backlogs')!;
    expect((await instA.patch(`/early-warning/rules/${backlog.id}`, { active: false }, backlog.version)).status).toBe(200);
    await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    expect(names(await flags(instA))).toEqual(['Bala:Attendance under 60% this week', 'Bala:Unit tests under 40%']);
    expect((await flags(instA, '&status=closed'))[0].studentName).toMatch(/^Bala/);
  });

  it('runs the daily check for every institution with active rules', async () => {
    await owner(async (c) => {
      await c.query(`update ews.rules set last_run_at = now() - interval '1 day' where institution_id = $1`, [w.institutions.a]);
    });
    const n = await t.app.get((await import('../src/ews/early-warning.service')).EarlyWarningService).sweep();
    expect(n).toBeGreaterThanOrEqual(0);
    const last = await owner(async (c) => (await c.query(`select min(last_run_at) > now() - interval '1 minute' as fresh from ews.rules where institution_id = $1 and active`, [w.institutions.a])).rows[0].fresh);
    expect(last).toBe(true);
  });
});

describe('role dashboards (DSH-01)', () => {
  type Card = { key: string; value: number; detail: string | null };
  const cards = async (c: Client) => {
    const r = await c.get('/dashboard');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return Object.fromEntries((r.body.cards as Card[]).map((x) => [x.key, x]));
  };

  it('shows each user live figures for their own scope only', async () => {
    const a = await cards(instA);
    expect(a.students.value).toBe(3);
    expect(a.ews.value).toBe(2);
    expect(a.ews.detail).toBe('1 high severity, 2 with no intervention yet');
    expect(a['fees-overdue'].value).toBe(0);
    expect(a['fees-month']).toBeDefined();
    // The HOD's figures are the department's; the mentor sees their mentees.
    const h = await cards(hod);
    expect(h.students.value).toBe(3);
    expect(h.ews.value).toBe(2);
    expect(h['fees-overdue']).toBeUndefined();
    const f = await cards(faculty);
    expect(f['ews-mine'].value).toBe(1);
    expect(f['ews-mine'].detail).toBe('of 2 mentees');
    expect(f.students).toBeUndefined();
    expect(f.ews).toBeUndefined();
    // Another institution's administrator sees none of college A's students or flags.
    const b = await cards(instB);
    expect(b.students.value).toBe(0);
    expect(b.ews.value).toBe(0);
    // A user with no roles gets an empty dashboard, not an error.
    const none = await Client.signIn(t, w.users.noRoles);
    expect((await none.get('/dashboard')).body.cards).toEqual([]);
  });
});
