import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  const fw = (body: Record<string, unknown>) => groupAdmin.post('/accreditation/frameworks', { groupId: w.groups.g1, unit: 'institution', ...body });
  ids.fw = (await fw({ code: `PV${w.suffix}`, name: 'NAAC Assessment and Accreditation', body: 'NAAC' })).body.id;
  ids.fwB = (await fw({ code: `PVB${w.suffix}`, name: 'B only', body: 'NAAC', institutionId: w.institutions.b })).body.id;
});
afterAll(() => t.close());

describe('peer-team visits', () => {
  it('plans a visit with its team and day-wise schedule, and fixes it once done', async () => {
    const body = { institutionId: w.institutions.a, frameworkId: ids.fw, title: 'NAAC cycle 3 peer team visit', startsOn: '2027-02-10', endsOn: '2027-02-11' };
    expect((await hod.post('/accreditation/visits', body)).status).toBe(403);
    expect((await instB.post('/accreditation/visits', body)).status).toBe(404);
    // The framework must be one the institution uses; the dates must be in order.
    expect((await instA.post('/accreditation/visits', { ...body, frameworkId: ids.fwB })).status).toBe(409);
    expect((await instA.post('/accreditation/visits', { ...body, endsOn: '2027-02-09' })).status).toBe(422);
    let v = await instA.post('/accreditation/visits', body);
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    expect(v.body).toMatchObject({ status: 'planned', frameworkName: 'NAAC Assessment and Accreditation', body: 'NAAC', members: [], sessions: [] });
    ids.visit = v.body.id;

    await instA.post(`/accreditation/visits/${ids.visit}/members`, { name: 'Prof R. Menon', role: 'member', affiliation: 'Professor, University of Kerala' });
    v = await instA.post(`/accreditation/visits/${ids.visit}/members`, { name: 'Dr S. Rao', role: 'chair', affiliation: 'Vice-Chancellor, XYZ University' });
    expect(v.body.members.map((m: { name: string }) => m.name)).toEqual(['Dr S. Rao', 'Prof R. Menon']);

    const s = (x: Record<string, unknown>) => instA.post(`/accreditation/visits/${ids.visit}/sessions`, x);
    expect((await s({ onDate: '2027-02-12', startsAt: '09:00', endsAt: '10:00', activity: 'Outside the visit' })).status).toBe(409);
    expect((await s({ onDate: '2027-02-10', startsAt: '10:00', endsAt: '09:00', activity: 'Backwards' })).status).toBe(422);
    expect((await s({ onDate: '2027-02-10', startsAt: '11:00', endsAt: '12:00', activity: 'Other department', departmentId: '00000000-0000-7000-8000-000000000000' })).status).toBe(409);
    await s({ onDate: '2027-02-10', startsAt: '11:00', endsAt: '12:30', activity: 'Department presentation', venue: 'Seminar hall', departmentId: w.departments.a, host: 'HOD' });
    await s({ onDate: '2027-02-10', startsAt: '12:00', endsAt: '13:00', activity: 'Meeting with alumni', venue: 'Board room' });
    v = await s({ onDate: '2027-02-10', startsAt: '09:30', endsAt: '10:30', activity: 'Presentation by the principal', venue: 'Auditorium', host: 'Principal' });
    expect(v.status, JSON.stringify(v.body)).toBe(201);
    expect(v.body.sessions.map((x: { startsAt: string }) => x.startsAt)).toEqual(['09:30', '11:00', '12:00']);
    expect(v.body.sessions[1]).toMatchObject({ departmentName: expect.any(String), endsAt: '12:30' });
    // Overlapping sessions are flagged, not refused (the team may split).
    expect(v.body.clashes.sort()).toEqual([v.body.sessions[1].id, v.body.sessions[2].id].sort());
    const late = v.body.sessions[2];
    const e = await instA.patch(`/accreditation/visits/sessions/${late.id}`, { startsAt: '12:30' }, late.version);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect(e.body.clashes).toEqual([]);
    expect((await instA.patch(`/accreditation/visits/sessions/${late.id}`, { endsAt: '12:00' }, late.version + 1)).status).toBe(422);
    // The dates cannot shrink past a session.
    expect((await instA.patch(`/accreditation/visits/${ids.visit}`, { startsOn: '2027-02-11' }, e.body.version)).status).toBe(409);

    expect((await hod.get(`/accreditation/visits/${ids.visit}`)).status).toBe(200);
    expect((await instB.get(`/accreditation/visits/${ids.visit}`)).status).toBe(404);
    const list = await instA.get(`/accreditation/visits?institutionId=${w.institutions.a}`);
    expect(list.body.data.find((x: { id: string }) => x.id === ids.visit)).toMatchObject({ members: 2, sessions: 3, status: 'planned' });

    const csv = await instA.get(`/accreditation/visits/${ids.visit}/schedule?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Presentation by the principal');
    expect(csv.text.indexOf('Presentation by the principal')).toBeLessThan(csv.text.indexOf('Meeting with alumni'));
    const pdf = await instA.get(`/accreditation/visits/${ids.visit}/schedule`);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    // Completing needs the outcome, and then nothing changes.
    expect((await instA.patch(`/accreditation/visits/${ids.visit}`, { status: 'completed' }, e.body.version)).status).toBe(422);
    const done = await instA.patch(`/accreditation/visits/${ids.visit}`, { status: 'completed', outcome: 'Grade A+ (CGPA 3.36); exit meeting held' }, e.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await instA.post(`/accreditation/visits/${ids.visit}/members`, { name: 'Late member', role: 'member' })).status).toBe(409);
    expect((await instA.patch(`/accreditation/visits/${ids.visit}`, { title: 'Renamed' }, done.body.version)).status).toBe(409);
    expect((await instA.del(`/accreditation/visits/${ids.visit}`, done.body.version)).status).toBe(409);
    const audit = await owner(async (c) => (await c.query(`select action from ops.audit_logs where entity_type = 'qa.peer_visits' and entity_id = $1 order by at`, [ids.visit])).rows);
    expect(audit.length).toBeGreaterThan(1);
  });

  it('deletes a planned visit with its team and schedule', async () => {
    const v = await instA.post('/accreditation/visits', { institutionId: w.institutions.a, frameworkId: ids.fw, title: 'Mock visit', startsOn: '2027-01-05', endsOn: '2027-01-05' });
    await instA.post(`/accreditation/visits/${v.body.id}/members`, { name: 'Dr Mock', role: 'chair' });
    const x = await instA.post(`/accreditation/visits/${v.body.id}/sessions`, { onDate: '2027-01-05', startsAt: '10:00', endsAt: '11:00', activity: 'Walk-through' });
    expect((await instA.del(`/accreditation/visits/${v.body.id}`, x.body.version)).status).toBe(204);
    expect((await instA.get(`/accreditation/visits/${v.body.id}`)).status).toBe(404);
  });
});
