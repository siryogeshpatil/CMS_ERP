import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
const ids: Record<string, string> = {};

/** A published regulation, a draft BCOM version with two semesters, and two subjects in semester 1. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University C') returning id`, [`U${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'R1', name: 'Regulation one' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-06-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  for (const code of ['COM101', 'COM102', 'COM999']) {
    const s = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code, name: `Subject ${code}`, subjectType: 'theory', credits: 4 });
    ids[code] = s.body.id;
  }
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  ids.programme = p.body.id;
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  ids.sem1 = st.periods[0].id;
  for (const code of ['COM101', 'COM102']) await instA.post(`/programme-periods/${ids.sem1}/subjects`, { subjectId: ids[code] });
});
afterAll(() => t.close());

describe('syllabus', () => {
  it('a head of department writes units and topics for their subject', async () => {
    const hod = await Client.signIn(t, w.users.hodA);
    const u1 = await hod.post(`/subjects/${ids.COM101}/units`, { seqNo: 1, title: 'Introduction to accounting', plannedHours: 12 });
    expect(u1.status).toBe(201);
    expect(u1.body.plannedHours).toBe(12);
    const u2 = await hod.post(`/subjects/${ids.COM101}/units`, { seqNo: 2, title: 'Final accounts', plannedHours: 15 });
    expect((await hod.post(`/subjects/${ids.COM101}/units`, { seqNo: 2, title: 'Duplicate number' })).status).toBe(409);
    for (const [n, title] of [[1, 'Meaning and scope'], [2, 'Accounting concepts']] as const) {
      expect((await hod.post(`/syllabus-units/${u1.body.id}/topics`, { seqNo: n, title, plannedHours: 2 })).status).toBe(201);
    }
    const s = (await hod.get(`/subjects/${ids.COM101}/syllabus`)).body;
    expect(s.units.map((u: { title: string }) => u.title)).toEqual(['Introduction to accounting', 'Final accounts']);
    expect(s.units[0].topics).toHaveLength(2);

    // Deleting a unit takes its topics with it, and both are audited.
    expect((await hod.del(`/syllabus-units/${u1.body.id}`, 1)).status).toBe(204);
    expect((await hod.get(`/subjects/${ids.COM101}/syllabus`)).body.units).toHaveLength(1);
    const audit = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'acad.topics' and action = 'delete'
         and institution_id = $1`, [w.institutions.a])).rows[0].n,
    );
    expect(audit).toBe(2);
    ids.unit2 = u2.body.id;
  });

  it('faculty read the syllabus but cannot change it', async () => {
    const f = await Client.signIn(t, w.users.facultyA);
    expect((await f.get(`/subjects/${ids.COM101}/syllabus`)).status).toBe(200);
    expect((await f.post(`/syllabus-units/${ids.unit2}/topics`, { seqNo: 1, title: 'Nope' })).status).toBe(403);
  });

  it('another institution cannot see the syllabus', async () => {
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get(`/subjects/${ids.COM101}/syllabus`)).status).toBe(404);
  });
});

describe('outcomes', () => {
  it('programme outcomes, course outcomes and their mapping are recorded per version', async () => {
    const hod = await Client.signIn(t, w.users.hodA);
    const po1 = await hod.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind: 'PO', code: 'PO1', statement: 'Apply accounting principles to business problems' });
    const po2 = await hod.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind: 'PO', code: 'PO2', statement: 'Communicate financial information clearly' });
    const pso1 = await hod.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind: 'PSO', code: 'PSO1', statement: 'Prepare statutory financial statements' });
    expect([po1.status, po2.status, pso1.status]).toEqual([201, 201, 201]);
    ids.po1 = po1.body.id;
    ids.po2 = po2.body.id;
    ids.pso1 = pso1.body.id;

    const co1 = await hod.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.COM101, code: 'CO1', statement: 'Record business transactions in journals', bloomLevel: 'apply' });
    expect(co1.status).toBe(201);
    ids.co1 = co1.body.id;

    const map = await hod.put(`/course-outcomes/${ids.co1}/mappings`, { mappings: [{ poId: ids.po1, strength: 3 }, { poId: ids.pso1, strength: 2 }, { poId: ids.po2, strength: 0 }] });
    expect(map.status).toBe(200);
    expect(map.body.mappings).toHaveLength(2);
    const again = await hod.put(`/course-outcomes/${ids.co1}/mappings`, { mappings: [{ poId: ids.po1, strength: 1 }] });
    expect(again.body.mappings).toEqual([{ poId: ids.po1, strength: 1 }]);

    const all = (await hod.get(`/programme-versions/${ids.pv}/outcomes`)).body;
    expect(all.programmeOutcomes).toHaveLength(3);
    expect(all.courseOutcomes[0]).toMatchObject({ code: 'CO1', subjectCode: 'COM101', bloomLevel: 'apply' });
    expect(all.mappings).toEqual([{ coId: ids.co1, poId: ids.po1, strength: 1 }]);
  });

  it('a course outcome needs a subject from this version\'s curriculum', async () => {
    const res = await instA.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.COM999, code: 'CO1', statement: 'Not in the curriculum' });
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/not in this programme version/);
  });

  it('mapping strength is 0 to 3, and only to outcomes of the same version', async () => {
    expect((await instA.put(`/course-outcomes/${ids.co1}/mappings`, { mappings: [{ poId: ids.po1, strength: 4 }] })).status).toBe(422);
    const otherPv = await instA.post('/programme-versions', {
      programmeId: ids.programme, versionLabel: 'other', regulationVersionId: (await instA.get(`/programme-versions/${ids.pv}`)).body.regulationVersionId,
      structureType: 'semester', periodCount: 1, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2027,
    });
    const foreignPo = await instA.post(`/programme-versions/${otherPv.body.id}/programme-outcomes`, { kind: 'PO', code: 'PO1', statement: 'Belongs to another version' });
    const res = await instA.put(`/course-outcomes/${ids.co1}/mappings`, { mappings: [{ poId: foreignPo.body.id, strength: 2 }] });
    expect(res.status).toBe(422);
  });

  it('a subject with course outcomes cannot leave the curriculum', async () => {
    const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
    const entry = st.periods[0].subjects.find((s: { subjectId: string }) => s.subjectId === ids.COM101);
    const res = await instA.del(`/curriculum-subjects/${entry.id}`, entry.version);
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/course outcomes/);
  });

  it('publishing the programme version freezes its outcomes', async () => {
    const pv = (await instA.get(`/programme-versions/${ids.pv}`)).body;
    expect((await instA.postIf(`/programme-versions/${ids.pv}/publish`, pv.version)).status).toBe(200);
    expect((await instA.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind: 'PO', code: 'PO9', statement: 'Too late to add this' })).status).toBe(409);
    expect((await instA.put(`/course-outcomes/${ids.co1}/mappings`, { mappings: [{ poId: ids.po2, strength: 3 }] })).status).toBe(409);
    expect((await instA.patch(`/course-outcomes/${ids.co1}`, { statement: 'Changed after publishing' }, 1)).status).toBe(409);
  });

  it('faculty cannot edit outcomes', async () => {
    const f = await Client.signIn(t, w.users.facultyA);
    expect((await f.get(`/programme-versions/${ids.pv}/outcomes`)).status).toBe(200);
    expect((await f.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind: 'PO', code: 'PO7', statement: 'Faculty may not add' })).status).toBe(403);
  });
});

describe('calendar', () => {
  it('an institution admin sets up an academic year, its terms and events', async () => {
    const y = await instA.post('/academic-years', { institutionId: w.institutions.a, label: '2026-27', startDate: '2026-06-01', endDate: '2027-05-31' });
    expect(y.status).toBe(201);
    ids.year = y.body.id;
    const term = await instA.post('/academic-terms', {
      academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1', startDate: '2026-06-15', endDate: '2026-11-15',
    });
    expect(term.status).toBe(201);
    const holiday = await instA.post('/calendar-events', {
      academicYearId: ids.year, eventType: 'holiday', title: 'Independence Day', startDate: '2026-08-15', endDate: '2026-08-15',
    });
    expect(holiday.status).toBe(201);
    const exams = await instA.post('/calendar-events', {
      academicYearId: ids.year, programmeVersionId: ids.pv, eventType: 'exam_window', title: 'Semester 1 exams', startDate: '2026-11-01', endDate: '2026-11-14',
    });
    expect(exams.status).toBe(201);
    const nov = await instA.get(`/calendar-events?academicYearId=${ids.year}&from=2026-11-01&to=2026-11-30`);
    expect(nov.body.data.map((e: { title: string }) => e.title)).toEqual(['Semester 1 exams']);
  });

  it('dates must make sense', async () => {
    // overlapping academic year for the same institution
    const overlap = await instA.post('/academic-years', { institutionId: w.institutions.a, label: '2027-28', startDate: '2027-05-01', endDate: '2028-04-30' });
    expect(overlap.status).toBe(409);
    // event outside the year
    const outside = await instA.post('/calendar-events', { academicYearId: ids.year, eventType: 'holiday', title: 'Next year', startDate: '2027-08-15', endDate: '2027-08-15' });
    expect(outside.status).toBe(409);
    expect(outside.body.detail).toMatch(/within the academic year/);
    // a period the programme version does not have
    const noPeriod = await instA.post('/academic-terms', {
      academicYearId: ids.year, programmeVersionId: ids.pv, periodSeq: 5, label: 'Semester 5', startDate: '2026-06-15', endDate: '2026-11-15',
    });
    expect(noPeriod.status).toBe(409);
    // end before start
    expect((await instA.post('/calendar-events', { academicYearId: ids.year, eventType: 'other', title: 'Backwards', startDate: '2026-09-02', endDate: '2026-09-01' })).status).toBe(422);
    // shrinking the year past its events
    const shrink = await instA.patch(`/academic-years/${ids.year}`, { endDate: '2026-10-31' }, 1);
    expect(shrink.status).toBe(409);
  });

  it('faculty see the calendar but cannot change it, and other institutions see nothing', async () => {
    const f = await Client.signIn(t, w.users.facultyA);
    expect((await f.get(`/calendar-events?academicYearId=${ids.year}`)).body.data).toHaveLength(2);
    expect((await f.post('/calendar-events', { academicYearId: ids.year, eventType: 'holiday', title: 'Faculty day', startDate: '2026-09-05', endDate: '2026-09-05' })).status).toBe(403);
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get(`/academic-years/${ids.year}`)).status).toBe(404);
    expect((await c.get(`/calendar-events?academicYearId=${ids.year}`)).body.data).toEqual([]);
    const cross = await c.post('/calendar-events', { academicYearId: ids.year, eventType: 'holiday', title: 'Cross', startDate: '2026-09-05', endDate: '2026-09-05' });
    expect(cross.status).toBe(422);
  });
});
