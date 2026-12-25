import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, percent, standing } from '../src/att/calc';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};
const lectures: Record<string, { id: string; version: number; [k: string]: unknown }> = {};

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const isoWeekday = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };

/**
 * College A: published BCOM (semester 1 has COM101 and COM102), batch with divisions A and B,
 * an academic year and term around today, rooms R1 and R2, four students (three in A, one in B).
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University T') returning id`, [`UT${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'R1', name: 'Regulation one' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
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
  ids.divA = (await instA.post(`/batches/${ids.batch}/divisions`, { code: 'A' })).body.id;
  ids.divB = (await instA.post(`/batches/${ids.batch}/divisions`, { code: 'B' })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-T', startDate: day(-200), endDate: day(150) })).body.id;
  ids.term = (
    await instA.post('/academic-terms', {
      academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: day(-100), endDate: day(100),
    })
  ).body.id;

  const people: [string, string, string, string | null][] = [
    ['s1', 'Asha', 'divA', null],
    ['s2', 'Bala', 'divA', `bala.${w.suffix}@example.test`],
    ['s3', 'Charu', 'divA', null],
    ['s4', 'Dev', 'divB', null],
  ];
  for (const [k, name, div, email] of people) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, gender: 'female', dateOfBirth: '2005-03-14', email, consent,
    });
    ids[`${k}Student`] = s.body.id;
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, divisionId: ids[div], admittedOn: day(-90) });
    expect(e.status, k).toBe(201);
    ids[k] = e.body.id;
  }
  await instA.post(`/students/${ids.s3Student}/guardians`, { relation: 'Mother', name: 'Charu Mother', email: `charu.mother.${w.suffix}@example.test`, isPrimary: true });
});
afterAll(() => t.close());

describe('attendance rules (pure)', () => {
  const rules = { minimumPercent: 75, condonationPercent: 10, basis: 'per_subject' as const, excusedCountsAsPresent: true };
  it('counts excused marks as present only when the regulation says so', () => {
    expect(percent({ conducted: 4, present: 2, excused: 1 }, rules)).toBe(75);
    expect(percent({ conducted: 4, present: 2, excused: 1 }, { ...rules, excusedCountsAsPresent: false })).toBe(50);
    expect(percent({ conducted: 0, present: 0, excused: 0 }, rules)).toBeNull();
  });
  it('classifies against the minimum and the condonation band, on the regulation basis', () => {
    expect(classify(75, rules)).toBe('eligible');
    expect(classify(65, rules)).toBe('needs_condonation');
    expect(classify(64.99, rules)).toBe('not_eligible');
    expect(standing(rules, [90, 70, null], 80, 80)).toEqual({ status: 'needs_condonation', basisPercent: 70 });
    expect(standing({ ...rules, basis: 'per_period' }, [90, 50], 70, 95)).toEqual({ status: 'needs_condonation', basisPercent: 70 });
    expect(standing({ ...rules, basis: 'aggregate' }, [90, 50], 70, 95)).toEqual({ status: 'eligible', basisPercent: 95 });
  });
});

describe('rooms and teaching assignments', () => {
  it('assigns teachers to subjects in the class curriculum only', async () => {
    ids.r1 = (await instA.post('/rooms', { institutionId: w.institutions.a, code: 'R1', name: 'Room 1', capacity: 60 })).body.id;
    ids.r2 = (await instA.post('/rooms', { institutionId: w.institutions.a, code: 'R2', name: 'Room 2' })).body.id;
    expect((await faculty.post('/rooms', { institutionId: w.institutions.a, code: 'R3', name: 'Room 3' })).status).toBe(403);

    const staff = (await instA.get(`/teaching-staff?institutionId=${w.institutions.a}`)).body.data.map((s: { id: string }) => s.id);
    expect(staff).toEqual(expect.arrayContaining([w.users.facultyA.id, w.users.hodA.id]));
    expect(staff).not.toContain(w.users.noRoles.id);

    const base = { termId: ids.term, batchId: ids.batch };
    const a1 = await instA.post('/teaching-assignments', { ...base, divisionId: ids.divA, subjectId: ids.COM101, facultyUserId: w.users.facultyA.id });
    expect(a1.status).toBe(201);
    expect(a1.body).toMatchObject({ subjectCode: 'COM101', divisionCode: 'A', facultyName: 'faculty-a', kind: 'lecture' });
    ids.a101 = a1.body.id;
    ids.a102 = (await instA.post('/teaching-assignments', { ...base, subjectId: ids.COM102, facultyUserId: w.users.hodA.id })).body.id;
    ids.tutB = (
      await instA.post('/teaching-assignments', { ...base, divisionId: ids.divB, subjectId: ids.COM102, kind: 'tutorial', facultyUserId: w.users.hodA.id })
    ).body.id;

    const notInCurriculum = await instA.post('/teaching-assignments', { ...base, subjectId: ids.COM999, facultyUserId: w.users.facultyA.id });
    expect(notInCurriculum.status).toBe(409);
    expect(notInCurriculum.body.detail).toMatch(/not in this batch's curriculum/i);
    const notATeacher = await instA.post('/teaching-assignments', { ...base, subjectId: ids.COM101, facultyUserId: w.users.noRoles.id });
    expect(notATeacher.status).toBe(422);
    expect((await instA.post('/teaching-assignments', { ...base, divisionId: ids.divA, subjectId: ids.COM101, facultyUserId: w.users.hodA.id })).status).toBe(409);
    expect((await faculty.post('/teaching-assignments', { ...base, subjectId: ids.COM102, facultyUserId: w.users.facultyA.id })).status).toBe(403);

    const mine = await faculty.get('/teaching-assignments?mine=true');
    expect(mine.body.data.map((a: { id: string }) => a.id)).toEqual([ids.a101]);
  });

  it('refuses timetable slots that clash for the class, the teacher or the room', async () => {
    const slot = (a: string, weekday: number, startTime: string, endTime: string, roomId?: string) =>
      instA.post(`/teaching-assignments/${a}/slots`, { weekday, startTime, endTime, roomId });
    expect((await slot(ids.a101, 1, '09:00', '10:00', ids.r1)).status).toBe(201);
    expect((await slot(ids.a101, 2, '11:00', '12:00', ids.r1)).status).toBe(201);

    const cls = await slot(ids.a102, 1, '09:30', '10:30');
    expect(cls.status).toBe(409);
    expect(cls.body.detail).toMatch(/clash with the COM101 slot.*class already has a session/i);
    expect((await slot(ids.a102, 1, '10:00', '11:00', ids.r1)).status).toBe(201); // back to back is fine

    const teacher = await slot(ids.tutB, 1, '10:30', '11:30', ids.r2);
    expect(teacher.body.detail).toMatch(/faculty member is already teaching/i);
    const room = await slot(ids.tutB, 2, '11:00', '12:00', ids.r1);
    expect(room.body.detail).toMatch(/room is already booked/i);
    expect((await slot(ids.tutB, 1, '09:00', '10:00', ids.r2)).status).toBe(201); // division B is free while A has COM101
    expect((await slot(ids.a101, 3, '10:00', '09:00')).status).toBe(422);

    const grid = await faculty.get(`/timetable?termId=${ids.term}&batchId=${ids.batch}&divisionId=${ids.divA}`);
    expect(grid.body.data.map((s: { weekday: number; startTime: string; subjectCode: string }) => `${s.weekday} ${s.startTime} ${s.subjectCode}`)).toEqual([
      '1 09:00 COM101',
      '1 10:00 COM102',
      '2 11:00 COM101',
    ]);
  });
});

describe('lectures', () => {
  it('generates dated lectures from the timetable, skipping holidays, and only once', async () => {
    const from = day(-13);
    const to = day(0);
    const monday = Array.from({ length: 14 }, (_, i) => day(-13 + i)).find((d) => isoWeekday(d) === 1)!;
    await instA.post('/calendar-events', { academicYearId: ids.year, eventType: 'holiday', title: 'Test holiday', startDate: monday, endDate: monday });
    const perWeekday: Record<number, number> = { 1: 3, 2: 1 }; // Monday: COM101, COM102, tutorial B; Tuesday: COM101
    let expected = 0;
    let skipped = 0;
    for (let i = -13; i <= 0; i++) {
      const n = perWeekday[isoWeekday(day(i))] ?? 0;
      if (day(i) === monday) skipped += n;
      else expected += n;
    }
    const g = await instA.post(`/academic-terms/${ids.term}/generate-lectures`, { from, to });
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ created: expected, skippedHolidays: skipped, alreadyThere: 0 });
    const again = await instA.post(`/academic-terms/${ids.term}/generate-lectures`, { from, to });
    expect(again.body).toMatchObject({ created: 0, alreadyThere: expected });
    expect((await faculty.post(`/academic-terms/${ids.term}/generate-lectures`, {})).status).toBe(403);

    const list = await instA.get(`/lectures?termId=${ids.term}&limit=200`);
    expect(list.body.data).toHaveLength(expected);
    expect(list.body.data.every((l: { lectureNo: string }) => /-LEC-\d+$/.test(l.lectureNo))).toBe(true);
    expect(new Set(list.body.data.map((l: { lectureNo: string }) => l.lectureNo)).size).toBe(expected);
    expect(list.body.data.some((l: { lectureDate: string }) => l.lectureDate === monday)).toBe(false);
    const mine = await faculty.get(`/lectures?mine=true&limit=200`);
    expect(mine.body.data.every((l: { subjectCode: string }) => l.subjectCode === 'COM101')).toBe(true);
  });

  it('adds extra lectures, reschedules, substitutes and cancels while scheduled', async () => {
    const extra = (date: string, startTime: string, endTime: string, a = ids.a101) =>
      instA.post('/lectures', { assignmentId: a, lectureDate: date, startTime, endTime, roomId: ids.r1 });
    for (const [k, d] of [['L0', day(-5)], ['L1', day(-1)], ['L2', day(-2)], ['future', day(2)]] as const) {
      const r = await extra(d, '20:00', '21:00');
      expect(r.status, k).toBe(201);
      lectures[k] = r.body;
    }
    const clash = await extra(day(-1), '20:30', '21:30', ids.a102);
    expect(clash.status).toBe(409);
    expect(clash.body.detail).toMatch(/clash with lecture .*-LEC-/i);
    expect((await extra(day(200), '20:00', '21:00')).body.detail).toMatch(/within the term/);

    const later = await instA.post('/lectures', { assignmentId: ids.a102, lectureDate: day(3), startTime: '20:00', endTime: '21:00' });
    const moved = await instA.patch(`/lectures/${later.body.id}`, { lectureDate: day(2) }, later.body.version);
    expect(moved.status).toBe(409); // the class has the future COM101 lecture then
    const sub = await instA.patch(`/lectures/${later.body.id}`, { facultyUserId: w.users.facultyA.id }, later.body.version);
    expect(sub.status).toBe(200);
    expect(sub.body).toMatchObject({ facultyUserId: w.users.facultyA.id, scheduledFacultyUserId: w.users.hodA.id });
    expect((await faculty.patch(`/lectures/${later.body.id}`, { lectureDate: day(4) }, sub.body.version)).status).toBe(403);
    expect((await instA.postIf(`/lectures/${later.body.id}/cancel`, sub.body.version, {})).status).toBe(422);
    const cancelled = await instA.postIf(`/lectures/${later.body.id}/cancel`, sub.body.version, { reason: 'Teacher on exam duty' });
    expect(cancelled.body.status).toBe('cancelled');
    expect((await instA.patch(`/lectures/${later.body.id}`, { lectureDate: day(5) }, cancelled.body.version)).body.detail).toMatch(/cancelled lecture/);
  });
});

describe('marking attendance', () => {
  const mark = (c: Client, k: string, marks: [string, string][], topic: string | null = 'Introduction') =>
    c.put(`/lectures/${lectures[k].id}/attendance`, { topicCovered: topic ?? undefined, marks: marks.map(([e, s]) => ({ enrolmentId: ids[e], statusCodeId: ids[s] })) });

  it('needs status codes and a marking window first', async () => {
    expect((await instA.post('/attendance-status-codes', { groupId: w.groups.g1, code: 'P', label: 'Present', kind: 'present' })).status).toBe(403);
    for (const [code, label, kind, order] of [['P', 'Present', 'present', 1], ['A', 'Absent', 'absent', 2], ['ML', 'Medical leave', 'excused', 3]] as const) {
      const r = await groupAdmin.post('/attendance-status-codes', { groupId: w.groups.g1, code, label, kind, sortOrder: order });
      expect(r.status).toBe(201);
      ids[code] = r.body.id;
    }
    const noWindow = await mark(faculty, 'L1', [['s1', 'P'], ['s2', 'A'], ['s3', 'ML']]);
    expect(noWindow.status).toBe(409);
    expect(noWindow.body.detail).toMatch(/marking window/i);
    expect((await faculty.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 48, warningMarginPercent: 5 })).status).toBe(403);
    // A wide window for now, so last week's lecture can be marked; it narrows below.
    expect((await instA.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 240, warningMarginPercent: 5 })).status).toBe(200);
  });

  it('the teacher marks the whole class and completes the lecture with the topic', async () => {
    const noTopic = await mark(faculty, 'L1', [['s1', 'P'], ['s2', 'A'], ['s3', 'ML']], null);
    expect(noTopic.body, JSON.stringify(noTopic.body)).toHaveProperty('errors');
    expect(noTopic.body.errors[0].path).toBe('topicCovered');
    const missing = await mark(faculty, 'L1', [['s1', 'P'], ['s2', 'A']]);
    expect(missing.status).toBe(422);
    expect(missing.body.errors[0].message).toMatch(/1 student/);
    const outsider = await mark(faculty, 'L1', [['s1', 'P'], ['s2', 'A'], ['s3', 'ML'], ['s4', 'P']]);
    expect(outsider.status).toBe(409);
    expect(outsider.body.detail).toMatch(/not in this lecture's class/i);
    expect((await mark(hod, 'L1', [['s1', 'P'], ['s2', 'A'], ['s3', 'ML']])).status).toBe(403); // not their lecture

    const ok = await mark(faculty, 'L1', [['s1', 'P'], ['s2', 'A'], ['s3', 'ML']]);
    expect(ok.status).toBe(200);
    expect(ok.body.lecture).toMatchObject({ status: 'completed', topicCovered: 'Introduction' });
    expect(ok.body.roster.map((r: { name: string }) => r.name)).toEqual(['Asha', 'Bala', 'Charu']);
    expect(ok.body.window.open).toBe(true);
    // Within the window the teacher may change a mark.
    expect((await mark(faculty, 'L1', [['s2', 'A']], null)).status).toBe(200);

    expect((await mark(faculty, 'L0', [['s1', 'P'], ['s2', 'A'], ['s3', 'A']])).status).toBe(200);
    expect((await mark(instA, 'L2', [['s1', 'P'], ['s2', 'P'], ['s3', 'A']])).status).toBe(200); // att.mark.any
    const early = await mark(faculty, 'future', [['s1', 'P'], ['s2', 'P'], ['s3', 'P']]);
    expect(early.status).toBe(409);
    expect(early.body.detail).toMatch(/before the lecture starts/);

    const cancel = await instA.postIf(`/lectures/${lectures.L1.id}/cancel`, (await instA.get(`/lectures/${lectures.L1.id}`)).body.version, { reason: 'x'.repeat(5) });
    expect(cancel.status).toBe(409);
  });

  it('after the window, changes go through a correction someone else approves', async () => {
    await instA.put(`/attendance-settings/${w.institutions.a}`, { markingWindowHours: 48, warningMarginPercent: 5 });
    const late = await mark(faculty, 'L0', [['s2', 'ML']], null);
    expect(late.status).toBe(409);
    expect(late.body.detail).toMatch(/marking window \(48 hours/);

    const tooSoon = await faculty.post('/attendance-corrections', { lectureId: lectures.L1.id, enrolmentId: ids.s2, toStatusCodeId: ids.ML, reason: 'Medical certificate' });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.detail).toMatch(/still open/);
    expect((await hod.post('/attendance-corrections', { lectureId: lectures.L0.id, enrolmentId: ids.s2, toStatusCodeId: ids.ML, reason: 'Not my lecture' })).status).toBe(403);

    const req = await faculty.post('/attendance-corrections', { lectureId: lectures.L0.id, enrolmentId: ids.s2, toStatusCodeId: ids.ML, reason: 'Medical certificate submitted' });
    expect(req.status).toBe(201);
    expect(req.body).toMatchObject({ status: 'pending', fromStatusCodeId: ids.A });
    expect((await faculty.post('/attendance-corrections', { lectureId: lectures.L0.id, enrolmentId: ids.s2, toStatusCodeId: ids.P, reason: 'Second try' })).status).toBe(409);
    expect((await faculty.postIf(`/attendance-corrections/${req.body.id}/decision`, req.body.version, { decision: 'approve' })).status).toBe(403);

    // Maker-checker: someone allowed to approve still cannot approve their own request.
    const own = await instA.post('/attendance-corrections', { lectureId: lectures.L0.id, enrolmentId: ids.s3, toStatusCodeId: ids.P, reason: 'Was present, marked wrongly' });
    expect(own.status).toBe(201);
    const self = await instA.postIf(`/attendance-corrections/${own.body.id}/decision`, own.body.version, { decision: 'approve' });
    expect(self.status).toBe(403);
    const rejected = await hod.postIf(`/attendance-corrections/${own.body.id}/decision`, own.body.version, { decision: 'reject', note: 'No evidence' });
    expect(rejected.body.status).toBe('rejected');

    const queue = await hod.get('/attendance-corrections?status=pending');
    expect(queue.body.data.map((c: { id: string; canDecide: boolean }) => [c.id, c.canDecide])).toEqual([[req.body.id, true]]);
    const approved = await hod.postIf(`/attendance-corrections/${req.body.id}/decision`, req.body.version, { decision: 'approve', note: 'Certificate seen' });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'approved', decidedBy: w.users.hodA.id });
    const reg = await faculty.get(`/lectures/${lectures.L0.id}/attendance`);
    expect(reg.body.roster.find((r: { enrolmentId: string }) => r.enrolmentId === ids.s2).statusCodeId).toBe(ids.ML);
    expect(reg.body.window.open).toBe(false);
    expect((await hod.postIf(`/attendance-corrections/${req.body.id}/decision`, approved.body.version, { decision: 'reject' })).status).toBe(409);
  });
});

describe('percentages, defaulters and alerts', () => {
  it('works out subject, period and cumulative percentages by the regulation', async () => {
    // COM101 for division A: L0 (P, ML after correction, A), L1 (P, A, ML), L2 (P, P, A). Excused counts as present.
    const s = await instA.get(`/attendance/summary?termId=${ids.term}&batchId=${ids.batch}`);
    expect(s.status).toBe(200);
    expect(s.body.subjects.map((x: { code: string }) => x.code)).toEqual(['COM101', 'COM102']);
    const by = Object.fromEntries(s.body.students.map((x: { enrolmentId: string }) => [x.enrolmentId, x]));
    expect(by[ids.s1].subjects[ids.COM101]).toMatchObject({ conducted: 3, present: 3, percent: 100, status: 'eligible' });
    expect(by[ids.s2].subjects[ids.COM101]).toMatchObject({ conducted: 3, present: 1, excused: 1, percent: 66.67, status: 'needs_condonation' });
    expect(by[ids.s3].subjects[ids.COM101]).toMatchObject({ percent: 33.33, status: 'not_eligible' });
    expect(by[ids.s3]).toMatchObject({ standing: 'not_eligible', basis: 'per_subject', minimumPercent: 75, cumulativePercent: 33.33 });
    expect(by[ids.s4]).toMatchObject({ standing: null, basisPercent: null });

    const def = await instA.get(`/attendance/defaulters?termId=${ids.term}&batchId=${ids.batch}`);
    expect(def.body.students.map((x: { name: string }) => x.name)).toEqual(['Bala', 'Charu']);
    const warn = await instA.get(`/attendance/defaulters?termId=${ids.term}&batchId=${ids.batch}&threshold=50`);
    expect(warn.body.students.map((x: { name: string }) => x.name)).toEqual(['Charu']);

    // A teacher sees their own class and subject, nothing wider.
    const own = await faculty.get(`/attendance/summary?assignmentId=${ids.a101}`);
    expect(own.status).toBe(200);
    expect(own.body.subjects.map((x: { code: string }) => x.code)).toEqual(['COM101']);
    expect(own.body.students).toHaveLength(3);
    expect((await faculty.get(`/attendance/summary?termId=${ids.term}&batchId=${ids.batch}`)).status).toBe(403);
    expect((await faculty.get(`/attendance/summary?assignmentId=${ids.a102}`)).status).toBe(403);

    const e = await instA.get(`/enrolments/${ids.s2}/attendance`);
    expect(e.body.terms[0]).toMatchObject({ termLabel: 'Semester 1', percent: 66.67, status: 'needs_condonation' });
    expect(e.body.cumulative.percent).toBe(66.67);
  });

  it('sends shortage alerts below the minimum plus the margin to the student and primary guardian', async () => {
    const before = t.mailer.outbox.length;
    expect((await faculty.post('/attendance/alerts', { termId: ids.term, batchId: ids.batch })).status).toBe(403);
    const r = await instA.post('/attendance/alerts', { termId: ids.term, batchId: ids.batch });
    expect(r.body).toEqual({ alerted: 2, messages: 2 });
    const sent = t.mailer.outbox.slice(before).filter((m) => m.template === 'attendance_shortage');
    expect(sent.map((m) => m.to).sort()).toEqual([`bala.${w.suffix}@example.test`, `charu.mother.${w.suffix}@example.test`]);
    expect(sent.find((m) => m.to.startsWith('bala'))!.data).toMatchObject({ percent: '66.67', minimum: '75', term: 'Semester 1' });
  });
});

describe('isolation and audit', () => {
  it('another college sees none of it', async () => {
    expect((await instB.get(`/lectures/${lectures.L1.id}`)).status).toBe(404);
    expect((await instB.get(`/lectures/${lectures.L1.id}/attendance`)).status).toBe(404);
    expect((await instB.get(`/lectures?termId=${ids.term}`)).body.data).toEqual([]);
    expect((await instB.get(`/attendance/summary?termId=${ids.term}&batchId=${ids.batch}`)).status).toBe(404);
    expect((await instB.post('/attendance-corrections', { lectureId: lectures.L1.id, enrolmentId: ids.s1, toStatusCodeId: ids.A, reason: 'Cross college' })).status).toBe(404);
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get('/attendance-status-codes')).body.data).toEqual([]);
  });

  it('every mark and correction decision is in the audit log', async () => {
    const rows = await owner(async (c) =>
      (
        await c.query(
          `select entity_type, action, reason from ops.audit_logs where institution_id = $1 and entity_type in ('att.marks', 'att.corrections') order by at`,
          [w.institutions.a],
        )
      ).rows,
    );
    expect(rows.filter((r) => r.entity_type === 'att.marks' && r.action === 'insert')).toHaveLength(9);
    expect(rows.some((r) => r.entity_type === 'att.marks' && r.action === 'update' && r.reason === 'Certificate seen')).toBe(true);
  });
});
