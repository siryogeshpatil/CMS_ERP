import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verhoeffDigit } from '../src/stu/identity';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let asha: Client;
let ids: Record<string, string>;
let studentId: string;

const inbox = async (c: Client) => (await c.get('/me/notifications')).body.data as { kind: string; title: string; link: string }[];
const decide = (c: Client, r: { id: string; version: number }, body: Record<string, unknown>) => c.postIf(`/privacy-requests/${r.id}/decide`, r.version, body);
type Mine = { settings: { officerName: string; responseDays: number } | null; consents: unknown[]; requests: { id: string; kind: string; status: string; dueAt: string; canDownload: boolean; erased: string[] }[] };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  ids = await seedClass(t, w);
  const email = `asha.p.${w.suffix.toLowerCase()}@student.test`;
  studentId = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id;
    await c.query('update stu.students set email = $2, mobile = $3 where id = $1', [id, email, '9876511111']);
    return id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});

afterAll(() => t?.close());

const settings = () => ({ institutionId: w.institutions.a, officerName: 'Privacy Officer', officerEmail: 'privacy@college-a.test', responseDays: 30 });

describe('privacy contact', () => {
  it('students cannot ask until the institution names its privacy contact', async () => {
    const r = await asha.post(`/me/enrolments/${ids.Asha}/privacy-requests`, { kind: 'access', details: 'Please send me a copy of my data.' });
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/has not set up its privacy contact/);
  });

  it('administrators set the contact and the response deadline for their own institution', async () => {
    expect((await hod.put('/privacy-settings', settings())).status).toBe(403);
    expect((await instB.put('/privacy-settings', settings())).status).toBe(404);
    expect((await instA.put('/privacy-settings', { ...settings(), responseDays: 120 })).status).toBe(422);
    const r = await instA.put('/privacy-settings', settings());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ officerName: 'Privacy Officer', responseDays: 30, version: 1 });
    expect((await instA.put('/privacy-settings', settings())).status).toBe(409);
    const again = await instA.agent.put('/api/v1/privacy-settings').set('X-CSRF-Token', instA.csrf).set('If-Match', '"1"').send({ ...settings(), responseDays: 15 });
    expect(again.body.responseDays).toBe(15);
    expect((await instB.get(`/privacy-settings?institutionId=${w.institutions.a}`)).status).toBe(404);
  });
});

describe('data principal requests', () => {
  let access: { id: string; version: number };

  it('a student asks for a copy of their data, and the handlers are told', async () => {
    expect((await asha.post(`/me/enrolments/${ids.Asha}/privacy-requests`, { kind: 'access', details: 'short' })).status).toBe(422);
    const r = await asha.post(`/me/enrolments/${ids.Asha}/privacy-requests`, { kind: 'access', details: 'Please send me a copy of my data.' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const mine = r.body as Mine;
    expect(mine.settings?.officerName).toBe('Privacy Officer');
    expect(mine.consents.length).toBe(1);
    expect(mine.requests[0]).toMatchObject({ kind: 'access', status: 'open', canDownload: false });
    const days = (new Date(mine.requests[0].dueAt).getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(14.9);
    expect(days).toBeLessThan(15.1);
    expect((await asha.post(`/me/enrolments/${ids.Asha}/privacy-requests`, { kind: 'access', details: 'Asking again for the same.' })).status).toBe(409);
    expect((await inbox(instA)).find((n) => n.kind === 'privacy.request')).toMatchObject({ title: 'Privacy request: Copy of my personal data' });
    expect((await asha.get(`/me/privacy-requests/${mine.requests[0].id}/data`)).status).toBe(404);
  });

  it('only staff of that institution with the permission see and decide requests', async () => {
    expect((await hod.get(`/privacy-requests?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instB.get(`/privacy-requests?institutionId=${w.institutions.a}`)).status).toBe(404);
    const list = (await instA.get(`/privacy-requests?institutionId=${w.institutions.a}&status=open`)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'access', studentName: 'Asha Rao', overdue: false });
    expect((await instB.get(`/privacy-requests/${list[0].id}`)).status).toBe(404);
    const one = await instA.get(`/privacy-requests/${list[0].id}`);
    expect(one.body.canDecide).toBe(true);
    access = one.body;
    const data = (await instA.get(`/privacy-requests/${access.id}/data`)).body;
    expect(data.profile).toMatchObject({ firstName: 'Asha', mobile: '9876511111' });
    expect(data.enrolments.map((e: { batch: string }) => e.batch)).toEqual(['BCW-26']);
    expect(data.publishedResults).toHaveLength(1);
  });

  it('completing an access request lets the student download the copy', async () => {
    expect((await decide(instA, access, { status: 'completed', resolution: 'Copy ready.', erase: ['mobile'] })).status).toBe(422);
    expect((await decide(instA, { ...access, version: access.version + 1 }, { status: 'completed', resolution: 'Copy ready.' })).status).toBe(412);
    const r = await decide(instA, access, { status: 'completed', resolution: 'Your copy is ready to download in the portal.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'completed', decidedByName: 'instadmin-a', canDecide: false });
    expect((await decide(instA, r.body, { status: 'rejected', resolution: 'Changed my mind.' })).status).toBe(409);
    expect((await inbox(asha)).find((n) => n.kind === 'privacy.decision')).toMatchObject({ title: 'Copy of my personal data: completed', link: '/portal/privacy' });
    const file = await asha.agent.get(`/api/v1/me/privacy-requests/${access.id}/data`).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('my-personal-data.json');
    const copy = JSON.parse(file.body instanceof Buffer ? file.body.toString() : file.text);
    expect(copy.profile.firstName).toBe('Asha');
    expect(copy.privacyRequests[0]).toMatchObject({ kind: 'access', status: 'completed' });
  });

  it('erasure removes only the optional identifiers and contacts chosen, and is audited', async () => {
    const base = `9${String(Date.now() % 1e7).padStart(7, '0')}777`;
    const aadhaar = base + verhoeffDigit(base);
    expect((await instA.patch(`/students/${studentId}`, { aadhaar, abcId: '123456789012' }, (await instA.get(`/students/${studentId}`)).body.version)).status).toBe(200);
    expect((await instA.post(`/students/${studentId}/guardians`, { relation: 'Mother', name: 'Lata Rao', mobile: '9876522222', isPrimary: true })).status).toBe(201);
    const asked = await asha.post(`/me/enrolments/${ids.Asha}/privacy-requests`, { kind: 'erasure', details: 'Please remove my Aadhaar number and my mother’s phone.' });
    const id = (asked.body as Mine).requests.find((x) => x.kind === 'erasure')!.id;
    const r = (await instA.get(`/privacy-requests/${id}`)).body;
    expect((await decide(instA, r, { status: 'rejected', resolution: 'No.', erase: ['aadhaar'] })).status).toBe(422);
    const done = await decide(instA, r, {
      status: 'completed',
      resolution: 'Removed your Aadhaar number and your guardian’s contact details. Results and fee records are kept as the law requires.',
      erase: ['aadhaar', 'guardian_contacts'],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.erased).toEqual(['aadhaar', 'guardian_contacts']);
    const after = await owner(async (c) => ({
      s: (await c.query('select aadhaar_last4, aadhaar_hash, abc_id, mobile from stu.students where id = $1', [studentId])).rows[0],
      g: (await c.query('select name, mobile from stu.guardians where student_id = $1', [studentId])).rows,
      audit: (await c.query(`select reason from ops.audit_logs where entity_type = 'stu.students' and entity_id = $1 order by at desc limit 1`, [studentId])).rows[0],
    }));
    expect(after.s).toEqual({ aadhaar_last4: null, aadhaar_hash: null, abc_id: '123456789012', mobile: '9876511111' });
    expect(after.g).toEqual([{ name: 'Lata Rao', mobile: null }]);
    expect(after.audit.reason).toBe('Privacy request decided: completed');
  });
});

describe('requests from staff', () => {
  it('a member of staff asks from My HR, the officer sees who they are, and nothing is erased automatically', async () => {
    const faculty = await Client.signIn(t, w.users.facultyA);
    const staffId = await owner(async (c) =>
      (await c.query(
        `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
         values ($1, $2, $3, 'PRV-01', 'teaching', 'permanent', 'Assistant Professor', '2021-07-01') returning id`,
        [w.groups.g1, w.institutions.a, w.users.facultyA.id],
      )).rows[0].id as string,
    );
    await owner((c) =>
      c.query(`insert into hrm.qualifications (group_id, institution_id, staff_id, level, degree, awarded_by, year) values ($1, $2, $3, 'postgraduate', 'MCom', 'Pune University', 2015)`, [
        w.groups.g1, w.institutions.a, staffId,
      ]),
    );
    const mine = await faculty.get(`/me/hr/${staffId}/privacy`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body).toMatchObject({ settings: { officerName: 'Privacy Officer', responseDays: 15 }, requests: [] });
    // Someone else's staff record is not theirs to ask about.
    expect((await hod.get(`/me/hr/${staffId}/privacy`)).status).toBe(404);
    expect((await asha.post(`/me/hr/${staffId}/privacy-requests`, { kind: 'access', details: 'A copy of my staff data please.' })).status).toBe(404);

    const asked = await faculty.post(`/me/hr/${staffId}/privacy-requests`, { kind: 'access', details: 'Please send me a copy of the personal data you hold about me.' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const id = asked.body.requests[0].id as string;
    expect((await faculty.post(`/me/hr/${staffId}/privacy-requests`, { kind: 'access', details: 'Asking a second time for the same.' })).status).toBe(409);
    expect((await inbox(instA)).find((n) => n.link === `/privacy-requests/${id}`)?.title).toBe('Privacy request from staff: Copy of my personal data');

    const list = (await instA.get(`/privacy-requests?institutionId=${w.institutions.a}&status=open`)).body.data;
    expect(list.find((x: { id: string }) => x.id === id)).toMatchObject({ subject: 'staff', studentName: 'faculty-a', employeeCode: 'PRV-01', studentId: null });
    expect((await instB.get(`/privacy-requests/${id}`)).status).toBe(404);
    const preview = (await instA.get(`/privacy-requests/${id}/data`)).body;
    expect(preview.profile).toMatchObject({ employeeCode: 'PRV-01', designation: 'Assistant Professor' });
    expect(preview.qualifications).toEqual([expect.objectContaining({ degree: 'MCom', verified: false })]);

    const r = (await instA.get(`/privacy-requests/${id}`)).body;
    expect((await decide(instA, r, { status: 'completed', resolution: 'Your copy is ready in My HR.' })).status).toBe(200);
    expect((await inbox(faculty)).find((n) => n.kind === 'privacy.decision')).toMatchObject({ title: 'Copy of my personal data: completed', link: '/my-hr/privacy' });
    const file = await faculty.agent.get(`/api/v1/me/hr/privacy-requests/${id}/data`).buffer(true);
    expect(file.status).toBe(200);
    const copy = JSON.parse(file.body instanceof Buffer ? file.body.toString() : file.text);
    expect(copy).toMatchObject({ account: { name: 'faculty-a' }, profile: { employeeCode: 'PRV-01' }, privacyRequests: [{ kind: 'access', status: 'completed' }] });
    expect((await hod.agent.get(`/api/v1/me/hr/privacy-requests/${id}/data`)).status).toBe(404);
    expect((await asha.agent.get(`/api/v1/me/privacy-requests/${id}/data`)).status).toBe(404);

    // Erasure for staff is decided by hand: nothing is wiped by the system.
    const er = await faculty.post(`/me/hr/${staffId}/privacy-requests`, { kind: 'erasure', details: 'Please remove my old phone number from your records.' });
    const eid = er.body.requests.find((x: { kind: string }) => x.kind === 'erasure').id;
    const e = (await instA.get(`/privacy-requests/${eid}`)).body;
    expect((await decide(instA, e, { status: 'completed', resolution: 'Removed.', erase: ['mobile'] })).body.detail).toMatch(/Nothing is erased automatically for staff/);
    expect((await decide(instA, e, { status: 'completed', resolution: 'The old phone number was removed from your HR file by hand.' })).status).toBe(200);
  });
});

describe('breach register', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000).toISOString();
  const breach = () => ({
    institutionId: w.institutions.a,
    title: 'Marks list emailed to the wrong batch',
    description: 'A teacher emailed a spreadsheet of unit test marks to another batch.',
    discoveredAt: hoursAgo(96),
    dataCategories: ['names', 'enrolment numbers', 'marks'],
    affectedCount: 60,
    severity: 'medium',
  });

  it('records a breach and flags the 72-hour deadline to tell the Board', async () => {
    expect((await hod.post('/privacy-breaches', breach())).status).toBe(403);
    expect((await instB.post('/privacy-breaches', breach())).status).toBe(404);
    expect((await instA.post('/privacy-breaches', { ...breach(), discoveredAt: new Date(Date.now() + 86400000).toISOString() })).status).toBe(422);
    const r = await instA.post('/privacy-breaches', breach());
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'open', boardOverdue: true, recordedBy: 'instadmin-a' });
    expect(new Date(r.body.boardDueAt).getTime() - new Date(r.body.discoveredAt).getTime()).toBe(72 * 3600000);
    expect((await instB.get(`/privacy-breaches?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await instA.get(`/privacy-breaches?institutionId=${w.institutions.a}`)).body.data).toHaveLength(1);
  });

  it('is closed only once the Board was told and the actions are recorded, then stays closed', async () => {
    const b = (await instA.get(`/privacy-breaches?institutionId=${w.institutions.a}`)).body.data[0];
    const base = { ...breach(), discoveredAt: b.discoveredAt };
    delete (base as Record<string, unknown>).institutionId;
    expect((await instA.patch(`/privacy-breaches/${b.id}`, { ...base, status: 'closed' }, b.version)).status).toBe(422);
    const told = await instA.patch(
      `/privacy-breaches/${b.id}`,
      { ...base, status: 'closed', boardNotifiedAt: hoursAgo(80), principalsNotifiedAt: hoursAgo(80), actionsTaken: 'Recalled the email and told the students affected.' },
      b.version,
    );
    expect(told.status, JSON.stringify(told.body)).toBe(200);
    expect(told.body).toMatchObject({ status: 'closed', boardOverdue: false });
    expect((await instA.patch(`/privacy-breaches/${b.id}`, { ...base, status: 'open' }, told.body.version)).status).toBe(409);
  });
});
