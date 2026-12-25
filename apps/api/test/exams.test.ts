import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RULES_TEMPLATE, type RulesV1 } from '../src/acad/rules';
import { renderMessage } from '../src/auth/mailer';
import { headScore, periodOutcome, periodSubjects, roundTo, schemeProblems } from '../src/exm/compute';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};
const sheets: Record<string, { id: string; version: number }> = {};

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
/** The SRS example rules, except a student may carry only one backlog. */
const RULES: RulesV1 = { ...RULES_TEMPLATE, progression: { atkt: { maxBacklogs: 1, mustClearBeforePeriod: null } } };

/**
 * College A: BCOM semester 1 has COM101 and COM102 (4 credits each), one batch, an academic year
 * and term, four students, and faculty-a teaching COM101.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University E') returning id`, [`UE${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RE', name: 'Regulation E' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01', rules: RULES });
  expect(rv.status).toBe(201);
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  for (const code of ['COM101', 'COM102', 'COM999']) {
    ids[code] = (
      await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code, name: `Subject ${code}`, subjectType: 'theory', credits: 4 })
    ).body.id;
  }
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  for (const code of ['COM101', 'COM102']) await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids[code] });
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-E', startDate: day(-200), endDate: day(150) })).body.id;
  ids.term = (
    await instA.post('/academic-terms', {
      academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100),
    })
  ).body.id;
  const a = await instA.post('/teaching-assignments', { termId: ids.term, batchId: ids.batch, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });
  expect(a.status).toBe(201);

  const people: [string, string, string | null][] = [
    ['s1', 'Asha', null],
    ['s2', 'Bala', `bala.${w.suffix}@example.test`],
    ['s3', 'Charu', null],
    ['s4', 'Dev', null],
  ];
  for (const [k, name, email] of people) {
    const s = await instA.post('/students', { institutionId: w.institutions.a, firstName: name, gender: 'female', dateOfBirth: '2005-03-14', email, consent });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, admittedOn: day(-90) });
    expect(e.status, k).toBe(201);
    ids[k] = e.body.id;
  }
});
afterAll(() => t.close());

describe('result rules (pure)', () => {
  const sc = (max: number, marks: number | null, attendance: 'present' | 'absent' | 'exempt' = 'present', weight: number | null = null) => ({
    max, marks, attendance, weight,
  });

  it('works out each head formula, leaving exempt components out', () => {
    expect(headScore({ formula: 'sum', outOf: 40 }, [sc(20, 15), sc(20, 10)]).obtained).toBe(25);
    expect(headScore({ formula: 'scaled', outOf: 60 }, [sc(100, 75)]).obtained).toBe(45);
    expect(headScore({ formula: 'best_n', outOf: 20, n: 1 }, [sc(20, 8), sc(20, 16)]).obtained).toBe(16);
    expect(headScore({ formula: 'average', outOf: 10 }, [sc(20, 10), sc(10, 10)]).obtained).toBeCloseTo(7.5);
    expect(headScore({ formula: 'weighted', outOf: 100 }, [sc(50, 50, 'present', 25), sc(50, 0, 'present', 75)]).obtained).toBe(25);
    expect(headScore({ formula: 'sum', outOf: 20 }, [sc(10, 8), sc(10, null, 'exempt')]).obtained).toBe(16);
    expect(headScore({ formula: 'sum', outOf: 20 }, [sc(20, null, 'absent')])).toMatchObject({ obtained: 0, absent: true });
  });

  it('does the arithmetic in exact decimals and rounds only as the regulation says', () => {
    expect(headScore({ formula: 'sum', outOf: 0.3 }, [sc(0.1, 0.1), sc(0.2, 0.2)]).obtained).toBe(0.3);
    expect(schemeProblems({ internal: { formula: 'sum', outOf: 40 } }, [13.3, 13.3, 13.4].map((max, i) => ({ head: 'internal', name: `T${i}`, max, weight: null })))).toEqual([]);
    expect(roundTo(2.675, 2, 'half_up')).toBe(2.68);
    expect(roundTo(1.005, 2, 'half_up')).toBe(1.01);
    expect(roundTo(0.125, 2, 'half_even')).toBe(0.12);
    expect(roundTo(0.135, 2, 'half_even')).toBe(0.14);
    expect(roundTo(39.001, 0, 'up')).toBe(40);
    expect(roundTo(39.999, 0, 'down')).toBe(39);
    // 33.3% of an external out of 60 is 19.98: exactly the shortfall the grace rule sees.
    const r = periodSubjects({ ...RULES, rounding: { ...RULES.rounding, marksDecimals: 2 } }, [
      {
        subjectId: 'X', code: 'X', name: 'X', credits: 4, missing: false,
        heads: { internal: { rule: { formula: 'sum', outOf: 40 }, scores: [sc(40, 30)] }, external: { rule: { formula: 'scaled', outOf: 60 }, scores: [sc(100, 33.3)] } },
      },
    ]);
    expect(r[0]).toMatchObject({ total: 49.98, grace: 4.02, passed: true });
    expect(r[0].heads.external.obtained).toBe(19.98);
  });

  it('lists what stops a scheme from being approved', () => {
    const p = schemeProblems({ internal: { formula: 'sum', outOf: 40 }, external: { formula: 'best_n', outOf: 60, n: 2 } }, [
      { head: 'internal', name: 'UT1', max: 20, weight: null },
      { head: 'external', name: 'End', max: 60, weight: null },
      { head: 'practical', name: 'Lab', max: 10, weight: null },
    ]);
    expect(p).toEqual([
      'Lab counts towards "practical", which this scheme has no rule for',
      '"internal" adds its components, so their maximums must total 40 (they total 20)',
      '"external" takes the best 2 but has only 1 components',
    ]);
  });

  it('gives grace to the subjects that need the least, within the limits, and grades from the regulation', () => {
    const subject = (code: string, internal: number, external: number) => ({
      subjectId: code, code, name: code, credits: 4, missing: false,
      heads: { internal: { rule: { formula: 'sum' as const, outOf: 40 }, scores: [sc(40, internal)] }, external: { rule: { formula: 'sum' as const, outOf: 60 }, scores: [sc(60, external)] } },
    });
    // Needs 3, 4 and 6 marks: the 6 is over the per-subject limit of 5; 3 + 4 stays within the period limit of 10.
    const out = periodSubjects(RULES, [subject('A', 20, 21), subject('B', 20, 20), subject('C', 20, 18), subject('D', 36, 54)]);
    expect(out.map((s) => [s.code, s.grace, s.passed, s.grade])).toEqual([
      ['A', 3, true, 'P'],
      ['B', 4, true, 'P'],
      ['C', 0, false, 'F'],
      ['D', 0, true, 'O'],
    ]);
    const tight = periodSubjects({ ...RULES, grace: { maxPerSubject: 5, maxPerPeriod: 5, onlyToPass: true } }, [subject('A', 20, 21), subject('B', 20, 20)]);
    expect(tight.map((s) => s.grace)).toEqual([3, 0]);
  });

  it('builds SGPA, CGPA, backlogs and ATKT from the regulation', () => {
    const now = [
      { credits: 4, points: 8, passed: true, taken: true, withheld: false },
      { credits: 2, points: 0, passed: false, taken: true, withheld: false },
    ] as never;
    const o = periodOutcome(RULES, now, [{ sgpa: 6, subjects: [{ credits: 4, points: 6, passed: true, taken: true, withheld: false }] }]);
    expect(o).toEqual({ status: 'atkt', sgpa: 8, cgpa: 7, creditsAttempted: 6, creditsEarned: 4, backlogs: 1 });
    const strict = periodOutcome({ ...RULES, progression: { atkt: null } }, now, []);
    expect(strict.status).toBe('fail');
    const avg = periodOutcome({ ...RULES, gpa: { ...RULES.gpa, cgpa: 'average_of_sgpa', includeFailedInSgpa: true } }, now, [{ sgpa: 6, subjects: [] }]);
    expect(avg.sgpa).toBe(5.33);
    expect(avg.cgpa).toBe(5.67);
  });
});

describe('exam setup', () => {
  it('keeps exam types per group, each counting towards a regulation head', async () => {
    const mk = (code: string, head: string) => groupAdmin.post('/exam-types', { groupId: w.groups.g1, code, name: `Exam ${code}`, head });
    ids.INT = (await mk('INT', 'internal')).body.id;
    ids.EXT = (await mk('EXT', 'external')).body.id;
    const lab = await mk('LAB', 'practical');
    expect(lab.status).toBe(201);
    ids.LAB = lab.body.id;
    expect((await mk('INT', 'internal')).status).toBe(409);
    expect((await faculty.post('/exam-types', { groupId: w.groups.g1, code: 'X1', name: 'Exam X1', head: 'internal' })).status).toBe(403);
    expect((await instC.post('/exam-types', { groupId: w.groups.g1, code: 'X2', name: 'Exam X2', head: 'internal' })).status).toBe(403);
    const seen = await faculty.get(`/exam-types?groupId=${w.groups.g1}`);
    expect(seen.body.data.map((x: { code: string }) => x.code).sort()).toEqual(['EXT', 'INT', 'LAB']);
    expect((await instC.get(`/exam-types?groupId=${w.groups.g1}`)).body.data).toEqual([]);
  });

  it('requires review by default, and lets the institution turn it off', async () => {
    expect((await hod.get(`/exam-settings/${w.institutions.a}`)).body).toEqual({ institutionId: w.institutions.a, reviewRequired: true, questionApprovalRequired: true });
    expect((await hod.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: false })).status).toBe(403);
    expect((await instB.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: false })).status).toBe(404);
    expect((await instA.post('/exam-types', { groupId: w.groups.g1, code: 'X3', name: 'Exam X3', head: 'internal' })).status).toBe(403);
  });
});

describe('assessment schemes', () => {
  it('starts from the regulation heads and refuses heads it has no passing rule for', async () => {
    const tpl = await hod.get(`/assessment-schemes/template?programmeVersionId=${ids.pv}`);
    expect(Object.keys(tpl.body).sort()).toEqual(['external', 'internal']);
    const base = { programmeVersionId: ids.pv, academicYearId: ids.year };
    const bad = await hod.post('/assessment-schemes', { ...base, subjectId: ids.COM101, heads: { internal: { formula: 'sum', outOf: 40 }, practical: { formula: 'sum', outOf: 60 } } });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toMatch(/no passing rule for \\"practical\\"/);
    const off = await hod.post('/assessment-schemes', { ...base, subjectId: ids.COM999, heads: { internal: { formula: 'sum', outOf: 40 } } });
    expect(off.status).toBe(409);
    expect(off.body.detail).toMatch(/not in this programme version's curriculum/i);
    expect((await faculty.post('/assessment-schemes', { ...base, subjectId: ids.COM101, heads: { internal: { formula: 'sum', outOf: 40 } } })).status).toBe(403);

    const s101 = await hod.post('/assessment-schemes', {
      ...base, subjectId: ids.COM101, heads: { internal: { formula: 'sum', outOf: 40 }, external: { formula: 'scaled', outOf: 60 } },
    });
    expect(s101.status).toBe(201);
    ids.s101 = s101.body.id;
    expect((await hod.post('/assessment-schemes', { ...base, subjectId: ids.COM101, heads: { internal: { formula: 'sum', outOf: 40 } } })).status).toBe(409);
    ids.s102 = (
      await instA.post('/assessment-schemes', {
        ...base, subjectId: ids.COM102, heads: { internal: { formula: 'best_n', outOf: 40, n: 1 }, external: { formula: 'scaled', outOf: 60 } },
      })
    ).body.id;
  });

  it('approves only a complete scheme, by someone allowed to, and then freezes it', async () => {
    const add = (scheme: string, examTypeId: string, seq: number, name: string, maxMarks: number) =>
      hod.post(`/assessment-schemes/${scheme}/components`, { examTypeId, seq, name, maxMarks });
    await add(ids.s101, ids.INT, 1, 'Unit test 1', 20);
    await add(ids.s101, ids.LAB, 3, 'Lab', 10);
    let s = (await add(ids.s101, ids.EXT, 4, 'End semester', 100)).body;
    expect(s.problems).toEqual([
      'Lab counts towards "practical", which this scheme has no rule for',
      '"internal" adds its components, so their maximums must total 40 (they total 20)',
    ]);
    expect((await hod.postIf(`/assessment-schemes/${ids.s101}/approve`, s.version)).status).toBe(403);
    const early = await instA.postIf(`/assessment-schemes/${ids.s101}/approve`, s.version);
    expect(early.status).toBe(422);
    expect(early.body.errors).toHaveLength(2);

    const lab = s.components.find((c: { name: string }) => c.name === 'Lab');
    expect((await hod.del(`/scheme-components/${lab.id}`)).status).toBe(204);
    s = (await add(ids.s101, ids.INT, 2, 'Unit test 2', 20)).body;
    expect(s.problems).toEqual([]);
    const ok = await instA.postIf(`/assessment-schemes/${ids.s101}/approve`, s.version);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', subjectCode: 'COM101' });

    const ut1 = ok.body.components[0];
    expect((await hod.patch(`/scheme-components/${ut1.id}`, { maxMarks: 25 }, ut1.version)).status).toBe(409);
    expect((await hod.patch(`/assessment-schemes/${ids.s101}`, { heads: { internal: { formula: 'sum', outOf: 50 } } }, ok.body.version)).status).toBe(409);
    expect((await add(ids.s101, ids.INT, 5, 'Unit test 3', 10)).status).toBe(409);

    const a102 = async (examTypeId: string, seq: number, name: string, maxMarks: number) =>
      instA.post(`/assessment-schemes/${ids.s102}/components`, { examTypeId, seq, name, maxMarks });
    await a102(ids.INT, 1, 'Quiz 1', 20);
    await a102(ids.INT, 2, 'Quiz 2', 20);
    const s102 = (await a102(ids.EXT, 3, 'End semester', 60)).body;
    expect((await instA.postIf(`/assessment-schemes/${ids.s102}/approve`, s102.version)).status).toBe(200);
  });

  it('shows schemes only inside the institution', async () => {
    expect((await instB.get('/assessment-schemes')).body.data).toEqual([]);
    expect((await instC.get(`/assessment-schemes/${ids.s101}`)).status).toBe(404);
    expect((await faculty.get(`/assessment-schemes?programmeVersionId=${ids.pv}`)).body.data).toHaveLength(2);
  });
});

type Entry = [string, 'present' | 'absent' | 'exempt', number | null];
const marks = (list: Entry[]) => ({ marks: list.map(([k, attendance, m]) => ({ enrolmentId: ids[k], attendance, marks: m })) });

describe('marks entry and approval', () => {
  it('lists the class components and opens sheets only for teachers of the subject', async () => {
    const cls = await faculty.get(`/mark-sheets?batchId=${ids.batch}&academicYearId=${ids.year}`);
    expect(cls.status).toBe(200);
    expect(cls.body.data.map((c: { subjectCode: string; name: string; canEnter: boolean }) => `${c.subjectCode} ${c.name} ${c.canEnter}`)).toEqual([
      'COM101 Unit test 1 true',
      'COM101 Unit test 2 true',
      'COM101 End semester true',
      'COM102 Quiz 1 false',
      'COM102 Quiz 2 false',
      'COM102 End semester false',
    ]);
    for (const c of cls.body.data) ids[`${c.subjectCode} ${c.name}`] = c.componentId;
    expect((await faculty.post('/mark-sheets', { componentId: ids['COM102 Quiz 1'], batchId: ids.batch })).status).toBe(403);
    for (const name of ['Unit test 1', 'Unit test 2', 'End semester']) {
      const r = await faculty.post('/mark-sheets', { componentId: ids[`COM101 ${name}`], batchId: ids.batch });
      expect(r.status, name).toBe(200);
      expect(r.body.roster).toHaveLength(4);
      sheets[`101 ${name}`] = r.body;
    }
    const again = await faculty.post('/mark-sheets', { componentId: ids['COM101 Unit test 1'], batchId: ids.batch });
    expect(again.body.id).toBe(sheets['101 Unit test 1'].id);
    expect((await instB.get(`/mark-sheets/${sheets['101 Unit test 1'].id}`)).status).toBe(404);
  });

  it('checks marks against the maximum and the roster, and submits only a complete sheet', async () => {
    const ut1 = sheets['101 Unit test 1'].id;
    const over = await faculty.put(`/mark-sheets/${ut1}/marks`, marks([['s1', 'present', 21]]));
    expect(over.status).toBe(409);
    expect(over.body.detail).toMatch(/cannot exceed the maximum of 20/i);
    expect((await faculty.put(`/mark-sheets/${ut1}/marks`, marks([['s1', 'absent', 5]]))).status).toBe(422);
    const partial = await faculty.put(`/mark-sheets/${ut1}/marks`, marks([['s1', 'present', 18], ['s2', 'present', 10], ['s3', 'present', 5]]));
    expect(partial.status).toBe(200);
    const early = await faculty.postIf(`/mark-sheets/${ut1}/status`, partial.body.version, { status: 'submitted' });
    expect(early.status).toBe(409);
    expect(early.body.detail).toMatch(/every student who takes the subject needs marks/i);

    const enter = async (key: string, list: Entry[]) => {
      const r = await faculty.put(`/mark-sheets/${sheets[key].id}/marks`, marks(list));
      expect(r.status, key).toBe(200);
      const sub = await faculty.postIf(`/mark-sheets/${sheets[key].id}/status`, r.body.version, { status: 'submitted' });
      expect(sub.status, key).toBe(200);
      sheets[key] = sub.body;
    };
    await enter('101 Unit test 1', [['s4', 'present', 15]]);
    await enter('101 Unit test 2', [['s1', 'present', 16], ['s2', 'present', 8], ['s3', 'present', 5], ['s4', 'present', 15]]);
    await enter('101 End semester', [['s1', 'present', 80], ['s2', 'present', 35], ['s3', 'present', 20], ['s4', 'absent', null]]);
    expect(sheets['101 Unit test 1']).toMatchObject({ status: 'submitted', submittedBy: w.users.facultyA.id });
    const locked = await faculty.put(`/mark-sheets/${sheets['101 Unit test 1'].id}/marks`, marks([['s1', 'present', 19]]));
    expect(locked.status).toBe(409);
  });

  it('needs a different reviewer and approver (maker-checker)', async () => {
    for (const key of ['101 Unit test 1', '101 Unit test 2', '101 End semester']) {
      const s = sheets[key];
      expect((await faculty.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'reviewed' })).status).toBe(403);
      const early = await instA.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'approved' });
      expect(early.status, key).toBe(409);
      const rev = await hod.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'reviewed' });
      expect(rev.status, key).toBe(200);
      expect((await hod.postIf(`/mark-sheets/${s.id}/status`, rev.body.version, { status: 'approved' })).status).toBe(403);
      const app = await instA.postIf(`/mark-sheets/${s.id}/status`, rev.body.version, { status: 'approved' });
      expect(app.status, key).toBe(200);
      expect(app.body).toMatchObject({ status: 'approved', reviewedBy: w.users.hodA.id, approvedBy: w.users.instAdminA.id });
      sheets[key] = app.body;
    }
  });

  it('stops the person who entered the marks from approving them, and can skip review when the college says so', async () => {
    const open = async (name: string, list: Entry[]) => {
      const s = await instA.post('/mark-sheets', { componentId: ids[`COM102 ${name}`], batchId: ids.batch });
      const r = await instA.put(`/mark-sheets/${s.body.id}/marks`, marks(list));
      const sub = await instA.postIf(`/mark-sheets/${s.body.id}/status`, r.body.version, { status: 'submitted' });
      expect(sub.status, name).toBe(200);
      return sub.body;
    };
    const q1 = await open('Quiz 1', [['s1', 'present', 19], ['s2', 'present', 15], ['s3', 'present', 20], ['s4', 'present', 4]]);
    const rev = await hod.postIf(`/mark-sheets/${q1.id}/status`, q1.version, { status: 'reviewed' });
    const self = await instA.postIf(`/mark-sheets/${q1.id}/status`, rev.body.version, { status: 'approved' });
    expect(self.status).toBe(409);
    expect(self.body.detail).toMatch(/did not submit or review/i);
    expect((await groupAdmin.postIf(`/mark-sheets/${q1.id}/status`, rev.body.version, { status: 'approved' })).status).toBe(200);

    expect((await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: false })).body.reviewRequired).toBe(false);
    const q2 = await open('Quiz 2', [['s1', 'exempt', null], ['s2', 'present', 2], ['s3', 'present', 1], ['s4', 'present', 2]]);
    const end = await open('End semester', [['s1', 'present', 50], ['s2', 'present', 40], ['s3', 'present', 30], ['s4', 'present', 10]]);
    for (const s of [q2, end]) expect((await groupAdmin.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'approved' })).status).toBe(200);
    await instA.put(`/exam-settings/${w.institutions.a}`, { reviewRequired: true });
  });
});

describe('results', () => {
  it('refuses to compute until every component is approved, and only for those allowed', async () => {
    const s = sheets['101 End semester'];
    const back = await instA.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'open' }, 'Recheck the external marks');
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ status: 'open', submittedBy: null, approvedBy: null });
    sheets['101 End semester'] = back.body;

    const body = { batchId: ids.batch, periodSeq: 1, academicYearId: ids.year };
    expect((await hod.post('/result-runs', body)).status).toBe(403);
    const blocked = await instA.post('/result-runs', body);
    expect(blocked.status).toBe(422);
    expect(blocked.body.errors.map((e: { message: string }) => e.message)).toEqual(['COM101 End semester: marks are open, not approved']);

    // Put it back through the chain unchanged.
    const sub = await faculty.postIf(`/mark-sheets/${s.id}/status`, back.body.version, { status: 'submitted' });
    const rev = await hod.postIf(`/mark-sheets/${s.id}/status`, sub.body.version, { status: 'reviewed' });
    sheets['101 End semester'] = (await instA.postIf(`/mark-sheets/${s.id}/status`, rev.body.version, { status: 'approved' })).body;
    expect(sheets['101 End semester'].version).toBeGreaterThan(s.version);
  });

  it('computes heads, grace, grades, SGPA and ATKT from the regulation', async () => {
    const r = await instA.post('/result-runs', { batchId: ids.batch, periodSeq: 1, academicYearId: ids.year });
    expect(r.status).toBe(200);
    ids.run1 = r.body.id;
    const run = await hod.get(`/result-runs/${ids.run1}`);
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: 'draft', revision: 1, batchCode: 'BCOM-26' });
    const by = Object.fromEntries(run.body.results.map((x: { enrolmentId: string }) => [x.enrolmentId, x]));
    const sub = (k: string, code: string) => by[ids[k]].subjects.find((s: { code: string }) => s.code === code);

    // Asha: 34/40 + 48/60 = 82 (A+), 38/40 + 50/60 = 88 (A+).
    expect(by[ids.s1]).toMatchObject({ status: 'pass', sgpa: 9, cgpa: 9, creditsAttempted: 8, creditsEarned: 8, backlogs: 0 });
    expect(sub('s1', 'COM101')).toMatchObject({ total: 82, grade: 'A+', points: 9, grace: 0 });
    expect(sub('s1', 'COM101').heads.external).toMatchObject({ obtained: 48, outOf: 60, minimum: 40, passed: true });
    // Bala: COM101 external 21/60 needs 3 grace marks; COM102 30/40 + 40/60 = 70 (A).
    expect(sub('s2', 'COM101')).toMatchObject({ total: 39, grace: 3, passed: true, grade: 'P', points: 4 });
    expect(sub('s2', 'COM102')).toMatchObject({ total: 70, grade: 'A' });
    expect(by[ids.s2]).toMatchObject({ status: 'pass', sgpa: 6 });
    // Charu: COM101 needs 18 marks, beyond grace: one backlog, which this regulation allows (ATKT).
    expect(sub('s3', 'COM101')).toMatchObject({ total: 22, grace: 0, passed: false, grade: 'F' });
    expect(by[ids.s3]).toMatchObject({ status: 'atkt', sgpa: 8, creditsEarned: 4, backlogs: 1 });
    // Dev: absent for the COM101 external (AB) and failing COM102: two backlogs.
    expect(sub('s4', 'COM101')).toMatchObject({ grade: 'AB', passed: false });
    expect(sub('s4', 'COM101').heads.external.absent).toBe(true);
    expect(by[ids.s4]).toMatchObject({ status: 'fail', sgpa: null, creditsEarned: 0, backlogs: 2 });
  });

  it('publishes with MFA-gated permission, freezes the results and tells the students', async () => {
    expect((await faculty.get(`/result-runs/${ids.run1}`)).status).toBe(403);
    expect((await instB.get(`/result-runs/${ids.run1}`)).status).toBe(404);
    expect((await instC.get(`/result-runs?batchId=${ids.batch}`)).body.data).toEqual([]);
    const run = await instA.get(`/result-runs/${ids.run1}`);
    expect((await hod.postIf(`/result-runs/${ids.run1}/publish`, run.body.version)).status).toBe(403);
    const sent = t.mailer.outbox.length;
    const pub = await instA.postIf(`/result-runs/${ids.run1}/publish`, run.body.version, {}, 'Semester 1 results');
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ status: 'published', publishedBy: w.users.instAdminA.id });
    const mails = t.mailer.outbox.slice(sent);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: `bala.${w.suffix}@example.test`, template: 'result_published', data: { status: 'pass', sgpa: '6', revision: '1' } });
    expect(renderMessage(mails[0], 'http://x').subject).toBe('Your result has been published');

    expect((await instA.post(`/result-runs/${ids.run1}/compute`)).status).toBe(409);
    const again = await instA.post('/result-runs', { batchId: ids.batch, periodSeq: 1, academicYearId: ids.year });
    expect(again.status).toBe(409);
    expect(again.body.detail).toMatch(/use Revise/i);
    await expect(owner((c) => c.query('update exm.results set sgpa = 10 where run_id = $1', [ids.run1]))).rejects.toThrow(/frozen/);

    const mine = await instA.get(`/enrolments/${ids.s3}/results`);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ periodSeq: 1, revision: 1, status: 'atkt' });
  });

  it('corrects published results only through a recorded revision', async () => {
    // Dev's external answer book was found: send the sheet back, correct it with a reason, approve again.
    const s = sheets['101 End semester'];
    const back = await instA.postIf(`/mark-sheets/${s.id}/status`, s.version, { status: 'open' }, 'Missing answer book found');
    const fix = await faculty.put(`/mark-sheets/${s.id}/marks`, marks([['s4', 'present', 50]])).set('X-Reason', 'Answer book found');
    expect(fix.status).toBe(200);
    const sub = await faculty.postIf(`/mark-sheets/${s.id}/status`, fix.body.version, { status: 'submitted' });
    const rev = await hod.postIf(`/mark-sheets/${s.id}/status`, sub.body.version, { status: 'reviewed' });
    expect((await instA.postIf(`/mark-sheets/${s.id}/status`, rev.body.version, { status: 'approved' })).status).toBe(200);
    expect(back.status).toBe(200);

    const history = await hod.get(`/mark-sheets/${s.id}/history`);
    const dev = history.body.data.filter((h: { enrolmentId: string }) => h.enrolmentId === ids.s4);
    expect(dev.map((h: { oldAttendance: string | null; newAttendance: string; newMarks: number | null; reason: string | null }) => [h.oldAttendance, h.newAttendance, h.newMarks, h.reason])).toEqual([
      [null, 'absent', null, null],
      ['absent', 'present', 50, 'Answer book found'],
    ]);

    expect((await instA.post(`/result-runs/${ids.run1}/revise`, { note: 'no' })).status).toBe(422);
    const r2 = await instA.post(`/result-runs/${ids.run1}/revise`, { note: 'Dev external marks corrected' });
    expect(r2.status).toBe(200);
    expect((await instA.post(`/result-runs/${ids.run1}/revise`, { note: 'Dev external marks corrected' })).status).toBe(409);
    const draft = await instA.get(`/result-runs/${r2.body.id}`);
    expect(draft.body).toMatchObject({ revision: 2, status: 'draft', note: 'Dev external marks corrected' });
    const dev2 = draft.body.results.find((x: { enrolmentId: string }) => x.enrolmentId === ids.s4);
    expect(dev2).toMatchObject({ status: 'atkt', backlogs: 1 });
    expect(dev2.subjects.find((x: { code: string }) => x.code === 'COM101')).toMatchObject({ total: 60, grade: 'B+' });

    const sent = t.mailer.outbox.length;
    expect((await instA.postIf(`/result-runs/${r2.body.id}/publish`, draft.body.version)).status).toBe(200);
    expect(t.mailer.outbox.slice(sent).map((m) => renderMessage(m, 'http://x').subject)).toEqual(['Your result has been revised']);
    expect((await instA.get(`/result-runs/${ids.run1}`)).body.status).toBe('superseded');
    const latest = await instA.get(`/enrolments/${ids.s4}/results`);
    expect(latest.body.data.map((x: { revision: number; status: string }) => [x.revision, x.status])).toEqual([[2, 'atkt']]);
  });

  it('keeps an audit trail with the reasons given', async () => {
    const rows = await owner(
      async (c) =>
        (
          await c.query(
            `select entity_type, action, reason from ops.audit_logs
              where institution_id = $1 and entity_type in ('exm.mark_sheets', 'exm.result_runs') and reason is not null order by at`,
            [w.institutions.a],
          )
        ).rows,
    );
    const reasons = rows.map((r) => `${r.entity_type} ${r.reason}`);
    expect(reasons).toEqual(
      expect.arrayContaining([
        'exm.mark_sheets Recheck the external marks',
        'exm.mark_sheets Missing answer book found',
        'exm.result_runs Semester 1 results',
        'exm.result_runs Dev external marks corrected',
      ]),
    );
  });
});
