import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let groupAdmin: Client;
let instB: Client;
let faculty: Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  const s = await instA.post('/staff', {
    institutionId: w.institutions.a, email: w.users.facultyA.email, employeeCode: 'SB-001', departmentId: w.departments.a, category: 'teaching',
    employment: 'probation', designation: 'Assistant Professor', joinedOn: '2020-06-15', approvalRef: 'UNI/APP/2020/77',
  });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  ids.staff = s.body.id;
});
afterAll(() => t.close());

describe('service books', () => {
  it('keeps dated service entries that another person attests, and corrects attested ones by a new entry', async () => {
    const url = `/staff/${ids.staff}/service-book`;
    const entry = { kind: 'confirmation', effectiveOn: '2022-06-15', orderRef: 'EST/CONF/2022/12', orderDate: '2022-06-10', particulars: 'Confirmed as Assistant Professor after probation' };
    expect((await faculty.post(url, entry)).status).toBe(403);
    expect((await instB.post(url, entry)).status).toBe(404);
    expect((await instA.post(url, { ...entry, effectiveOn: '2019-01-01' })).status).toBe(409);
    expect((await instA.post(url, { ...entry, kind: 'correction' })).status).toBe(422);
    let b = await instA.post(url, entry);
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    b = await instA.post(url, { kind: 'increment', effectiveOn: '2023-07-01', particulars: 'Annual increment, pay level 10 stage 2' });
    expect(b.body.timeline.map((e: { title: string }) => e.title)).toEqual(['Joined', 'Confirmation', 'Increment']);
    expect(b.body.timeline[0]).toMatchObject({ effectiveOn: '2020-06-15', orderRef: 'UNI/APP/2020/77', particulars: 'Joined as Assistant Professor' });
    const [conf, inc] = b.body.entries;
    expect(conf).toMatchObject({ attestedAt: null, writtenByMe: true, writtenBy: expect.any(String) });

    // The writer cannot attest their own entry; someone else can, and then it is fixed.
    expect((await instA.postIf(`/service-entries/${conf.id}/attest`, conf.version)).status).toBe(409);
    b = await groupAdmin.postIf(`/service-entries/${conf.id}/attest`, conf.version);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const attested = b.body.entries.find((e: { id: string }) => e.id === conf.id);
    expect(attested).toMatchObject({ attestedBy: expect.any(String), writtenByMe: false });
    expect((await instA.patch(`/service-entries/${conf.id}`, { particulars: 'Changed' }, attested.version)).status).toBe(409);
    expect((await instA.del(`/service-entries/${conf.id}`, attested.version)).status).toBe(409);
    // An unattested entry can still be edited or removed.
    expect((await instA.patch(`/service-entries/${inc.id}`, { particulars: 'Annual increment, pay level 10 stage 3' }, inc.version)).status).toBe(200);
    // Only attested entries take corrections, and only from the same book.
    expect((await instA.post(url, { kind: 'correction', correctsId: inc.id, effectiveOn: '2022-06-15', particulars: 'Wrong' })).status).toBe(409);
    b = await instA.post(url, { kind: 'correction', correctsId: conf.id, effectiveOn: '2022-06-15', orderRef: 'EST/CONF/2022/12A', particulars: 'Order number of the confirmation is EST/CONF/2022/12A' });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(b.body.entries.find((e: { kind: string }) => e.kind === 'correction')).toMatchObject({ correctsId: conf.id });

    // Nobody keeps their own book: HR staff cannot write entries for themselves.
    const self = await instA.post('/staff', { institutionId: w.institutions.a, email: w.users.instAdminA.email, employeeCode: 'SB-002', category: 'non_teaching', employment: 'permanent', designation: 'Registrar', joinedOn: '2018-01-01' });
    expect(self.status, JSON.stringify(self.body)).toBe(201);
    expect((await instA.post(`/staff/${self.body.id}/service-book`, { kind: 'award', effectiveOn: '2020-01-01', particulars: 'Best administrator' })).status).toBe(403);
    expect((await instA.get(`/staff/${self.body.id}/service-book`)).body.canManage).toBe(false);

    const audit = await owner(async (c) => (await c.query(`select action from ops.audit_logs where entity_type = 'hrm.service_entries' and entity_id = $1 order by at`, [conf.id])).rows);
    expect(audit.map((r: { action: string }) => r.action)).toEqual(['insert', 'update']);
  });

  it('shows the staff member their own book, and downloads it', async () => {
    const mine = await faculty.get(`/me/service-book/${ids.staff}`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.canManage).toBe(false);
    expect(mine.body.entries.length).toBe(3);
    expect((await faculty.get(`/staff/${ids.staff}/service-book`)).status).toBe(403);
    expect((await instB.get(`/me/service-book/${ids.staff}`)).status).toBe(404);

    const csv = await faculty.get(`/me/service-book/${ids.staff}?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Confirmed as Assistant Professor after probation');
    expect(csv.text).toContain('EST/CONF/2022/12 dated 2022-06-10');
    expect(csv.text).toContain('Not attested');
    const pdf = await instA.get(`/staff/${ids.staff}/service-book?format=pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const xlsx = await instA.get(`/staff/${ids.staff}/service-book?format=xlsx`);
    expect(xlsx.status).toBe(200);
  });
});
