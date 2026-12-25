import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
let ids: Record<string, string>;
const x: Record<string, string> = {};

type Item = { id: string; version: number; seq: number; title: string; topicId: string | null; plannedOn: string; lecturesTaken: number; coveredOn: string | null };
type Detail = {
  plan: { id: string; version: number; status: string; decisionNote: string | null; decidedBy: string | null } | null;
  items: Item[];
  progress: { entries: number; due: number; covered: number; behind: number; lecturesPlanned: number; unplannedLectures: number } | null;
  syllabus: { title: string; topics: { id: string; title: string }[] }[];
  canEdit: boolean;
  canSubmit: boolean;
  canApprove: boolean;
  canRevise: boolean;
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  ids = await seedClass(t, w);
  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    x.assignment = (await c.query(`select id from tt.teaching_assignments where subject_id = $1`, [ids.subject])).rows[0].id;
    const unit = (await c.query(`insert into acad.syllabus_units (group_id, institution_id, subject_id, seq_no, title, planned_hours) values ($1, $2, $3, 1, 'Basics of accounting', 12) returning id`, [g, i, ids.subject])).rows[0].id;
    x.t1 = (await c.query(`insert into acad.topics (group_id, institution_id, unit_id, seq_no, title) values ($1, $2, $3, 1, 'Journal entries') returning id`, [g, i, unit])).rows[0].id;
    x.t2 = (await c.query(`insert into acad.topics (group_id, institution_id, unit_id, seq_no, title) values ($1, $2, $3, 2, 'Ledger posting') returning id`, [g, i, unit])).rows[0].id;
    const lectures = (await c.query(`select id from tt.lectures where assignment_id = $1 order by lecture_date`, [x.assignment])).rows;
    [x.l1, x.l2, x.l3, x.l4] = lectures.map((r) => r.id);
    // Three of the four were taught; the second is marked in the test.
    await c.query(`update tt.lectures set status = 'completed' where id = any ($1::uuid[])`, [[x.l1, x.l3, x.l4]]);
    x.present = (await c.query(`select id from att.status_codes where group_id = $1 and kind = 'present' limit 1`, [g])).rows[0].id;
    // A topic of another subject, for the checks.
    const other = (await c.query(`insert into acad.subjects (group_id, institution_id, department_id, code, name, subject_type, credits) values ($1, $2, $3, 'ECO101', 'Economics', 'theory', 4) returning id`, [g, i, w.departments.a])).rows[0].id;
    const u2 = (await c.query(`insert into acad.syllabus_units (group_id, institution_id, subject_id, seq_no, title) values ($1, $2, $3, 1, 'Demand') returning id`, [g, i, other])).rows[0].id;
    x.foreignTopic = (await c.query(`insert into acad.topics (group_id, institution_id, unit_id, seq_no, title) values ($1, $2, $3, 1, 'Law of demand') returning id`, [g, i, u2])).rows[0].id;
  });
});

afterAll(async () => {
  await t?.close();
});

const plan = async (c: Client = faculty) => {
  const r = await c.get(`/teaching-assignments/${x.assignment}/plan`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Detail;
};

describe('teaching plans (TTL-05)', () => {
  it('lets only the teacher of the class write its plan from the syllabus', async () => {
    const d = await plan();
    expect(d.plan).toBeNull();
    expect(d.canEdit).toBe(true);
    expect(d.syllabus[0].topics.map((s) => s.title)).toEqual(['Journal entries', 'Ledger posting']);
    // The head of department sees it but does not write another teacher's plan; another group cannot see it.
    expect((await plan(hod)).canEdit).toBe(false);
    expect((await hod.post(`/teaching-assignments/${x.assignment}/plan`, {})).status).toBe(403);
    expect((await instC.get(`/teaching-assignments/${x.assignment}/plan`)).status).toBe(404);

    const created = await faculty.post(`/teaching-assignments/${x.assignment}/plan`, {});
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    x.plan = created.body.plan.id;
    expect(created.body.plan.status).toBe('draft');
    expect((await faculty.post(`/teaching-assignments/${x.assignment}/plan`, {})).status).toBe(409);

    let r = await faculty.post(`/teaching-plans/${x.plan}/items`, { topicId: x.t1, plannedOn: day(-10), method: 'Lecture with worked examples' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.items[0]).toMatchObject({ seq: 1, title: 'Journal entries', topicId: x.t1 });
    r = await faculty.post(`/teaching-plans/${x.plan}/items`, { title: 'Class test on journal entries', plannedOn: day(-3), lectures: 2 });
    expect(r.status).toBe(201);
    r = await faculty.post(`/teaching-plans/${x.plan}/items`, { topicId: x.t2, plannedOn: day(20), lectures: 3 });
    // Dates outside the term, topics of other subjects and entries with nothing to teach are refused.
    expect((await faculty.post(`/teaching-plans/${x.plan}/items`, { topicId: x.t2, plannedOn: day(200) })).status).toBe(422);
    expect((await faculty.post(`/teaching-plans/${x.plan}/items`, { topicId: x.foreignTopic, plannedOn: day(5) })).status).toBe(422);
    expect((await faculty.post(`/teaching-plans/${x.plan}/items`, { plannedOn: day(5) })).status).toBe(422);
    // An entry put first moves the rest down; moving it back restores the order.
    r = await faculty.post(`/teaching-plans/${x.plan}/items`, { title: 'Introduction to the course', plannedOn: day(-20), seq: 1 });
    expect((r.body.items as Item[]).map((i) => i.title)).toEqual(['Introduction to the course', 'Journal entries', 'Class test on journal entries', 'Ledger posting']);
    const intro = (r.body.items as Item[])[0];
    r = await faculty.patch(`/teaching-plan-items/${intro.id}`, { seq: 3 }, intro.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.items as Item[]).map((i) => i.seq + ' ' + i.title)).toEqual(['1 Journal entries', '2 Class test on journal entries', '3 Introduction to the course', '4 Ledger posting']);
    const moved = (r.body.items as Item[])[2];
    r = await faculty.del(`/teaching-plan-items/${moved.id}`, moved.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body.items as Item[]).map((i) => i.seq)).toEqual([1, 2, 3]);
    expect(r.body.progress).toMatchObject({ entries: 3, due: 2, covered: 0, behind: 2, lecturesPlanned: 6, unplannedLectures: 3 });
  });

  it('counts an entry covered from the lectures taken', async () => {
    const d = await plan();
    const [journal, test, ledger] = d.items;
    const lecture = async (id: string) => (await faculty.get(`/lectures/${id}`)).body;
    // The teacher marks a lecture against the entry; its syllabus topic comes with it.
    let l = await lecture(x.l4);
    let r = await faculty.patch(`/lectures/${x.l4}`, { planItemId: journal.id }, l.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ planItemId: journal.id, planItemTitle: 'Journal entries', topicId: x.t1 });
    // A lecture tagged with an entry's topic counts too, even ahead of the plan.
    l = await lecture(x.l3);
    r = await faculty.patch(`/lectures/${x.l3}`, { topicId: x.t2 }, l.version);
    expect(r.status).toBe(200);
    let p = await plan();
    expect(p.items.find((i) => i.id === journal.id)).toMatchObject({ lecturesTaken: 1, coveredOn: day(-1) });
    expect(p.items.find((i) => i.id === ledger.id)).toMatchObject({ lecturesTaken: 1, coveredOn: day(-2) });
    expect(p.progress).toMatchObject({ due: 2, covered: 2, behind: 1, unplannedLectures: 1 });

    // Marking attendance can name the entry instead of typing the topic; that completes the lecture.
    r = await faculty.put(`/lectures/${x.l2}/attendance`, {
      planItemId: test.id,
      marks: [ids.Asha, ids.Bala, ids.Chitra].map((enrolmentId) => ({ enrolmentId, statusCodeId: x.present })),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    l = await lecture(x.l2);
    expect(l).toMatchObject({ status: 'completed', topicCovered: 'Class test on journal entries', planItemId: test.id });
    p = await plan();
    expect(p.progress).toMatchObject({ covered: 3, behind: 0, unplannedLectures: 1 });

    // Only an entry of this class's own plan can be used.
    expect((await faculty.patch(`/lectures/${x.l1}`, { planItemId: '00000000-0000-7000-8000-000000000000' }, (await lecture(x.l1)).version)).status).toBe(422);
  });

  it('goes to the head of department, who returns it with a note or approves it', async () => {
    let d = await plan();
    expect(d.canSubmit).toBe(true);
    let r = await faculty.postIf(`/teaching-plans/${x.plan}/submit`, d.plan!.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.plan.status).toBe('submitted');
    // Frozen while waiting.
    const item = r.body.items[0] as Item;
    expect((await faculty.patch(`/teaching-plan-items/${item.id}`, { lectures: 2 }, item.version)).status).toBe(409);
    // The teacher cannot approve; the head of department sees it waiting.
    expect((await faculty.postIf(`/teaching-plans/${x.plan}/approve`, r.body.plan.version)).status).toBe(403);
    const waiting = await hod.get(`/teaching-plans?institutionId=${w.institutions.a}&status=submitted`);
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    expect(waiting.body.data).toEqual([expect.objectContaining({ planId: x.plan, subjectCode: 'COM101', canApprove: true, progress: expect.objectContaining({ entries: 3 }) })]);
    d = await plan(hod);
    expect(d.canApprove).toBe(true);
    expect((await hod.postIf(`/teaching-plans/${x.plan}/return`, d.plan!.version, {})).status).toBe(422);
    r = await hod.postIf(`/teaching-plans/${x.plan}/return`, d.plan!.version, { note: 'Add a revision lecture before the class test' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.plan).toMatchObject({ status: 'returned', decisionNote: 'Add a revision lecture before the class test' });

    r = await faculty.post(`/teaching-plans/${x.plan}/items`, { title: 'Revision', plannedOn: day(-4), seq: 2 });
    expect(r.status).toBe(201);
    r = await faculty.postIf(`/teaching-plans/${x.plan}/submit`, r.body.plan.version);
    expect(r.body.plan.status).toBe('submitted');
    r = await hod.postIf(`/teaching-plans/${x.plan}/approve`, r.body.plan.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.plan.status).toBe('approved');
    expect(r.body.plan.decidedBy).toBeTruthy();

    // Approved plans change only through a revision, which needs approving again.
    d = await plan();
    expect(d.canEdit).toBe(false);
    expect(d.canRevise).toBe(true);
    expect((await faculty.post(`/teaching-plans/${x.plan}/items`, { title: 'Extra', plannedOn: day(5) })).status).toBe(409);
    r = await faculty.postIf(`/teaching-plans/${x.plan}/revise`, d.plan!.version);
    expect(r.body.plan.status).toBe('draft');
    expect(r.body.canEdit).toBe(true);

    // Behind schedule: the new revision entry was due and nothing covers it.
    const behind = await instA.get(`/teaching-plans?institutionId=${w.institutions.a}&behind=true`);
    expect(behind.body.data).toEqual([expect.objectContaining({ planId: x.plan, progress: expect.objectContaining({ behind: 1 }) })]);
    const mine = await faculty.get(`/teaching-plans?institutionId=${w.institutions.a}&mine=true`);
    expect(mine.body.data.map((p: { planId: string }) => p.planId)).toEqual([x.plan]);

    const audited = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type in ('tt.teaching_plans', 'tt.plan_items') and group_id = $1`, [w.groups.g1])).rows[0].n);
    expect(audited).toBeGreaterThan(8);
  });
});
