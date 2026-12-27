import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inWords, rupeesInWords } from '../src/alumni/receipt-pdf';
import { NewslettersService } from '../src/alumni/newsletters.service';
import { Transport } from '../src/ntf/transport';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let accounts: Client;
const people: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Alumni-passphrase-2026';
const YEAR = new Date().getFullYear();

const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.alu.${w.suffix}@example.test`.toLowerCase();
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const inbox = async (c: Client, kind: string) => (await c.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === kind);
const mine = async (k: string) => {
  const r = await people[k].get('/me/alumni');
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.data[0];
};
const putMine = (k: string, id: string, version: number, body: object) =>
  people[k].agent.put(`/api/v1/me/alumni/${id}`).set('X-CSRF-Token', people[k].csrf).set('If-Match', `"${version}"`).send(body);
const profile = {
  email: null, mobile: null, city: 'Pune', country: 'India', occupation: 'employed', organisation: 'Infosys', designation: 'Engineer',
  linkedinUrl: null, achievements: null, contactConsent: false, directoryConsent: false,
};

async function signInWithInvite(userId: string, email: string, sent: number) {
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  return Client.signIn(t, { id: userId, email }, PASSWORD);
}

/**
 * College A, batch BSC-22 has finished: Asha and Bala use the student portal, Chitra never did.
 * Dev is still studying. An accounts officer records contributions; faculty have no alumni access.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const acc = await owner(async (c) => {
    const email = `accounts-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Anil Accounts', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('accounts_officer'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  accounts = await Client.signIn(t, acc);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University L') returning id`, [`UL${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RL', name: 'Regulation L' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2022-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'CS101', name: 'Programming', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BSC', name: 'BSc Computer Science' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2022', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2022, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BSC-22', name: 'BSc 2022', admissionYear: 2022 })).body.id;

  for (const [k, name, portal] of [['s1', 'Asha', true], ['s2', 'Bala', true], ['s3', 'Chitra', false], ['s4', 'Dev', false]] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2003-03-14', email: emailOf(k), mobile: '9876543210', consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: ids.batch, admittedOn: '2022-07-01' });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    ids[k] = e.body.id;
    ids[`no_${k}`] = e.body.enrolmentNo;
    if (portal) {
      const sent = t.mailer.outbox.length;
      const g = await instA.post(`/students/${s.body.id}/portal-access`);
      people[k] = await signInWithInvite(g.body.userId, emailOf(k), sent);
    }
  }
  await owner(async (c) => {
    await c.query(`update stu.enrolments set status = 'active' where id = any ($1::uuid[])`, [[ids.s1, ids.s2, ids.s3, ids.s4]]);
    await c.query(`update stu.enrolments set status = 'completed' where id = any ($1::uuid[])`, [[ids.s1, ids.s2, ids.s3]]);
  });
});
afterAll(() => t.close());

describe('conversion and alumni records', () => {
  it('converts completed enrolments, and gives graduates with an account the alumni portal', async () => {
    expect((await faculty.get(`/alumni/candidates?institutionId=${w.institutions.a}`)).status).toBe(403);
    const cands = await instA.get(`/alumni/candidates?institutionId=${w.institutions.a}&batchId=${ids.batch}`);
    expect(cands.status).toBe(200);
    expect(cands.body.data.map((c: { enrolmentNo: string }) => c.enrolmentNo).sort()).toEqual([ids.no_s1, ids.no_s2, ids.no_s3].sort());

    const notYet = await instA.post('/alumni/convert', { enrolmentIds: [ids.s1, ids.s4], graduationYear: YEAR });
    expect(notYet.status).toBe(409);
    expect(notYet.body.detail).toContain(`${ids.no_s4} is active`);
    expect((await instA.post('/alumni/convert', { enrolmentIds: [ids.s1], graduationYear: YEAR + 1 })).status).toBe(422);
    // Another institution's administrator cannot see these enrolments at all.
    expect((await instC.post('/alumni/convert', { enrolmentIds: [ids.s1], graduationYear: YEAR })).status).toBe(404);

    const done = await instA.post('/alumni/convert', { enrolmentIds: [ids.s1, ids.s2, ids.s3], graduationYear: YEAR });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body).toEqual({ converted: 3, portalAccess: 2 });
    expect(await owner(async (c) => (await c.query('select status from stu.enrolments where id = $1', [ids.s1])).rows[0].status)).toBe('alumni');
    expect((await instA.get(`/alumni/candidates?institutionId=${w.institutions.a}`)).body.data).toEqual([]);
    // Converting twice is refused: the enrolment is no longer completed.
    expect((await instA.post('/alumni/convert', { enrolmentIds: [ids.s1], graduationYear: YEAR })).status).toBe(409);

    const list = await instA.get(`/alumni?institutionId=${w.institutions.a}`);
    expect(list.body.data).toHaveLength(3);
    for (const a of list.body.data) ids[`alu_${a.enrolmentNo === ids.no_s1 ? 's1' : a.enrolmentNo === ids.no_s2 ? 's2' : 's3'}`] = a.id;
    const asha = list.body.data.find((a: { id: string }) => a.id === ids.alu_s1);
    expect(asha).toMatchObject({ name: 'Asha Rao', graduationYear: YEAR, email: emailOf('s1'), portalAccess: true, contactConsent: false });
    expect(list.body.data.find((a: { id: string }) => a.id === ids.alu_s3).portalAccess).toBe(false);

    const me = await mine('s1');
    expect(me).toMatchObject({ id: ids.alu_s1, name: 'Asha Rao', graduationYear: YEAR, enrolmentNo: ids.no_s1, events: [], contributions: [] });
  });

  it('keeps alumni inside their institution, and contact details with those who manage them', async () => {
    expect((await instC.get(`/alumni/${ids.alu_s1}`)).status).toBe(404);
    expect((await instC.get('/alumni')).body.data).toEqual([]);
    expect((await faculty.get('/alumni')).status).toBe(403);
    const seen = await accounts.get(`/alumni/${ids.alu_s1}`);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ name: 'Asha Rao', email: null, mobile: null });
    expect((await accounts.patch(`/alumni/${ids.alu_s1}`, { city: 'Mumbai' }, seen.body.version)).status).toBe(403);
    // Someone who is not an alumnus has no alumni portal.
    expect((await faculty.get('/me/alumni')).status).toBe(403);
  });

  it('lets only the alumnus give consent; staff can correct details and take consent away', async () => {
    const a = (await instA.get(`/alumni/${ids.alu_s1}`)).body;
    expect((await instA.patch(`/alumni/${ids.alu_s1}`, { contactConsent: true }, a.version)).status).toBe(422);
    // Even straight in the database, a staff session cannot switch consent on.
    const direct = await owner(async (c) => {
      try {
        await c.query(`update alu.alumni set contact_consent = true where id = $1`, [ids.alu_s1]);
        return 'changed';
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(direct).toMatch(/only the alumnus can give consent/);

    const me = await mine('s1');
    const r = await putMine('s1', me.id, me.version, { ...profile, email: 'asha.work@example.test', contactConsent: true, directoryConsent: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data[0]).toMatchObject({ city: 'Pune', organisation: 'Infosys', email: 'asha.work@example.test', contactConsent: true, directoryConsent: true });
    expect(r.body.data[0].consentUpdatedAt).toBeTruthy();
    // A stale version is refused.
    expect((await putMine('s1', me.id, me.version, profile)).status).toBe(412);
    // Bala cannot touch Asha's record.
    expect((await putMine('s2', me.id, me.version + 1, profile)).status).toBe(404);

    const staff = (await instA.get(`/alumni/${ids.alu_s1}`)).body;
    expect(staff).toMatchObject({ occupation: 'employed', contactConsent: true, directoryConsent: true });
    const off = await instA.patch(`/alumni/${ids.alu_s1}`, { directoryConsent: false, designation: 'Senior Engineer' }, staff.version);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ directoryConsent: false, contactConsent: true, designation: 'Senior Engineer' });
    // Asha lists herself again.
    const again = await mine('s1');
    expect((await putMine('s1', again.id, again.version, { ...profile, email: 'asha.work@example.test', designation: 'Senior Engineer', contactConsent: true, directoryConsent: true })).status).toBe(200);
  });

  it('shows the directory only to alumni who list themselves, and only those who chose to be listed', async () => {
    const bala = await mine('s2');
    const closed = await people.s2.get(`/me/alumni/${bala.id}/directory`);
    expect(closed.status).toBe(409);
    expect((await putMine('s2', bala.id, bala.version, { ...profile, occupation: 'higher_studies', organisation: null, directoryConsent: true })).status).toBe(200);
    const dir = await people.s2.get(`/me/alumni/${bala.id}/directory?q=infosys`);
    expect(dir.status).toBe(200);
    expect(dir.body.data).toEqual([expect.objectContaining({ name: 'Asha Rao', organisation: 'Infosys', designation: 'Senior Engineer', graduationYear: YEAR })]);
    expect(dir.body.data[0]).not.toHaveProperty('email');
    expect((await people.s2.get(`/me/alumni/${bala.id}/directory?q=nobody`)).body.data).toEqual([]);
    // Asha's own record id is not Bala's to use.
    expect((await people.s2.get(`/me/alumni/${ids.alu_s1}/directory`)).status).toBe(404);
  });

  it('invites an alumnus without an account, and can take the access away', async () => {
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/alumni/${ids.alu_s3}/access`);
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body.portalAccess).toBe(true);
    expect(t.mailer.outbox[sent]).toMatchObject({ to: emailOf('s3'), template: 'account_invite' });
    const userId = await owner(async (c) => (await c.query('select id from iam.users where email = $1', [emailOf('s3')])).rows[0].id);
    people.s3 = await signInWithInvite(userId, emailOf('s3'), sent);
    expect((await mine('s3')).name).toBe('Chitra Rao');
    // Chitra is an alumna only: no student portal.
    expect((await people.s3.get('/me/enrolments')).status).toBe(403);
    expect((await instA.post(`/alumni/${ids.alu_s3}/access`)).status).toBe(409);

    expect((await instA.post(`/alumni/${ids.alu_s3}/access/revoke`, { reason: 'no' })).status).toBe(422);
    const r = await instA.post(`/alumni/${ids.alu_s3}/access/revoke`, { reason: 'Asked to close the account' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.portalAccess).toBe(false);
    expect((await people.s3.get('/me/alumni')).status).toBe(401);
  });
});

describe('events', () => {
  it('announces an event to alumni who allow contact, and takes registrations within capacity', async () => {
    const base = {
      institutionId: w.institutions.a, title: 'Alumni meet', kind: 'reunion', startsAt: hours(48), endsAt: hours(52), registerUntil: hours(24),
      venue: 'Main auditorium', capacity: 3, maxGuests: 1, yearFrom: YEAR,
    };
    expect((await faculty.post('/alumni-events', base)).status).toBe(403);
    expect((await instA.post('/alumni-events', { ...base, venue: null })).status).toBe(422);
    expect((await instA.post('/alumni-events', { ...base, registerUntil: hours(60) })).status).toBe(422);
    const ev = await instA.post('/alumni-events', base);
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    ids.meet = ev.body.id;
    // A draft is not shown to alumni.
    expect((await mine('s1')).events).toEqual([]);

    const pub = await instA.postIf(`/alumni-events/${ids.meet}/publish`, ev.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(201);
    // Asha allows contact; Bala does not; Chitra has no access now.
    expect(pub.body.notified).toBe(1);
    expect(await inbox(people.s1, 'alumni.event')).toHaveLength(1);
    expect(await inbox(people.s2, 'alumni.event')).toHaveLength(0);
    // Who it is open to is fixed once announced.
    expect((await instA.patch(`/alumni-events/${ids.meet}`, { yearFrom: YEAR - 5 }, pub.body.event.version)).status).toBe(409);

    const reg = (k: string, guests: number) => people[k].post(`/me/alumni/${ids[`alu_${k}`]}/events/${ids.meet}/register`, { guests });
    expect((await reg('s1', 2)).status).toBe(422);
    const one = await reg('s1', 1);
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    expect(one.body.data[0].events[0]).toMatchObject({ id: ids.meet, placesLeft: 1, registration: { status: 'registered', guests: 1 } });
    const full = await reg('s2', 1);
    expect(full.status).toBe(409);
    expect(full.body.detail).toMatch(/not enough places/i);
    expect((await reg('s2', 0)).status).toBe(201);
    const detail = await instA.get(`/alumni-events/${ids.meet}`);
    expect(detail.body).toMatchObject({ registered: 2, headcount: 3 });
    expect((await instA.patch(`/alumni-events/${ids.meet}`, { capacity: 2 }, detail.body.version)).status).toBe(409);

    // Bala changes his mind before the event.
    expect((await people.s2.post(`/me/alumni/${ids.alu_s2}/events/${ids.meet}/cancel`)).status).toBe(201);
    expect((await instA.get(`/alumni-events/${ids.meet}`)).body.headcount).toBe(2);
    // Attendance waits for the event to start.
    expect((await instA.put(`/alumni-events/${ids.meet}/attendance`, { alumniIds: [ids.alu_s1] })).status).toBe(409);

    const cur = (await instA.get(`/alumni-events/${ids.meet}`)).body;
    expect((await instA.postIf(`/alumni-events/${ids.meet}/cancel`, cur.version, { reason: 'Auditorium unavailable' })).status).toBe(201);
    const told = await inbox(people.s1, 'alumni.event_cancelled');
    expect(told).toHaveLength(1);
    expect(told[0].body).toBe('Auditorium unavailable');
    expect(told[0].link).toBe('/portal/alumni');
    expect((await reg('s1', 0)).status).toBe(409);
    expect((await mine('s1')).events[0]).toMatchObject({ status: 'cancelled', cancelReason: 'Auditorium unavailable' });
  });

  it('records attendance once an event has started, then marks it held', async () => {
    const ev = await instA.post('/alumni-events', {
      institutionId: w.institutions.a, title: 'Career talk', kind: 'talk', startsAt: hours(-1), endsAt: hours(2), registerUntil: hours(1),
      onlineUrl: 'https://meet.example.test/talk',
    });
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    ids.talk = ev.body.id;
    // Bala does not allow contact, so he is not told, but he can still see and join it.
    expect((await instA.postIf(`/alumni-events/${ids.talk}/publish`, ev.body.version)).body.notified).toBe(1);
    for (const k of ['s1', 's2']) expect((await people[k].post(`/me/alumni/${ids[`alu_${k}`]}/events/${ids.talk}/register`, {})).status).toBe(201);
    // Too late to cancel once it has started.
    expect((await people.s2.post(`/me/alumni/${ids.alu_s2}/events/${ids.talk}/cancel`)).status).toBe(409);
    expect((await instA.put(`/alumni-events/${ids.talk}/attendance`, { alumniIds: [ids.alu_s3] })).status).toBe(409);
    const att = await instA.put(`/alumni-events/${ids.talk}/attendance`, { alumniIds: [ids.alu_s1] });
    expect(att.status, JSON.stringify(att.body)).toBe(200);
    expect(att.body.attended).toBe(1);
    expect(att.body.registrations.find((r: { alumniId: string }) => r.alumniId === ids.alu_s1)).toMatchObject({ status: 'attended', email: 'asha.work@example.test' });
    const done = await instA.postIf(`/alumni-events/${ids.talk}/complete`, att.body.version);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.status).toBe('completed');
    expect((await instA.patch(`/alumni-events/${ids.talk}`, { title: 'Changed' }, done.body.version)).status).toBe(409);
    expect((await instC.get(`/alumni-events/${ids.talk}`)).status).toBe(404);
  });
});

describe('contributions', () => {
  it('records contributions, numbers receipts, and keeps a received one final', async () => {
    const base = { alumniId: ids.alu_s1, kind: 'monetary', purpose: 'Scholarship fund', amount: 25000 };
    expect((await faculty.post('/alumni-contributions', base)).status).toBe(403);
    expect((await instA.post('/alumni-contributions', { ...base, kind: 'in_kind' })).status).toBe(422);
    expect((await instA.post('/alumni-contributions', { ...base, amount: null })).status).toBe(422);
    expect((await accounts.post('/alumni-contributions', { ...base, received: { receivedOn: '2999-01-01' } })).status).toBe(409);

    const c = await accounts.post('/alumni-contributions', { ...base, received: { receivedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), paymentMode: 'UPI', paymentRef: 'UTR123' } });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({ status: 'received', amount: 25000, paymentMode: 'UPI' });
    expect(c.body.receiptNo).toMatch(new RegExp(`-ALU-${YEAR}-00001$`));
    const told = await inbox(people.s1, 'alumni.receipt');
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(c.body.receiptNo);
    expect(told[0].body).toContain('Rs 25,000.00');
    expect((await accounts.patch(`/alumni-contributions/${c.body.id}`, { amount: 30000 }, c.body.version)).status).toBe(409);
    expect((await accounts.postIf(`/alumni-contributions/${c.body.id}/cancel`, c.body.version, { reason: 'Entered twice' })).status).toBe(409);

    const books = await accounts.post('/alumni-contributions', { alumniId: ids.alu_s2, kind: 'in_kind', purpose: 'Library', description: '40 reference books' });
    expect(books.status).toBe(201);
    expect(books.body.status).toBe('pledged');
    expect((await instC.get(`/alumni-contributions?institutionId=${w.institutions.a}`)).body.data).toEqual([]);
  });

  it('lets an alumnus pledge and withdraw a pledge; staff receive it', async () => {
    const p = await people.s1.post(`/me/alumni/${ids.alu_s1}/contributions`, { kind: 'monetary', purpose: 'Lab equipment', amount: 5000 });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const pledge = p.body.data[0].contributions.find((x: { purpose: string }) => x.purpose === 'Lab equipment');
    expect(pledge).toMatchObject({ status: 'pledged', pledgedBySelf: true });
    expect((await people.s1.post(`/me/alumni/${ids.alu_s1}/contributions/${pledge.id}/withdraw`)).status).toBe(201);
    expect((await people.s1.post(`/me/alumni/${ids.alu_s1}/contributions/${pledge.id}/withdraw`)).status).toBe(409);
    // Bala cannot withdraw Asha's pledge.
    const p2 = (await people.s1.post(`/me/alumni/${ids.alu_s1}/contributions`, { kind: 'service', purpose: 'Mentoring', description: 'Two sessions a term' })).body.data[0]
      .contributions.find((x: { purpose: string }) => x.purpose === 'Mentoring');
    expect((await people.s2.post(`/me/alumni/${ids.alu_s2}/contributions/${p2.id}/withdraw`)).status).toBe(404);

    const row = (await accounts.get(`/alumni-contributions?alumniId=${ids.alu_s1}&status=pledged`)).body.data[0];
    expect(row).toMatchObject({ id: p2.id, alumniName: 'Asha Rao' });
    const got = await accounts.postIf(`/alumni-contributions/${p2.id}/receive`, row.version, { receivedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) });
    expect(got.status, JSON.stringify(got.body)).toBe(201);
    expect(got.body.receiptNo).toMatch(new RegExp(`-ALU-${YEAR}-00002$`));
  });

  it('reports alumni outcomes, engagement and contributions', async () => {
    expect((await faculty.get(`/alumni/report?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instC.get(`/alumni/report?institutionId=${w.institutions.a}`)).status).toBe(404);
    const r = await instA.get(`/alumni/report?institutionId=${w.institutions.a}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.totals).toEqual({ alumni: 3, contactConsent: 1, directoryConsent: 2, selfUpdated: 2, outcomeKnown: 2 });
    expect(r.body.byYear).toEqual([{ graduationYear: YEAR, alumni: 3, working: 1, higherStudies: 1, unknown: 1 }]);
    expect(r.body.events).toEqual({ held: 1, completed: 1, registrations: 3, attended: 1 });
    expect(r.body.contributions).toEqual([{ year: YEAR, received: 2, amount: 25000, nonMonetary: 1, contributors: 1 }]);
    expect(r.body.pledged).toEqual({ pledges: 1, amount: 0 });
  });
});

describe('chapters', () => {
  it('keeps chapters by city that alumni join themselves, showing fellow members only if they are listed', async () => {
    const pune = { institutionId: w.institutions.a, name: 'Pune chapter', city: 'Pune', description: 'Meets on the first Saturday' };
    expect((await faculty.post('/alumni-chapters', pune)).status).toBe(403);
    const c = await instA.post('/alumni-chapters', pune);
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    ids.pune = c.body.id;
    expect((await instA.post('/alumni-chapters', { ...pune, name: 'PUNE Chapter' })).status).toBe(409);
    expect((await instC.get(`/alumni-chapters/${ids.pune}`)).status).toBe(404);
    const blr = await instA.post('/alumni-chapters', { institutionId: w.institutions.a, name: 'Bengaluru chapter', city: 'Bengaluru' });
    ids.blr = blr.body.id;
    expect((await instA.patch(`/alumni-chapters/${ids.blr}`, { active: false }, blr.body.version)).body.active).toBe(false);
    expect((await instA.get(`/alumni-chapters?institutionId=${w.institutions.a}`)).body.data.map((x: { name: string }) => x.name)).toEqual(['Pune chapter', 'Bengaluru chapter']);

    // Only active chapters are offered.
    expect((await mine('s1')).chapters).toEqual([expect.objectContaining({ name: 'Pune chapter', city: 'Pune', joined: false, members: 0, fellows: null })]);
    const join = (k: string, chapter: string, id = ids[`alu_${k}`]) => people[k].post(`/me/alumni/${id}/chapters/${chapter}/join`);
    expect((await join('s1', ids.pune)).status).toBe(201);
    expect((await join('s1', ids.pune)).status).toBe(201); // joining twice changes nothing
    expect((await join('s2', ids.blr)).status).toBe(404);
    expect((await join('s2', ids.pune, ids.alu_s1)).status).toBe(404);
    const both = await join('s2', ids.pune);
    expect(both.body.data[0].chapters[0]).toMatchObject({ joined: true, members: 2 });
    // Asha sees Bala, who is listed in the directory; neither sees contact details.
    const asha = (await mine('s1')).chapters[0];
    expect(asha.fellows).toEqual([{ name: 'Bala Rao', graduationYear: YEAR, organisation: null, designation: 'Engineer' }]);
    // Staff see every member.
    expect((await instA.get(`/alumni-chapters/${ids.pune}`)).body.memberList.map((m: { name: string }) => m.name)).toEqual(['Asha Rao', 'Bala Rao']);

    // A chapter event is announced to, shown to and open to the chapter's members only.
    const ev = {
      institutionId: w.institutions.a, title: 'Pune chapter dinner', kind: 'networking', startsAt: hours(72), endsAt: hours(75), registerUntil: hours(60),
      venue: 'Hotel Shreyas, Pune', chapterId: ids.pune,
    };
    const other = (await instC.post('/alumni-chapters', { institutionId: w.institutions.c, name: 'Nashik chapter', city: 'Nashik' })).body.id;
    expect((await instA.post('/alumni-events', { ...ev, chapterId: other })).status).toBe(422);
    const dinner = await instA.post('/alumni-events', ev);
    expect(dinner.status, JSON.stringify(dinner.body)).toBe(201);
    expect(dinner.body).toMatchObject({ chapterId: ids.pune, chapterName: 'Pune chapter' });
    const leave = (k: string) => people[k].post(`/me/alumni/${ids[`alu_${k}`]}/chapters/${ids.pune}/leave`);
    expect((await leave('s2')).status).toBe(201);
    expect((await leave('s2')).status).toBe(409);
    const before = (await inbox(people.s1, 'alumni.event')).length;
    const pub = await instA.postIf(`/alumni-events/${dinner.body.id}/publish`, dinner.body.version);
    expect(pub.body.notified).toBe(1);
    expect(await inbox(people.s1, 'alumni.event')).toHaveLength(before + 1);
    expect((await instA.patch(`/alumni-events/${dinner.body.id}`, { chapterId: null }, pub.body.event.version)).status).toBe(409);
    expect((await mine('s2')).events.map((e: { id: string }) => e.id)).not.toContain(dinner.body.id);
    expect((await people.s2.post(`/me/alumni/${ids.alu_s2}/events/${dinner.body.id}/register`, { guests: 0 })).status).toBe(404);
    const reg = await people.s1.post(`/me/alumni/${ids.alu_s1}/events/${dinner.body.id}/register`, { guests: 0 });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    expect(reg.body.data[0].events.find((e: { id: string }) => e.id === dinner.body.id).chapter).toBe('Pune chapter');

    const audited = await owner(async (c) => (await c.query(`select distinct entity_type from ops.audit_logs where entity_type like 'alu.chapter%'`)).rows.map((r) => r.entity_type));
    expect(audited.sort()).toEqual(['alu.chapter_members', 'alu.chapters']);
  });
});

describe('donation receipts', () => {
  const pdfText = async (c: Client, url: string) => {
    const r = await c.agent.get(`/api/v1${url}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    return { status: r.status, type: r.headers['content-type'], text: Buffer.isBuffer(r.body) ? r.body.toString('latin1') : '' };
  };

  it('writes amounts in words the Indian way', () => {
    expect(inWords(2512345)).toBe('twenty-five lakh twelve thousand three hundred forty-five');
    expect(inWords(110000000)).toBe('eleven crore');
    expect(rupeesInWords(25000.5)).toBe('Rupees twenty-five thousand and fifty paise only');
  });

  it('prints the trust’s 80G registration on receipts for money received while it was valid', async () => {
    const settings = { institutionId: w.institutions.a, legalName: 'Demo Education Trust', address: 'Shivajinagar, Pune 411005', pan: 'aaatd1234f',
      registrationNo: 'AAATD1234FF20214', registrationFrom: '2021-04-01', registrationUntil: '2099-03-31', signatory: 'Treasurer', note: 'Cash gifts above Rs 2,000 do not qualify for a deduction.' };
    expect((await faculty.get(`/alumni-receipt-settings?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instC.get(`/alumni-receipt-settings?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await accounts.put('/alumni-receipt-settings', { ...settings, pan: 'ABC' })).status).toBe(422);
    expect((await accounts.put('/alumni-receipt-settings', { ...settings, registrationUntil: '2020-01-01' })).status).toBe(422);
    const s = await accounts.put('/alumni-receipt-settings', settings);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body).toMatchObject({ version: 1, pan: 'AAATD1234F', registrationFrom: '2021-04-01' });
    expect((await accounts.put('/alumni-receipt-settings', settings)).status).toBe(428);

    const received = (await accounts.get(`/alumni-contributions?alumniId=${ids.alu_s1}&status=received`)).body.data;
    const money = received.find((c: { kind: string }) => c.kind === 'monetary');
    const time = received.find((c: { kind: string }) => c.kind === 'service');
    const r = await pdfText(accounts, `/alumni-contributions/${money.id}/receipt`);
    expect(r.status).toBe(200);
    expect(r.type).toBe('application/pdf');
    expect(r.text.startsWith('%PDF')).toBe(true);
    for (const s of ['Donation receipt', 'Demo Education Trust', money.receiptNo, 'AAATD1234F', 'AAATD1234FF20214', 'twenty-five', 'Treasurer', 'was received while the registration']) {
      expect(r.text).toContain(s);
    }
    expect((await pdfText(accounts, `/alumni-contributions/${time.id}/receipt`)).text).toContain('Acknowledgement of a contribution');
    const pledged = (await accounts.get(`/alumni-contributions?alumniId=${ids.alu_s2}&status=pledged`)).body.data[0];
    expect((await pdfText(accounts, `/alumni-contributions/${pledged.id}/receipt`)).status).toBe(404);
    expect((await pdfText(instC, `/alumni-contributions/${money.id}/receipt`)).status).toBe(404);
    expect((await pdfText(faculty, `/alumni-contributions/${money.id}/receipt`)).status).toBe(403);

    // Anyone shown the receipt checks it online with the code printed beside its QR code.
    const code = (await owner((c) => c.query('select verify_code from alu.contributions where id = $1', [money.id]))).rows[0].verify_code;
    expect(r.text).toContain(`check code ${code}`);
    const v = await request(t.http).get('/api/v1/public/verify').query({ number: money.receiptNo, code });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body).toMatchObject({ kind: 'donation receipt', number: money.receiptNo, institution: 'Demo Education Trust', cancelled: false, details: { Amount: expect.stringMatching(/^₹/) } });
    expect(v.body.title).toMatch(/^Donation receipt, /);

    // The alumnus downloads their own receipt, and only their own.
    expect((await pdfText(people.s1, `/me/alumni/${ids.alu_s1}/contributions/${money.id}/receipt`)).text).toContain(money.receiptNo);
    expect((await pdfText(people.s2, `/me/alumni/${ids.alu_s2}/contributions/${money.id}/receipt`)).status).toBe(404);
    expect((await pdfText(people.s2, `/me/alumni/${ids.alu_s1}/contributions/${money.id}/receipt`)).status).toBe(404);

    // Money received outside the registration's dates gets a receipt that claims nothing.
    const cur = (await accounts.get(`/alumni-receipt-settings?institutionId=${w.institutions.a}`)).body;
    const lapsed = await accounts.agent
      .put('/api/v1/alumni-receipt-settings')
      .set('X-CSRF-Token', accounts.csrf)
      .set('If-Match', `"${cur.version}"`)
      .send({ ...settings, registrationUntil: '2022-03-31' });
    expect(lapsed.status, JSON.stringify(lapsed.body)).toBe(200);
    const after = (await pdfText(accounts, `/alumni-contributions/${money.id}/receipt`)).text;
    expect(after).toContain('does not by itself support');
    expect(after).not.toContain('was received while the registration');
  });
});

describe('mentoring', () => {
  it('lets students ask alumni to mentor them, sharing emails only once the alumnus accepts', async () => {
    // Dev is still studying; he gets the student portal.
    const devStudent = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids.s4])).rows[0].student_id);
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${devStudent}/portal-access`);
    people.s4 = await signInWithInvite(g.body.userId, emailOf('s4'), sent);
    const dev = (path = '') => `/me/enrolments/${ids.s4}/mentoring${path}`;
    expect((await people.s4.get(dev())).body).toEqual({ mentors: [], mine: [] });

    const offer = (k: string, body: object) => people[k].put(`/me/alumni/${ids[`alu_${k}`]}/mentoring/offer`, body);
    expect((await offer('s1', { areas: 'x', capacity: 1 })).status).toBe(422);
    expect((await offer('s1', { areas: 'Software careers and interviews', about: 'Engineer at Infosys', capacity: 1 })).status).toBe(200);
    expect((await offer('s2', { areas: 'Higher studies abroad', capacity: 2 })).status).toBe(200);
    expect((await people.s2.put(`/me/alumni/${ids.alu_s1}/mentoring/offer`, { areas: 'Not mine', capacity: 1 })).status).toBe(404);

    const mentors = (await people.s4.get(dev())).body.mentors;
    expect(mentors.map((m: { name: string; areas: string; full: boolean }) => [m.name, m.areas, m.full])).toEqual([
      ['Asha Rao', 'Software careers and interviews', false],
      ['Bala Rao', 'Higher studies abroad', false],
    ]);
    expect(mentors[0]).not.toHaveProperty('email');
    const asha = mentors[0].offerId;
    const bala = mentors[1].offerId;

    expect((await people.s4.post(dev(), { offerId: asha, note: 'I want to prepare for campus interviews.' })).status).toBe(422);
    expect((await people.s4.post(dev(), { offerId: asha, note: 'Hi', consent: true })).status).toBe(422);
    const ask = await people.s4.post(dev(), { offerId: asha, note: 'I want to prepare for campus interviews.', consent: true });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    expect(ask.body.mine).toEqual([expect.objectContaining({ status: 'requested', mentor: 'Asha Rao', email: null })]);
    expect((await people.s4.post(dev(), { offerId: asha, note: 'Asking a second time, please.', consent: true })).status).toBe(409);
    expect(await inbox(people.s1, 'alumni.mentoring')).toEqual([expect.objectContaining({ title: 'A student asks you to mentor them', body: 'Dev Rao has asked you to be their mentor.' })]);

    const seen = (await people.s1.get(`/me/alumni/${ids.alu_s1}/mentoring`)).body;
    expect(seen.offer).toMatchObject({ capacity: 1, taken: 0, active: true });
    expect(seen.requests).toEqual([expect.objectContaining({ student: 'Dev Rao', batch: 'BSC-22', note: 'I want to prepare for campus interviews.', email: null })]);
    const reqId = seen.requests[0].id;

    // Staff see who is mentoring whom, but not what they wrote.
    expect((await faculty.get(`/alumni-mentorships?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instC.get(`/alumni-mentorships?institutionId=${w.institutions.a}`)).status).toBe(404);
    const staff = (await instA.get(`/alumni-mentorships?institutionId=${w.institutions.a}`)).body;
    expect(staff.activeOffers).toBe(2);
    expect(staff.data).toEqual([expect.objectContaining({ mentor: 'Asha Rao', student: 'Dev Rao', status: 'requested' })]);
    expect(staff.data[0]).not.toHaveProperty('note');

    expect((await people.s2.post(`/me/alumni/${ids.alu_s2}/mentoring/${reqId}/answer`, { accept: true })).status).toBe(404);
    const yes = await people.s1.post(`/me/alumni/${ids.alu_s1}/mentoring/${reqId}/answer`, { accept: true, reply: 'Happy to help. Write to me.' });
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect(yes.body.requests[0]).toMatchObject({ status: 'accepted', email: emailOf('s4') });
    expect((await people.s1.post(`/me/alumni/${ids.alu_s1}/mentoring/${reqId}/answer`, { accept: false })).status).toBe(409);
    const ashaEmail = (await instA.get(`/alumni/${ids.alu_s1}`)).body.email;
    const mine = (await people.s4.get(dev())).body;
    expect(mine.mine[0]).toMatchObject({ status: 'accepted', reply: 'Happy to help. Write to me.', email: ashaEmail });
    expect(mine.mentors[0].full).toBe(true);
    expect((await inbox(people.s4, 'alumni.mentoring'))[0]).toMatchObject({ title: 'Asha Rao will mentor you', body: 'Happy to help. Write to me.' });

    // Bala declines; Dev withdraws a second request; then ends the mentorship with Asha.
    const toBala = (await people.s4.post(dev(), { offerId: bala, note: 'Advice on a master’s abroad, please.', consent: true })).body.mine.find((m: { mentor: string }) => m.mentor === 'Bala Rao');
    const no = await people.s2.post(`/me/alumni/${ids.alu_s2}/mentoring/${toBala.id}/answer`, { accept: false, reply: 'Busy with exams this term.' });
    expect(no.body.requests[0].status).toBe('declined');
    const again = (await people.s4.post(dev(), { offerId: bala, note: 'Trying again next term, if possible.', consent: true })).body.mine.find(
      (m: { mentor: string; status: string }) => m.mentor === 'Bala Rao' && m.status === 'requested',
    );
    expect((await people.s4.post(dev(`/${again.id}/leave`))).body.mine.find((m: { id: string }) => m.id === again.id).status).toBe('withdrawn');
    const ended = await people.s4.post(dev(`/${reqId}/leave`));
    expect(ended.body.mine.find((m: { id: string }) => m.id === reqId)).toMatchObject({ status: 'ended', email: null });
    expect((await inbox(people.s1, 'alumni.mentoring')).map((n: { title: string }) => n.title)).toContain('A mentorship has ended');
    expect((await people.s1.post(`/me/alumni/${ids.alu_s1}/mentoring/${reqId}/end`)).status).toBe(409);

    // Another student's enrolment is not Dev's to use, and notes stay out of the audit trail.
    expect((await people.s4.get(`/me/enrolments/${ids.s1}/mentoring`)).status).toBe(404);
    const after = await owner(async (c) => (await c.query(`select after from ops.audit_logs where entity_type = 'alu.mentorships' and action = 'insert' limit 1`)).rows[0].after);
    expect(after).not.toHaveProperty('note');
  });
});

describe('newsletters', () => {
  it('emails a newsletter only to alumni who agreed to be contacted, with a link that withdraws that consent', async () => {
    const transport = t.app.get(Transport);
    const sender = t.app.get(NewslettersService);
    // Bala agrees to be contacted but keeps no email; Chitra never agreed; Asha agreed with her work email.
    const bala = await mine('s2');
    expect((await putMine('s2', bala.id, bala.version, { ...profile, email: null, contactConsent: true })).status).toBe(200);
    await owner((c) => c.query('update alu.alumni set email = null where id = $1', [ids.alu_s2]));

    const draft = { institutionId: w.institutions.a, subject: 'Campus news', body: 'The new library wing opens in March.', years: [YEAR] };
    expect((await faculty.post('/alumni-newsletters', draft)).status).toBe(403);
    expect((await instC.post('/alumni-newsletters', draft)).status).toBe(404);
    expect((await instA.post('/alumni-newsletters', { ...draft, chapterId: w.institutions.a })).status).toBe(422);
    const n = await instA.post('/alumni-newsletters', draft);
    expect(n.status, JSON.stringify(n.body)).toBe(201);
    expect(n.body).toMatchObject({ status: 'draft', years: [YEAR], audience: { reach: 1, noConsent: 1, noEmail: 1 } });
    const edited = await instA.patch(`/alumni-newsletters/${n.body.id}`, { ...draft, institutionId: undefined, subject: 'Campus news for March' }, n.body.version);
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await instA.get(`/alumni-newsletters/${n.body.id}`)).body.subject).toBe('Campus news for March');
    expect((await instC.get(`/alumni-newsletters/${n.body.id}`)).status).toBe(404);
    expect((await faculty.post(`/alumni-newsletters/${n.body.id}/send`)).status).toBe(403);

    const spare = await instA.post('/alumni-newsletters', { ...draft, subject: 'Spare draft' });
    expect((await instA.del(`/alumni-newsletters/${spare.body.id}`)).status).toBe(204);
    expect((await instA.get(`/alumni-newsletters/${spare.body.id}`)).status).toBe(404);

    const sent = await instA.post(`/alumni-newsletters/${n.body.id}/send`);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ status: 'sent', queued: 1, mails: { total: 1, queued: 1 } });
    expect((await instA.post(`/alumni-newsletters/${n.body.id}/send`)).status).toBe(409);
    expect((await instA.patch(`/alumni-newsletters/${n.body.id}`, { ...draft, institutionId: undefined }, sent.body.version)).status).toBe(409);
    expect((await instA.del(`/alumni-newsletters/${n.body.id}`)).status).toBe(409);

    transport.outbox.length = 0;
    expect(await sender.dispatch()).toEqual({ sent: 1, failed: 0 });
    const mail = transport.outbox.find((m) => m.to === 'asha.work@example.test');
    expect(mail?.subject).toMatch(/: Campus news for March$/);
    expect(mail?.body).toContain('Dear Asha Rao,');
    expect(mail?.body).toContain('The new library wing opens in March.');
    const token = /unsubscribe\?token=([0-9a-f]{48})/.exec(mail?.body ?? '')?.[1] as string;
    expect(mail?.headers?.['List-Unsubscribe']).toContain(token);
    expect(transport.outbox).toHaveLength(1);
    const after = (await instA.get(`/alumni-newsletters/${n.body.id}`)).body;
    expect(after.mails).toMatchObject({ total: 1, sent: 1 });
    expect(after.log).toEqual([expect.objectContaining({ name: 'Asha Rao', to: 'a***@example.test', status: 'sent' })]);
    const list = (await instA.get(`/alumni-newsletters?institutionId=${w.institutions.a}`)).body.data;
    expect(list[0]).toMatchObject({ subject: 'Campus news for March', status: 'sent' });

    // Consent is checked again just before an email leaves.
    const second = await instA.post('/alumni-newsletters', { ...draft, subject: 'Reunion dates', years: null });
    await instA.post(`/alumni-newsletters/${second.body.id}/send`);
    let asha = await mine('s1');
    await putMine('s1', asha.id, asha.version, { ...profile, email: asha.email, contactConsent: false, directoryConsent: asha.directoryConsent });
    transport.outbox.length = 0;
    await sender.dispatch();
    expect(transport.outbox).toHaveLength(0);
    expect((await instA.get(`/alumni-newsletters/${second.body.id}`)).body.log[0]).toMatchObject({ status: 'skipped', skipReason: 'no longer agrees to be contacted' });

    // She agrees again, then uses the link in the first email; it needs no sign-in.
    asha = await mine('s1');
    await putMine('s1', asha.id, asha.version, { ...profile, email: asha.email, contactConsent: true, directoryConsent: asha.directoryConsent });
    const anon = request(t.http);
    expect((await anon.post('/api/v1/public/alumni-unsubscribe').send({ token: 'nope' })).status).toBe(422);
    expect((await anon.post('/api/v1/public/alumni-unsubscribe').send({ token: 'a'.repeat(48) })).status).toBe(404);
    const out = await anon.post('/api/v1/public/alumni-unsubscribe').send({ token });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.institution).toBeTruthy();
    expect((await anon.post('/api/v1/public/alumni-unsubscribe').send({ token })).status).toBe(200);
    expect((await mine('s1')).contactConsent).toBe(false);
    expect((await instA.get(`/alumni-newsletters/${n.body.id}`)).body.mails.unsubscribed).toBe(1);

    const third = await instA.post('/alumni-newsletters', { ...draft, subject: 'Nobody left' });
    expect(third.body.audience.reach).toBe(0);
    expect((await instA.post(`/alumni-newsletters/${third.body.id}/send`)).status).toBe(409);

    const audit = await owner(async (c) => (await c.query(`select after from ops.audit_logs where entity_type = 'alu.newsletters' and action = 'insert' limit 1`)).rows[0].after);
    expect(audit).not.toHaveProperty('body');
  });
});
