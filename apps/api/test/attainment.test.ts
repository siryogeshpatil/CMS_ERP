import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let hod: Client;
let faculty: Client;
const ids: Record<string, string> = {};
const rules = { targetPercent: 60, levels: [{ level: 1, minPercent: 40 }, { level: 2, minPercent: 60 }, { level: 3, minPercent: 80 }], targetLevel: 2, poDirectWeight: 80 };

type Co = { code: string; components: number; students: number; attained: number; percent: number | null; level: number | null; met: boolean | null };
const cos = async (c: Client) => {
  const r = await c.get(`/attainment/schemes/${ids.scheme}`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return Object.fromEntries((r.body.outcomes as Co[]).map((o) => [o.code, o]));
};

/** Approves a mark sheet the way the marks workflow does: submitted, reviewed, approved. */
const approve = (sheet: string) =>
  owner(async (c) => {
    for (const s of ['submitted', 'reviewed', 'approved']) await c.query(`update exm.mark_sheets set status = $2 where id = $1`, [sheet, s]);
  });

/**
 * BSc Maths, semester 1, subject MTH101 with three course outcomes mapped to PO1, PO2 and PSO1.
 * The subject's scheme has a unit test (CO1, CO2), an assignment (CO2) and an end-semester exam
 * (CO1, CO3) for five students. The end-semester marks are not approved at first.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University O') returning id`, [`UO${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RO', name: 'Regulation O' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2025-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  for (const code of ['MTH101', 'MTH102']) {
    ids[code] = (await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code, name: `Maths ${code}`, subjectType: 'theory', credits: 4 })).body.id;
  }
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BSM', name: 'BSc Mathematics' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2025', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2025, periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  for (const code of ['MTH101', 'MTH102']) await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids[code] });

  for (const [kind, code] of [['PO', 'PO1'], ['PO', 'PO2'], ['PSO', 'PSO1']]) {
    const r = await hod.post(`/programme-versions/${ids.pv}/programme-outcomes`, { kind, code, statement: `Outcome ${code} of the programme` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids[code] = r.body.id;
  }
  for (const code of ['CO1', 'CO2', 'CO3']) {
    ids[code] = (await hod.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.MTH101, code, statement: `Course outcome ${code} of MTH101` })).body.id;
  }
  ids.other = (await hod.post(`/programme-versions/${ids.pv}/course-outcomes`, { subjectId: ids.MTH102, code: 'CO1', statement: 'Course outcome of MTH102' })).body.id;
  for (const [co, links] of [['CO1', [['PO1', 3]]], ['CO2', [['PO1', 1], ['PO2', 2]]], ['CO3', [['PSO1', 3]]]] as const) {
    const r = await hod.put(`/course-outcomes/${ids[co]}/mappings`, { mappings: links.map(([po, strength]) => ({ poId: ids[po], strength })) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BSM-25', name: 'BSc Maths 2025', admissionYear: 2025 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-O', startDate: '2025-06-01', endDate: '2026-05-31' })).body.id;
  const enrolments: string[] = [];
  for (const name of ['Asha', 'Bala', 'Chitra', 'Dev', 'Esha']) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Kale', gender: 'female', dateOfBirth: '2006-01-10', consent: { noticeVersion: 'N1', givenBy: 'self' },
    });
    enrolments.push((await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: ids.pv, batchId: ids.batch, admittedOn: '2025-07-01' })).body.id);
  }

  // The scheme, its components and the marks (the exams tests cover how these are entered and approved).
  const marks: Record<string, (number | 'absent' | 'exempt')[]> = {
    UT1: [18, 12, 8, 'absent', 'exempt'],
    ASG: [9, 5, 6, 7, 10],
    END: [15, 10, 14, 12, 4],
  };
  await owner(async (c) => {
    await c.query(`update stu.enrolments set status = 'active' where id = any ($1::uuid[])`, [enrolments]);
    const type = (
      await c.query(`insert into exm.exam_types (group_id, code, name, head) values ($1, $2, 'Internal', 'internal') returning id`, [w.groups.g1, `IN${w.suffix}`])
    ).rows[0].id;
    const external = (
      await c.query(`insert into exm.exam_types (group_id, code, name, head) values ($1, $2, 'External', 'external') returning id`, [w.groups.g1, `EX${w.suffix}`])
    ).rows[0].id;
    ids.scheme = (
      await c.query(
        `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
         values ($1, $2, $3, $4, $5, '{"internal": {"formula": "sum", "outOf": 50}}') returning id`,
        [w.groups.g1, w.institutions.a, ids.pv, ids.MTH101, ids.year],
      )
    ).rows[0].id;
    for (const [seq, name, max] of [[1, 'UT1', 20], [2, 'ASG', 10], [3, 'END', 20]] as const) {
      ids[name] = (
        await c.query(
          `insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [w.groups.g1, w.institutions.a, ids.scheme, name === 'END' ? external : type, seq, name, max],
        )
      ).rows[0].id;
    }
    await c.query(`update exm.schemes set status = 'approved' where id = $1`, [ids.scheme]);
    for (const name of ['UT1', 'ASG', 'END']) {
      const sheet = (
        await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4) returning id`, [
          w.groups.g1, w.institutions.a, ids[name], ids.batch,
        ])
      ).rows[0].id;
      ids[`sheet_${name}`] = sheet;
      for (const [i, m] of marks[name].entries()) {
        await c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks) values ($1, $2, $3, $4, $5, $6)`, [
          w.groups.g1, w.institutions.a, sheet, enrolments[i], typeof m === 'number' ? 'present' : m, typeof m === 'number' ? m : null,
        ]);
      }
    }
  });
  await approve(ids.sheet_UT1);
  await approve(ids.sheet_ASG);
});
afterAll(() => t.close());

describe('attainment rules', () => {
  it('keeps each institution’s target, levels and weights, set only by those allowed', async () => {
    const empty = await faculty.get(`/attainment/settings?institutionId=${w.institutions.a}`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ version: null, levels: [] });
    // Without rules there is nothing to compute yet.
    expect((await faculty.get(`/attainment/schemes/${ids.scheme}`)).body.outcomes).toBeNull();

    const put = (c: Client, body: object, version?: number) => {
      const r = c.agent.put('/api/v1/attainment/settings').set('X-CSRF-Token', c.csrf);
      if (version !== undefined) r.set('If-Match', `"${version}"`);
      return r.send({ institutionId: w.institutions.a, ...rules, ...body });
    };
    expect((await put(faculty, {})).status).toBe(403);
    expect((await put(instC, {})).status).toBe(404);
    const downhill = await put(instA, { levels: [{ level: 1, minPercent: 60 }, { level: 2, minPercent: 50 }] });
    expect(downhill.status).toBe(422);
    expect(downhill.body.detail).toMatch(/higher percentage/i);
    expect((await put(instA, { levels: [{ level: 1, minPercent: 40 }, { level: 3, minPercent: 60 }] })).status).toBe(422);
    expect((await put(instA, { targetLevel: 4 })).status).toBe(422);
    const ok = await put(instA, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ version: 1, targetPercent: 60, targetLevel: 2, poDirectWeight: 80 });
    expect((await put(instA, { targetPercent: 70 })).status).toBe(428);
    expect((await put(instA, { targetPercent: 50 }, 1)).body.targetPercent).toBe(50);
    expect((await put(instA, {}, 1)).status).toBe(412);
    expect((await put(instA, {}, 2)).status).toBe(200);
    expect((await instC.get(`/attainment/settings?institutionId=${w.institutions.a}`)).status).toBe(404);
  });
});

describe('course outcome attainment', () => {
  it('maps each assessment to the outcomes it assesses, within the subject', async () => {
    const map = (c: Client, component: string, coIds: string[]) => c.put(`/attainment/schemes/${ids.scheme}/components/${ids[component]}/outcomes`, { coIds });
    expect((await map(instC, 'UT1', [ids.CO1])).status).toBe(404);
    expect((await map(faculty, 'UT1', [ids.other])).status).toBe(409);
    expect((await map(faculty, 'UT1', [ids.CO1, ids.CO2, ids.CO3])).status).toBe(200);
    // Replacing the list drops what is left out.
    const r = await map(faculty, 'UT1', [ids.CO1, ids.CO2]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.components.find((c: { name: string }) => c.name === 'UT1').coIds.sort()).toEqual([ids.CO1, ids.CO2].sort());
    expect((await map(hod, 'ASG', [ids.CO2])).status).toBe(200);
    expect((await map(faculty, 'END', [ids.CO1, ids.CO3])).status).toBe(200);
    const list = await faculty.get(`/attainment/schemes?programmeVersionId=${ids.pv}`);
    expect(list.body.data).toEqual([expect.objectContaining({ id: ids.scheme, subjectCode: 'MTH101', components: 3, mappedComponents: 3 })]);
    expect((await instC.get(`/attainment/schemes?programmeVersionId=${ids.pv}`)).body.data).toEqual([]);
  });

  it('counts only approved marks, leaves exempt students out and counts absence as zero', async () => {
    const c = await cos(faculty);
    // CO1 from the unit test: 18/20 and 12/20 reach 60%; 8/20 and an absence do not; the exempt student is left out.
    expect(c.CO1).toMatchObject({ components: 2, students: 4, attained: 2, percent: 50, level: 1, met: false });
    // CO2 from the unit test and the assignment (out of 30, or 10 for the student exempt from the test).
    expect(c.CO2).toMatchObject({ components: 2, students: 5, attained: 2, percent: 40, level: 1 });
    // CO3 is assessed only in the end-semester exam, whose marks are not approved yet.
    expect(c.CO3).toMatchObject({ components: 1, students: 0, percent: null, level: null, met: null });

    await approve(ids.sheet_END);
    const after = await cos(hod);
    expect(after.CO1).toMatchObject({ students: 5, attained: 1, percent: 20, level: 0 });
    expect(after.CO3).toMatchObject({ students: 5, attained: 3, percent: 60, level: 2, met: true });
  });
});

describe('programme outcome attainment', () => {
  it('weights CO levels by the CO–PO matrix and blends in indirect attainment 80:20', async () => {
    const view = async () => {
      const r = await faculty.get(`/attainment/programme?programmeVersionId=${ids.pv}&academicYearId=${ids.year}`);
      if (r.status !== 200) throw new Error(JSON.stringify(r.body));
      return Object.fromEntries(r.body.outcomes.map((o: { code: string }) => [o.code, o]));
    };
    let po = await view();
    // PO1: CO1 (strength 3, level 0) and CO2 (strength 1, level 1) give 1/4.
    expect(po.PO1).toMatchObject({ mappedCos: 2, direct: 0.25, indirect: null, final: 0.25, met: false });
    expect(po.PO2).toMatchObject({ direct: 1, final: 1 });
    expect(po.PSO1).toMatchObject({ direct: 2, final: 2, met: true });

    const indirect = { poId: ids.PO1, academicYearId: ids.year, level: 2, source: 'Programme exit survey 2026' };
    expect((await faculty.put('/attainment/po-indirect', indirect)).status).toBe(403);
    expect((await instA.put('/attainment/po-indirect', { ...indirect, level: 4 })).status).toBe(409);
    expect((await instC.put('/attainment/po-indirect', indirect)).status).toBe(404);
    const saved = await instA.put('/attainment/po-indirect', indirect);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    po = await view();
    // 0.8 × 0.25 + 0.2 × 2
    expect(po.PO1).toMatchObject({ direct: 0.25, indirect: { level: 2, source: 'Programme exit survey 2026' }, final: 0.6 });

    // Recording it again replaces the level.
    const again = await instA.put('/attainment/po-indirect', { ...indirect, level: 3 });
    expect(again.body.id).toBe(saved.body.id);
    expect((await view()).PO1.final).toBe(0.8);
    expect((await instA.del(`/attainment/po-indirect/${again.body.id}`, again.body.version)).status).toBe(204);
    expect((await view()).PO1).toMatchObject({ indirect: null, final: 0.25 });

    expect((await instC.get(`/attainment/programme?programmeVersionId=${ids.pv}&academicYearId=${ids.year}`)).status).toBe(404);
  });
});

describe('internal and external attainment', () => {
  it('works out each head\'s level and blends them by the institution\'s weights', async () => {
    // The unit test and assignment are internal; the end-semester exam is external.
    const put = (body: object) => {
      const r = instA.agent.put('/api/v1/attainment/settings').set('X-CSRF-Token', instA.csrf);
      return instA.get(`/attainment/settings?institutionId=${w.institutions.a}`).then((cur) =>
        r.set('If-Match', `"${cur.body.version}"`).send({ institutionId: w.institutions.a, ...rules, ...body }),
      );
    };
    expect((await put({ headWeights: { Internal: 40 } })).status).toBe(422);
    expect((await put({ headWeights: { internal: 0 } })).status).toBe(422);
    const ok = await put({ headWeights: { internal: 40, external: 60 } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.headWeights).toEqual({ internal: 40, external: 60 });

    const c = await cos(faculty);
    // CO1: the unit test (internal) is attained by 2 of 4, level 1; the end exam (external) by 3 of 5, level 2.
    // 0.4 × 1 + 0.6 × 2 = 1.6, where pooling all marks gave level 0.
    expect(c.CO1).toMatchObject({ students: 5, level: 1.6, met: false });
    expect((c.CO1 as unknown as { heads: unknown[] }).heads).toEqual([
      { head: 'internal', weight: 40, components: 1, students: 4, attained: 2, percent: 50, level: 1 },
      { head: 'external', weight: 60, components: 1, students: 5, attained: 3, percent: 60, level: 2 },
    ]);
    // A CO assessed in one head only takes that head's level.
    expect(c.CO2).toMatchObject({ level: 1 });
    expect(c.CO3).toMatchObject({ level: 2, met: true });

    // Without weights, marks are pooled again.
    expect((await put({ headWeights: null })).body.headWeights).toBeNull();
    const pooled = await cos(faculty);
    expect(pooled.CO1).toMatchObject({ level: 0, heads: null });
  });
});

describe('indirect attainment from course-end surveys', () => {
  it('counts ratings of the questions that name an outcome, once enough students answered, blended 80:20', async () => {
    const f = await instA.post('/feedback/forms', { institutionId: w.institutions.a, code: 'CES', name: 'Course exit survey', kind: 'course', minResponses: 3, minSharePct: 50 });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    const v = f.body.versions[0];
    const scale = [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}` }));
    // Only a rating question can name an outcome.
    expect((await instA.patch(`/feedback/versions/${v.id}`, { questions: [{ code: 'Q1', text: 'Did it help?', type: 'yesno', mandatory: true, outcome: 'CO1' }] }, v.version)).status).toBe(422);
    const questions = [
      { code: 'Q1', text: 'I can solve first-order equations', type: 'rating', mandatory: true, scale, outcome: 'CO1' },
      { code: 'Q2', text: 'I can model growth with equations', type: 'rating', mandatory: true, scale, outcome: 'co2' },
      { code: 'Q3', text: 'The course was well paced', type: 'rating', mandatory: true, scale },
    ];
    const saved = await instA.patch(`/feedback/versions/${v.id}`, { questions }, v.version);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.versions[0].questions[1].outcome).toBe('co2');
    expect((await instA.postIf(`/feedback/versions/${v.id}/publish`, saved.body.versions[0].version)).status).toBe(200);

    // The survey went to the class within the year (the feedback tests cover how students answer).
    const enrolments = await owner(async (c) => (await c.query('select id from stu.enrolments where batch_id = $1 order by id', [ids.batch])).rows.map((r) => r.id as string));
    const answer = async (ratings: [number, number, number]) =>
      owner(async (c) => {
        const r = (
          await c.query('insert into fbk.responses (group_id, institution_id, instance_id, version_id) values ($1, $2, $3, $4) returning id', [w.groups.g1, w.institutions.a, ids.survey, v.id])
        ).rows[0].id;
        for (const [i, n] of ratings.entries()) {
          await c.query('insert into fbk.answers (group_id, institution_id, response_id, question_code, value_num) values ($1, $2, $3, $4, $5)', [w.groups.g1, w.institutions.a, r, `Q${i + 1}`, n]);
        }
      });
    await owner(async (c) => {
      ids.survey = (
        await c.query(
          `insert into fbk.instances (group_id, institution_id, form_id, version_id, title, batch_id, subject_id, opens_at, closes_at)
           values ($1, $2, $3, $4, 'MTH101 exit survey', $5, $6, '2026-04-20T09:00:00+05:30', '2026-04-30T17:00:00+05:30') returning id`,
          [w.groups.g1, w.institutions.a, f.body.id, v.id, ids.batch, ids.MTH101],
        )
      ).rows[0].id;
      for (const e of enrolments) await c.query('insert into fbk.eligibility (group_id, institution_id, instance_id, enrolment_id) values ($1, $2, $3, $4)', [w.groups.g1, w.institutions.a, ids.survey, e]);
    });
    await answer([5, 3, 1]);
    await answer([4, 3, 1]);

    const put = async (body: object) => {
      const cur = await instA.get(`/attainment/settings?institutionId=${w.institutions.a}`);
      return instA.agent.put('/api/v1/attainment/settings').set('X-CSRF-Token', instA.csrf).set('If-Match', `"${cur.body.version}"`).send({ institutionId: w.institutions.a, ...rules, ...body });
    };
    expect((await put({ coDirectWeight: 101 })).status).toBe(422);
    const ok = await put({ coDirectWeight: 80 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.coDirectWeight).toBe(80);

    // Two of three needed responses: the survey stays hidden, so attainment is direct only.
    let c = await cos(faculty);
    expect(c.CO1).toMatchObject({ directLevel: 0, level: 0, indirect: { respondents: 0, level: null } });

    await answer([2, 5, 1]);
    c = await cos(faculty);
    // CO1 rated 5, 4, 2: two of three reach 60% of the scale (4 or 5), so indirect level 2; 0.8 × 0 + 0.2 × 2.
    expect(c.CO1).toMatchObject({ directLevel: 0, indirect: { respondents: 3, attained: 2, percent: 66.67, level: 2, averagePercent: 66.67 }, level: 0.4 });
    // CO2 rated 3, 3, 5: one of three, level 0; 0.8 × 1.
    expect(c.CO2).toMatchObject({ directLevel: 1, indirect: { respondents: 3, attained: 1, level: 0 }, level: 0.8 });
    // CO3 is in no survey question, so its direct level stands.
    expect(c.CO3).toMatchObject({ directLevel: 2, indirect: { respondents: 0, level: null }, level: 2, met: true });
    expect((await instC.get(`/attainment/schemes/${ids.scheme}`)).status).toBe(404);

    // Without the weight, CO attainment is direct only again.
    await put({ coDirectWeight: null });
    expect((await cos(faculty)).CO1).toMatchObject({ level: 0, indirect: null });
  });
});

describe('freezing a year for accreditation', () => {
  const q = () => `programmeVersionId=${ids.pv}&academicYearId=${ids.year}`;
  const view = async (extra = '') => {
    const r = await faculty.get(`/attainment/programme?${q()}${extra}`);
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    return r.body;
  };
  const co1 = (d: { subjects: { cos: { code: string; level: number | null }[] }[] }) => d.subjects[0].cos.find((c) => c.code === 'CO1')?.level;

  it('keeps a snapshot, locks the year\'s mappings and shows the snapshot until unfrozen', async () => {
    const body = { programmeVersionId: ids.pv, academicYearId: ids.year, reason: 'NBA SAR 2026 submission' };
    expect((await faculty.post('/attainment/freezes', body)).status).toBe(403);
    expect((await instC.post('/attainment/freezes', body)).status).toBe(404);
    const before = await view();
    expect(before.frozen).toBeNull();
    expect(co1(before)).toBe(0);
    const f = await instA.post('/attainment/freezes', body);
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body.frozen).toMatchObject({ reason: 'NBA SAR 2026 submission', by: expect.any(String) });
    expect((await instA.post('/attainment/freezes', body)).status).toBe(409);

    // The year's mappings and indirect PO levels are locked.
    const remap = await faculty.put(`/attainment/schemes/${ids.scheme}/components/${ids.UT1}/outcomes`, { coIds: [ids.CO1] });
    expect(remap.status).toBe(409);
    expect(remap.body.detail).toMatch(/frozen for accreditation/);
    expect((await instA.put('/attainment/po-indirect', { poId: ids.PO1, academicYearId: ids.year, level: 2, source: 'Exit survey' })).status).toBe(409);

    // Rules changed later move live figures, not the frozen ones: at a 50% target CO1 reaches level 2.
    const cur = await instA.get(`/attainment/settings?institutionId=${w.institutions.a}`);
    const put = await instA.agent.put('/api/v1/attainment/settings').set('X-CSRF-Token', instA.csrf).set('If-Match', `"${cur.body.version}"`).send({ institutionId: w.institutions.a, ...rules, targetPercent: 50 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const frozen = await view();
    expect(frozen).toMatchObject({ live: false, frozen: { id: f.body.frozen.id } });
    expect(co1(frozen)).toBe(0);
    expect(frozen.outcomes).toEqual(before.outcomes);
    const live = await view('&live=true');
    expect(live).toMatchObject({ live: true, frozen: { id: f.body.frozen.id } });
    expect(co1(live)).toBe(2);

    // Unfreezing needs a reason and the current version; history is kept.
    const id = f.body.frozen.id;
    expect((await instA.postIf(`/attainment/freezes/${id}/unfreeze`, 1, {})).status).toBe(422);
    expect((await faculty.postIf(`/attainment/freezes/${id}/unfreeze`, 1, { reason: 'Marks corrected' })).status).toBe(403);
    const u = await instA.postIf(`/attainment/freezes/${id}/unfreeze`, 1, { reason: 'Revaluation results came in' });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.frozen).toBeNull();
    expect((await instA.postIf(`/attainment/freezes/${id}/unfreeze`, 2, { reason: 'Again' })).status).toBe(409);
    expect(co1(await view())).toBe(2);
    expect((await faculty.put(`/attainment/schemes/${ids.scheme}/components/${ids.UT1}/outcomes`, { coIds: [ids.CO1, ids.CO2] })).status).toBe(200);
    const history = await faculty.get(`/attainment/freezes?${q()}`);
    expect(history.body.data).toEqual([
      expect.objectContaining({ reason: 'NBA SAR 2026 submission', unfreezeReason: 'Revaluation results came in', unfrozenBy: expect.any(String) }),
    ]);
    expect((await instC.get(`/attainment/freezes?${q()}`)).status).toBe(404);
    const audit = await owner(async (c) => (await c.query(`select action from ops.audit_logs where entity_type = 'obe.attainment_freezes' and entity_id = $1 order by at`, [id])).rows);
    expect(audit.map((a) => a.action)).toEqual(['insert', 'update']);
  });
});

describe('question-wise marks', () => {
  it('splits a paper into questions on different outcomes and counts each student\'s marks per question', async () => {
    const partsUrl = `/attainment/schemes/${ids.scheme}/components/${ids.END}/parts`;
    const Q = (coQ2: string = ids.CO3) => [
      { label: 'Q1', maxMarks: 10, coIds: [ids.CO1] },
      { label: 'Q2', maxMarks: 10, coIds: [coQ2] },
    ];
    expect((await faculty.put(partsUrl, { parts: [{ label: 'Q1', maxMarks: 25, coIds: [ids.CO1] }] })).status).toBe(409);
    expect((await faculty.put(partsUrl, { parts: Q(ids.other) })).status).toBe(409);
    expect((await faculty.put(partsUrl, { parts: [...Q(), { label: 'q1', maxMarks: 2, coIds: [] }] })).status).toBe(422);
    expect((await instC.put(partsUrl, { parts: Q() })).status).toBe(404);
    const split = await faculty.put(partsUrl, { parts: Q() });
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    const end = split.body.components.find((c: { id: string }) => c.id === ids.END);
    // Split into questions, the paper is no longer mapped as a whole.
    expect(end).toMatchObject({ coIds: [], parts: [{ label: 'Q1', maxMarks: 10, coIds: [ids.CO1] }, { label: 'Q2', maxMarks: 10, coIds: [ids.CO3] }] });
    const [q1, q2] = end.parts.map((p: { id: string }) => p.id);

    // The end-semester marks are sent back to be entered question by question; totals stay 15, 10, 14, 12 and 4.
    const sheetUrl = `/mark-sheets/${ids.sheet_END}`;
    const back = await instA.postIf(`${sheetUrl}/status`, (await instA.get(sheetUrl)).body.version, { status: 'open' }, 'Entering marks question by question');
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const enrolments = (await instA.get(sheetUrl)).body.roster.map((r: { enrolmentId: string }) => r.enrolmentId);
    expect((await instA.get(sheetUrl)).body.parts).toEqual([
      expect.objectContaining({ id: q1, label: 'Q1', maxMarks: 10, coCodes: ['CO1'] }),
      expect.objectContaining({ id: q2, label: 'Q2', maxMarks: 10, coCodes: ['CO3'] }),
    ]);
    const entry = (i: number, a: number, b: number) => ({ enrolmentId: enrolments[i], attendance: 'present', parts: { [q1]: a, [q2]: b } });
    expect((await instA.put(`${sheetUrl}/marks`, { marks: [entry(0, 11, 4)] })).status).toBe(409);
    expect((await instA.put(`${sheetUrl}/marks`, { marks: [{ ...entry(0, 10, 5), parts: { [q1]: 10, [ids.UT1]: 5 } }] })).status).toBe(409);
    const put = await instA.put(`${sheetUrl}/marks`, { marks: [entry(0, 10, 5), entry(1, 8, 2), entry(2, 10, 4), entry(3, 8, 4), entry(4, 4, 0)] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const byId = Object.fromEntries(put.body.roster.map((r: { enrolmentId: string }) => [r.enrolmentId, r]));
    // The total is the sum of the questions.
    expect(byId[enrolments[0]]).toMatchObject({ marks: 15, parts: { [q1]: 10, [q2]: 5 } });
    expect(enrolments.map((e: string) => byId[e].marks)).toEqual([15, 10, 14, 12, 4]);

    // Only approved marks count.
    expect((await cos(faculty)).CO3).toMatchObject({ components: 1, students: 0 });
    await approve(ids.sheet_END);
    const c = await cos(faculty);
    // CO3 from Q2 alone at the 50% target: only 5 of 10 reaches it, where the whole paper gave 4 of 5 students.
    expect(c.CO3).toMatchObject({ components: 1, students: 5, attained: 1, percent: 20 });
    // CO1 from the unit test (out of 20) and Q1 (out of 10): 28, 20 and 18 of 30 reach 50%.
    expect(c.CO1).toMatchObject({ components: 2, students: 5, attained: 3, percent: 60 });

    // Once marks are entered by question, the questions stay as they are.
    expect((await faculty.put(partsUrl, { parts: [] })).status).toBe(409);
    expect((await faculty.put(`/attainment/schemes/${ids.scheme}/components/${ids.END}/outcomes`, { coIds: [ids.CO1] })).status).toBe(409);
    const audit = await owner(async (x) => (await x.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'obe.part_marks'`)).rows[0].n);
    expect(audit).toBe(10);
  });
});
