import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type SeededUser, type TestApp, type World } from './helpers';
import { hashPassword } from '../src/auth/crypto';

let t: TestApp;
let w: World;
let authorityId: string;
let examCtl: SeededUser;
let groupAdmin: Client;
let instA: Client;

// Filled in as the story goes on (tests in a file run in order).
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  authorityId = await owner(async (c) =>
    (await c.query(
      `insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'Test University') returning id`,
      [`TU${w.suffix}`],
    )).rows[0].id,
  );
  // An examination controller over group 1, without MFA: may edit drafts but not publish.
  examCtl = await owner(async (c) => {
    const email = `exam.${w.suffix.toLowerCase()}@example.test`;
    const id = (await c.query(
      `insert into iam.users (email, display_name, password_hash) values ($1, 'Exam Controller', $2) returning id`,
      [email, await hashPassword('Correct-Horse-Battery-9')],
    )).rows[0].id;
    await c.query(
      `insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id) values ($1, $2, 'group', $3)`,
      [id, await w.roleId('exam_controller'), w.groups.g1],
    );
    return { id, email };
  });
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
});
afterAll(() => t.close());

describe('regulations', () => {
  it('a group admin creates a regulation and a draft version from the template', async () => {
    const reg = await groupAdmin.post('/regulations', {
      groupId: w.groups.g1, authorityId, code: 'CBCS-2026', name: 'CBCS regulations 2026',
    });
    expect(reg.status).toBe(201);
    ids.regulation = reg.body.id;

    const v = await groupAdmin.post('/regulation-versions', { regulationId: ids.regulation, effectiveFrom: '2026-06-01' });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ versionNo: 1, status: 'draft' });
    expect(v.body.rules.gradeScale.bands).toHaveLength(8);
    ids.rv1 = v.body.id;
  });

  it('invalid rules are refused with the path of each problem', async () => {
    const tpl = (await groupAdmin.get('/regulation-versions/template')).body.rules;
    const bad = structuredClone(tpl);
    bad.gradeScale.bands[7].min = 5; // lowest band must start at 0
    bad.attendance.condonationPercent = 90; // more than the minimum
    bad.unknownRule = true;
    const res = await groupAdmin.patch(`/regulation-versions/${ids.rv1}`, { rules: bad }, 1);
    expect(res.status).toBe(422);
    const paths = res.body.errors.map((e: { path: string }) => e.path);
    expect(paths).toContain('rules');
    const strict = structuredClone(tpl);
    strict.gradeScale.bands[7].min = 5;
    strict.attendance.condonationPercent = 90;
    const res2 = await groupAdmin.patch(`/regulation-versions/${ids.rv1}`, { rules: strict }, 1);
    expect(res2.status).toBe(422);
    const paths2 = res2.body.errors.map((e: { path: string }) => e.path);
    expect(paths2).toEqual(expect.arrayContaining(['rules.gradeScale.bands', 'rules.attendance.condonationPercent']));
  });

  it('an exam controller edits the draft but needs MFA to publish', async () => {
    const c = await Client.signIn(t, examCtl);
    const tpl = (await c.get('/regulation-versions/template')).body.rules;
    tpl.attendance.minimumPercent = 80;
    const ok = await c.patch(`/regulation-versions/${ids.rv1}`, { rules: tpl, ordinanceRef: 'Ordinance 12/2026' }, 1);
    expect(ok.status).toBe(200);
    expect(ok.body.rules.attendance.minimumPercent).toBe(80);
    const pub = await c.postIf(`/regulation-versions/${ids.rv1}/publish`, 2);
    expect(pub.status).toBe(403);
    expect(pub.body.type).toMatch(/mfa-required$/);
  });

  it('the rule preview grades sample scores before publishing', async () => {
    const res = await groupAdmin.post(`/regulation-versions/${ids.rv1}/preview`, {
      samples: [
        { label: 'good', heads: { internal: { obtained: 30, max: 40 }, external: { obtained: 50, max: 60 } }, attendancePercent: 82 },
        { label: 'fails external', heads: { internal: { obtained: 38, max: 40 }, external: { obtained: 20, max: 60 } }, attendancePercent: 72 },
        { label: 'short attendance', heads: { internal: { obtained: 20, max: 40 }, external: { obtained: 30, max: 60 } }, attendancePercent: 60 },
      ],
    });
    expect(res.status).toBe(200);
    const [good, failsExt, short] = res.body.data;
    expect(good).toMatchObject({ aggregatePercent: 80, passed: true, grade: 'A+', points: 9 });
    expect(good.attendance.status).toBe('eligible');
    expect(failsExt).toMatchObject({ passed: false, grade: 'F' });
    expect(failsExt.attendance.status).toBe('needs_condonation'); // 80 minimum, 10 condonation
    expect(short).toMatchObject({ aggregatePercent: 50, passed: true, grade: 'C' });
    expect(short.attendance.status).toBe('not_eligible');
  });

  it('publishing freezes the version, in the API and in the database', async () => {
    const pub = await groupAdmin.postIf(`/regulation-versions/${ids.rv1}/publish`, 2);
    expect(pub.status).toBe(200);
    expect(pub.body.status).toBe('published');
    expect(pub.body.publishedAt).toBeTruthy();

    const edit = await groupAdmin.patch(`/regulation-versions/${ids.rv1}`, { notes: 'late change' }, 3);
    expect(edit.status).toBe(409);

    // Even the table owner cannot change published rules: the trigger refuses.
    await expect(
      owner((c) => c.query(`update acad.regulation_versions set rules = rules || '{"x":1}' where id = $1`, [ids.rv1])),
    ).rejects.toThrow(/can no longer be changed/);
    await expect(owner((c) => c.query('delete from acad.regulation_versions where id = $1', [ids.rv1]))).rejects.toThrow(
      /never deleted/,
    );
  });

  it('a second version copies the rules and gets the next number', async () => {
    const v2 = await groupAdmin.post('/regulation-versions', {
      regulationId: ids.regulation, effectiveFrom: '2027-06-01', copyFromVersionId: ids.rv1,
    });
    expect(v2.status).toBe(201);
    expect(v2.body.versionNo).toBe(2);
    expect(v2.body.rules.attendance.minimumPercent).toBe(80);
    ids.rv2 = v2.body.id;
  });

  it('an institution admin reads the group regulation but cannot create one', async () => {
    expect((await instA.get(`/regulations/${ids.regulation}`)).status).toBe(200);
    const res = await instA.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'MINE', name: 'Mine only' });
    expect(res.status).toBe(403);
  });

  it('another group cannot see this regulation', async () => {
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get(`/regulations/${ids.regulation}`)).status).toBe(404);
    expect((await c.get(`/regulation-versions/${ids.rv1}`)).status).toBe(404);
    const list = await c.get(`/regulations?groupId=${w.groups.g1}`);
    expect(list.body.data).toEqual([]);
  });
});

describe('programmes, versions and curriculum', () => {
  it('an institution admin sets up subjects, a programme and a six-semester version', async () => {
    const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
    expect(cat.status).toBe(201);
    ids.category = cat.body.id;

    for (const [code, name, credits] of [['COM101', 'Financial Accounting', 4], ['COM102', 'Business Economics', 4], ['ENG101', 'English', 2]] as const) {
      const s = await instA.post('/subjects', {
        institutionId: w.institutions.a, departmentId: w.departments.a, code, name, subjectType: 'theory', credits,
        ltpHours: { lecture: credits, tutorial: 0 },
      });
      expect(s.status).toBe(201);
      ids[code] = s.body.id;
    }
    expect((await instA.get(`/subjects/${ids.COM101}`)).body.credits).toBe(4);

    const p = await instA.post('/programmes', {
      institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: ids.category, authorityId,
      code: 'BCOM', name: 'Bachelor of Commerce',
    });
    expect(p.status).toBe(201);
    ids.programme = p.body.id;

    const v = await instA.post('/programme-versions', {
      programmeId: ids.programme, versionLabel: '2026', regulationVersionId: ids.rv1, structureType: 'semester',
      periodCount: 6, durationValue: 3, durationUnit: 'years', minCredits: 132, appliesFromBatch: 2026, periodLabel: 'Semester',
    });
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ status: 'draft', periodCount: 6, durationValue: 3, minCredits: 132 });
    ids.pv = v.body.id;
  });

  it('the regulation decides which structures are allowed', async () => {
    const res = await instA.post('/programme-versions', {
      programmeId: ids.programme, versionLabel: 'annual', regulationVersionId: ids.rv1, structureType: 'annual',
      periodCount: 3, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2026,
    });
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({ path: 'structureType' });
  });

  it('subjects are placed in periods, with electives and credit totals', async () => {
    const s = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
    expect(s.periods.map((p: { label: string }) => p.label)).toEqual(
      ['Semester 1', 'Semester 2', 'Semester 3', 'Semester 4', 'Semester 5', 'Semester 6'],
    );
    const sem1 = s.periods[0].id;
    expect((await instA.post(`/programme-periods/${sem1}/subjects`, { subjectId: ids.COM101 })).status).toBe(201);
    expect((await instA.post(`/programme-periods/${sem1}/subjects`, { subjectId: ids.COM102 })).status).toBe(201);
    const el = await instA.post(`/programme-periods/${sem1}/subjects`, { subjectId: ids.ENG101, isElective: true, electiveGroup: 'Language' });
    expect(el.status).toBe(201);
    ids.curriculumEng = el.body.id;
    const dup = await instA.post(`/programme-periods/${sem1}/subjects`, { subjectId: ids.COM101 });
    expect(dup.status).toBe(409);

    const after = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
    expect(after.periods[0].subjects).toHaveLength(3);
    expect(after.periods[0].coreCredits).toBe(8);
    ids.sem1 = sem1;
  });

  it('a subject from another institution cannot be placed in the curriculum', async () => {
    const other = await groupAdmin.post('/subjects', {
      institutionId: w.institutions.b, code: 'SCI101', name: 'Physics', subjectType: 'theory_practical', credits: 4,
    });
    expect(other.status).toBe(201);
    const res = await groupAdmin.post(`/programme-periods/${ids.sem1}/subjects`, { subjectId: other.body.id });
    expect(res.status).toBe(422);
    // and institution A's admin cannot even see it
    expect((await instA.get(`/subjects/${other.body.id}`)).status).toBe(404);
  });

  it('a version is published only when its periods are complete and the regulation is published', async () => {
    // version on the unpublished draft regulation v2
    const draftReg = await instA.post('/programme-versions', {
      programmeId: ids.programme, versionLabel: '2027', regulationVersionId: ids.rv2, structureType: 'semester',
      periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2027,
    });
    expect(draftReg.status).toBe(201);
    const missing = await instA.postIf(`/programme-versions/${draftReg.body.id}/publish`, 1);
    expect(missing.status).toBe(409);
    expect(missing.body.detail).toMatch(/regulation version first/);

    const pub = await instA.postIf(`/programme-versions/${ids.pv}/publish`, 1);
    expect(pub.status).toBe(200);
    expect(pub.body.status).toBe('published');
  });

  it('a published version keeps its structure', async () => {
    const add = await instA.post(`/programme-periods/${ids.sem1}/subjects`, { subjectId: ids.COM102, isElective: false });
    expect(add.status).toBe(409);
    const rm = await instA.del(`/curriculum-subjects/${ids.curriculumEng}`, 1);
    expect(rm.status).toBe(409);
    const edit = await instA.patch(`/programme-versions/${ids.pv}`, { minCredits: 100 }, 2);
    expect(edit.status).toBe(409);
    await expect(
      owner((c) => c.query('update acad.programme_versions set period_count = 8 where id = $1', [ids.pv])),
    ).rejects.toThrow(/can no longer be changed/);
  });

  it('a draft version with missing periods cannot be published', async () => {
    const v = await instA.post('/programme-versions', {
      programmeId: ids.programme, versionLabel: '2026-B', regulationVersionId: ids.rv1, structureType: 'semester',
      periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026,
    });
    expect((await instA.post(`/programme-versions/${v.body.id}/periods`, { seqNo: 1, label: 'Part 1' })).status).toBe(201);
    const tooFar = await instA.post(`/programme-versions/${v.body.id}/periods`, { seqNo: 3, label: 'Part 3' });
    expect(tooFar.status).toBe(422);
    const pub = await instA.postIf(`/programme-versions/${v.body.id}/publish`, 1);
    expect(pub.status).toBe(409);
    expect(pub.body.detail).toMatch(/exactly 2 periods/);
  });

  it('other institutions and groups cannot see the programme', async () => {
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get(`/programmes/${ids.programme}`)).status).toBe(404);
    expect((await c.get(`/programme-versions/${ids.pv}/structure`)).status).toBe(404);
    // An institution admin cannot add group-level categories.
    expect((await c.post('/programme-categories', { groupId: w.groups.g2, code: 'UG', name: 'Undergraduate' })).status).toBe(403);
    // With a category from the platform admin, group 2 still cannot build on group 1's regulation.
    const platform = await Client.signIn(t, w.users.platform);
    const cat = await platform.post('/programme-categories', { groupId: w.groups.g2, code: 'UG', name: 'Undergraduate' });
    expect(cat.status).toBe(201);
    const prog = await c.post('/programmes', { institutionId: w.institutions.c, categoryId: cat.body.id, code: 'BSC', name: 'BSc' });
    expect(prog.status).toBe(201);
    const v = await c.post('/programme-versions', {
      programmeId: prog.body.id, versionLabel: 'x', regulationVersionId: ids.rv1, structureType: 'semester',
      periodCount: 1, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026,
    });
    expect(v.status).toBe(422);
    // and cannot use group 1's category either
    const crossCat = await c.post('/programmes', { institutionId: w.institutions.c, categoryId: ids.category, code: 'BA', name: 'BA' });
    expect(crossCat.status).toBe(422);
  });

  it('a head of department manages subjects in their own department only', async () => {
    const hod = await Client.signIn(t, w.users.hodA);
    const own = await hod.post('/subjects', {
      institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM201', name: 'Cost Accounting', subjectType: 'theory', credits: 4,
    });
    expect(own.status).toBe(201);
    const noDept = await hod.post('/subjects', {
      institutionId: w.institutions.a, code: 'GEN201', name: 'General', subjectType: 'theory', credits: 2,
    });
    expect(noDept.status).toBe(403);
    expect((await hod.post('/programmes', {
      institutionId: w.institutions.a, categoryId: ids.category, code: 'X', name: 'Nope',
    })).status).toBe(403);
  });

  it('faculty can read the structure but not change it', async () => {
    const f = await Client.signIn(t, w.users.facultyA);
    expect((await f.get(`/programme-versions/${ids.pv}/structure`)).status).toBe(200);
    expect((await f.post('/subjects', {
      institutionId: w.institutions.a, departmentId: w.departments.a, code: 'F1', name: 'Faculty subject', subjectType: 'theory',
    })).status).toBe(403);
  });

  it('every change is in the audit log', async () => {
    const rows = await owner(async (c) =>
      (await c.query(
        `select entity_type, action, after->>'status' as status from ops.audit_logs
          where entity_id = any ($1::uuid[]) order by at, id`,
        [[ids.rv1, ids.pv]],
      )).rows,
    );
    const statuses = rows.filter((r) => r.action === 'update').map((r) => `${r.entity_type}:${r.status}`);
    expect(statuses).toContain('acad.regulation_versions:published');
    expect(statuses).toContain('acad.programme_versions:published');
  });
});
