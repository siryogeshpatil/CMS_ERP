import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
});
afterAll(() => t.close());

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const days = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

describe('IQAC meetings', () => {
  it('records a meeting with its agenda, attendance, minutes and the actions decided', async () => {
    const body = { institutionId: w.institutions.a, meetingDate: days(-30), title: 'IQAC meeting 1 of 2026-27', agenda: '1. Feedback analysis\n2. Mentoring', attendees: 'Principal (chair); IQAC coordinator; two HODs' };
    expect((await hod.post('/accreditation/iqac/meetings', body)).status).toBe(403);
    expect((await faculty.post('/accreditation/iqac/meetings', body)).status).toBe(403);
    expect((await instB.post('/accreditation/iqac/meetings', body)).status).toBe(404);
    const m = await instA.post('/accreditation/iqac/meetings', body);
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    expect(m.body).toMatchObject({ status: 'draft', meetingDate: days(-30), actions: [], canManage: true, canApprove: true });
    ids.m1 = m.body.id;

    let d = await instA.post(`/accreditation/iqac/meetings/${ids.m1}/actions`, { description: 'Analyse student feedback by department and share it with HODs', responsible: 'IQAC coordinator', dueOn: days(-5) });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    d = await instA.post(`/accreditation/iqac/meetings/${ids.m1}/actions`, { description: 'Start mentoring for first-year students', responsible: 'HOD Commerce', dueOn: days(30) });
    d = await instA.post(`/accreditation/iqac/meetings/${ids.m1}/actions`, { description: 'Buy a plagiarism checker', responsible: 'Librarian' });
    expect(d.body.actions.map((a: { seq: number }) => a.seq)).toEqual([1, 2, 3]);
    ids.a1 = d.body.actions[0].id;
    ids.a3 = d.body.actions[2].id;
    // A draft's actions can be removed, but no progress is recorded until the minutes are approved.
    expect((await instA.patch(`/accreditation/iqac/actions/${ids.a1}`, { status: 'in_progress' }, d.body.actions[0].version)).status).toBe(409);

    // The minutes must be written before approval; only a verifier approves.
    expect((await instA.postIf(`/accreditation/iqac/meetings/${ids.m1}/approve`, d.body.version)).status).toBe(409);
    const written = await instA.patch(`/accreditation/iqac/meetings/${ids.m1}`, { minutes: 'Feedback of 2025-26 was reviewed. Mentoring to start for the first year.' }, d.body.version);
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    expect((await instA.patch(`/accreditation/iqac/meetings/${ids.m1}`, { title: 'Stale' }, d.body.version)).status).toBe(412);
    expect((await hod.postIf(`/accreditation/iqac/meetings/${ids.m1}/approve`, written.body.version)).status).toBe(403);
    const ok = await instA.postIf(`/accreditation/iqac/meetings/${ids.m1}/approve`, written.body.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', approvedBy: expect.any(String) });

    // Approved minutes are fixed: no edits, new actions or deletion.
    expect((await instA.patch(`/accreditation/iqac/meetings/${ids.m1}`, { minutes: 'Changed' }, ok.body.version)).status).toBe(409);
    expect((await instA.post(`/accreditation/iqac/meetings/${ids.m1}/actions`, { description: 'Late idea', responsible: 'Someone' })).status).toBe(409);
    expect((await instA.del(`/accreditation/iqac/meetings/${ids.m1}`, ok.body.version)).status).toBe(409);
    expect((await instA.del(`/accreditation/iqac/actions/${ids.a3}`, ok.body.actions[2].version)).status).toBe(409);
    expect((await instA.patch(`/accreditation/iqac/actions/${ids.a1}`, { description: 'Reworded' }, ok.body.actions[0].version)).status).toBe(409);
    // Other colleges cannot see it; viewers can.
    expect((await instB.get(`/accreditation/iqac/meetings/${ids.m1}`)).status).toBe(404);
    expect((await hod.get(`/accreditation/iqac/meetings/${ids.m1}`)).body).toMatchObject({ canManage: false, canApprove: false });
  });

  it('tracks what was done on each action, and reports it', async () => {
    const m = (await instA.get(`/accreditation/iqac/meetings/${ids.m1}`)).body;
    const [a1, a2, a3] = m.actions;
    expect(a1.overdue).toBe(true);
    expect(a2.overdue).toBe(false);
    // Closing needs what was done, or why it was dropped.
    expect((await instA.patch(`/accreditation/iqac/actions/${a1.id}`, { status: 'done' }, a1.version)).status).toBe(422);
    let r = await instA.patch(`/accreditation/iqac/actions/${a1.id}`, { status: 'done', actionTaken: 'Department-wise analysis shared with HODs on the portal' }, a1.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.actions[0]).toMatchObject({ status: 'done', closedOn: today(), overdue: false });
    r = await instA.patch(`/accreditation/iqac/actions/${a2.id}`, { status: 'in_progress', actionTaken: 'Mentors named for two divisions' }, a2.version);
    r = await instA.patch(`/accreditation/iqac/actions/${a3.id}`, { status: 'dropped', actionTaken: 'The university provides a checker' }, a3.version);
    expect(r.body.actions.map((a: { status: string }) => a.status)).toEqual(['done', 'in_progress', 'dropped']);

    // A draft meeting's actions are not in the report.
    const draft = await instA.post('/accreditation/iqac/meetings', { institutionId: w.institutions.a, meetingDate: today(), title: 'IQAC meeting 2 of 2026-27' });
    await instA.post(`/accreditation/iqac/meetings/${draft.body.id}/actions`, { description: 'Review the action taken report', responsible: 'IQAC coordinator' });

    const list = await hod.get(`/accreditation/iqac/meetings?institutionId=${w.institutions.a}`);
    expect(list.body.data.map((x: { title: string }) => x.title)).toEqual(['IQAC meeting 2 of 2026-27', 'IQAC meeting 1 of 2026-27']);
    expect(list.body.data[1]).toMatchObject({ actions: 3, pending: 1, overdue: 0 });
    expect(list.body.canManage).toBe(false);
    expect((await instB.get(`/accreditation/iqac/meetings?institutionId=${w.institutions.a}`)).status).toBe(404);

    const atr = await hod.get(`/accreditation/iqac/atr?institutionId=${w.institutions.a}&from=${days(-60)}`);
    expect(atr.status, JSON.stringify(atr.body)).toBe(200);
    expect(atr.body.totals).toEqual({ actions: 3, done: 1, inProgress: 1, open: 0, dropped: 1, overdue: 0 });
    expect((await hod.get(`/accreditation/iqac/atr?institutionId=${w.institutions.a}&to=${days(-40)}`)).body.totals.actions).toBe(0);
    const csv = await hod.get(`/accreditation/iqac/atr?institutionId=${w.institutions.a}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Department-wise analysis shared with HODs on the portal');
    expect(csv.text).toContain('Dropped on');
    const pdf = await hod.get(`/accreditation/iqac/atr?institutionId=${w.institutions.a}&format=pdf`).buffer(true);
    expect(pdf.status).toBe(200);
    expect(String(pdf.body.subarray(0, 5))).toBe('%PDF-');

    // A draft meeting can be deleted, with its actions.
    const cur = (await instA.get(`/accreditation/iqac/meetings/${draft.body.id}`)).body;
    expect((await instA.del(`/accreditation/iqac/meetings/${draft.body.id}`, cur.version)).status).toBe(204);
    const audit = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'qa.iqac_actions' and entity_id = $1`, [a1.id])).rows[0].n);
    expect(audit).toBe(2);
  });
});
