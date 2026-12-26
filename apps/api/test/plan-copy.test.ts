import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

// Faculty A planned Accounting last term (it started 100 days ago). Next year's term starts in 160
// days; Faculty A starts that class's plan from last term's, so each entry moves 260 days and stays
// within the new term.
let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let hod: Client;
let ids: Record<string, string>;
const x: Record<string, string> = {};
type Item = { seq: number; title: string; topicId: string | null; plannedOn: string; lectures: number; method: string; notes: string };
type Detail = { plan: { id: string; status: string } | null; items: Item[]; canEdit: boolean; copySources: { id: string; term: string; teacher: string; entries: number }[] };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  ids = await seedClass(t, w);
  const year = await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-X', startDate: day(151), endDate: day(400) });
  expect(year.status, JSON.stringify(year.body)).toBe(201);
  const term = await instA.post('/academic-terms', { academicYearId: year.body.id, programmeVersionId: ids.pv, periodSeq: 1, label: 'Semester 1 next year', startDate: day(160), endDate: day(300) });
  expect(term.status, JSON.stringify(term.body)).toBe(201);
  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    x.old = (await c.query(`select id from tt.teaching_assignments where subject_id = $1`, [ids.subject])).rows[0].id;
    x.next = (
      await c.query(`insert into tt.teaching_assignments (group_id, institution_id, term_id, batch_id, subject_id, faculty_user_id) values ($1, $2, $3, $4, $5, $6) returning id`, [
        g, i, term.body.id, ids.batch, ids.subject, w.users.facultyA.id,
      ])
    ).rows[0].id;
    const unit = (await c.query(`insert into acad.syllabus_units (group_id, institution_id, subject_id, seq_no, title) values ($1, $2, $3, 1, 'Basics') returning id`, [g, i, ids.subject])).rows[0].id;
    x.topic = (await c.query(`insert into acad.topics (group_id, institution_id, unit_id, seq_no, title) values ($1, $2, $3, 1, 'Journal entries') returning id`, [g, i, unit])).rows[0].id;
  });
  const p = await faculty.post(`/teaching-assignments/${x.old}/plan`, {});
  x.oldPlan = p.body.plan.id;
  for (const item of [
    { topicId: x.topic, plannedOn: day(-90), lectures: 3, method: 'Lecture with worked examples', notes: 'Use the cash book from the textbook' },
    { title: 'Revision before the exam', plannedOn: day(95), lectures: 2 },
  ]) {
    expect((await faculty.post(`/teaching-plans/${x.oldPlan}/items`, item)).status).toBe(201);
  }
});
afterAll(() => t?.close());

describe('starting a plan from last year’s', () => {
  it('offers the subject’s earlier plans to the teacher of a class with no entries yet', async () => {
    const d = (await faculty.get(`/teaching-assignments/${x.next}/plan`)).body as Detail;
    expect(d.plan).toBeNull();
    expect(d.copySources).toEqual([expect.objectContaining({ id: x.oldPlan, term: 'Semester 1', entries: 2 })]);
    expect(((await hod.get(`/teaching-assignments/${x.next}/plan`)).body as Detail).copySources).toEqual([]);
  });

  it('copies the entries with their dates moved into the new term', async () => {
    const copy = (who: Client, fromPlanId: string) => who.post(`/teaching-assignments/${x.next}/plan/copy`, { fromPlanId });
    expect((await copy(hod, x.oldPlan)).status).toBe(403);
    expect((await copy(instC, x.oldPlan)).status).toBe(404);
    expect((await copy(faculty, '00000000-0000-7000-8000-000000000000')).status).toBe(404);
    const r = await copy(faculty, x.oldPlan);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as Detail;
    expect(d.plan).toMatchObject({ status: 'draft' });
    expect(d.items).toEqual([
      expect.objectContaining({ seq: 1, topicId: x.topic, title: 'Journal entries', plannedOn: day(170), lectures: 3, method: 'Lecture with worked examples', notes: 'Use the cash book from the textbook' }),
      // 95 + 260 would be past the term's end, so it is kept on the last day.
      expect.objectContaining({ seq: 2, topicId: null, title: 'Revision before the exam', plannedOn: day(300), lectures: 2 }),
    ]);
    expect(d.copySources).toEqual([]);
    // Once it has entries, nothing more is copied; nor can the class copy its own plan.
    expect((await copy(faculty, x.oldPlan)).status).toBe(409);
    expect((await copy(faculty, d.plan!.id)).status).toBe(422);
    // Last term's plan is unchanged.
    expect(((await faculty.get(`/teaching-assignments/${x.old}/plan`)).body as Detail).items.map((i) => i.plannedOn)).toEqual([day(-90), day(95)]);
  });
});
