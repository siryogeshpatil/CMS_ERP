import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUrl, Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let officer: Client;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.plc.${w.suffix}@example.test`.toLowerCase();
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const inbox = async (c: Client, kind: string) => (await c.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === kind);
const mine = async (k: string) => {
  const r = await students[k].get(`/me/enrolments/${ids[k]}/placements`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body;
};
const driveOf = async (k: string, driveId: string) => (await mine(k)).drives.find((d: { id: string }) => d.id === driveId);

/**
 * College A, final-year batch BSC-23 with three students on the portal:
 * Asha (CGPA 8.2, no backlogs, 85% and 78% at school), Bala (CGPA 6.1, 2 backlogs) and
 * Chitra (no published result yet). BSC-24 is a junior batch. A placement officer runs drives.
 */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const po = await owner(async (c) => {
    const email = `placement-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Pooja Placement', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('placement_officer'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  officer = await Client.signIn(t, po);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University P') returning id`, [`UP${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RP', name: 'Regulation P' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2023-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'CS101', name: 'Programming', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BSC', name: 'BSc Computer Science' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2023', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 6, durationValue: 3, durationUnit: 'years', appliesFromBatch: 2023, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BSC-23', name: 'BSc 2023', admissionYear: 2023 })).body.id;
  ids.junior = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BSC-24', name: 'BSc 2024', admissionYear: 2024 })).body.id;
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-P', startDate: '2026-06-01', endDate: '2027-05-31' })).body.id;

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala'], ['s3', 'Chitra']] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Nair', gender: 'female', dateOfBirth: '2004-03-14', email: emailOf(k), mobile: '9876543210', consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: ids.batch, admittedOn: '2023-07-01' });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    ids[k] = e.body.id;
    ids[`student_${k}`] = s.body.id;
    ids[`no_${k}`] = e.body.enrolmentNo;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
  // School marks and a published semester result (the exams tests cover how results are made).
  await owner(async (c) => {
    for (const [k, sec, hsc] of [['s1', 85, 78], ['s2', 70, 65]] as const) {
      for (const [level, pct] of [['secondary', sec], ['higher_secondary', hsc]] as const) {
        await c.query(
          `insert into stu.education_history (group_id, student_id, level, qualification, board_or_university, year_of_passing, marks_obtained, marks_max)
           values ($1, $2, $3, $4, 'State Board', 2021, $5, 100)`,
          [w.groups.g1, ids[`student_${k}`], level, level === 'secondary' ? 'SSC' : 'HSC', pct],
        );
      }
    }
    const run = (
      await c.query(
        `insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id, revision, computed_at) values ($1, $2, $3, 4, $4, 1, now()) returning id`,
        [w.groups.g1, w.institutions.a, ids.batch, ids.year],
      )
    ).rows[0].id;
    for (const [k, cgpa, backlogs] of [['s1', 8.2, 0], ['s2', 6.1, 2]] as const) {
      await c.query(
        `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, sgpa, cgpa, credits_attempted, credits_earned, backlogs, subjects)
         values ($1, $2, $3, $4, 'pass', $5, $5, 20, 20, $6, '[]')`,
        [w.groups.g1, w.institutions.a, run, ids[k], cgpa, backlogs],
      );
    }
    await c.query(`update exm.result_runs set status = 'published', published_at = now() where id = $1`, [run]);
  });
});
afterAll(() => t.close());

const drive = (c: Client, b: Record<string, unknown>) =>
  c.post('/placement-drives', {
    institutionId: w.institutions.a, employerId: ids.infy, kind: 'placement', title: 'Systems Engineer', applyFrom: hours(-1), applyUntil: hours(72),
    rounds: ['Aptitude test', 'Technical interview'], batchIds: [ids.batch], ...b,
  });

describe('employers and drives', () => {
  it('keeps employers per institution, behind the placement permissions', async () => {
    const emp = (c: Client, b: Record<string, unknown>) => c.post('/placement-employers', { institutionId: w.institutions.a, ...b });
    expect((await emp(faculty, { name: 'Nope Ltd' })).status).toBe(403);
    const infy = await emp(officer, { name: 'Infosys', sector: 'IT services', website: 'https://www.infosys.com', contactName: 'R. Iyer', contactEmail: 'campus@infosys.example' });
    expect(infy.status, JSON.stringify(infy.body)).toBe(201);
    ids.infy = infy.body.id;
    expect((await emp(officer, { name: 'INFOSYS' })).status).toBe(409);
    ids.tcs = (await emp(officer, { name: 'Tata Consultancy Services' })).body.id;
    ids.startup = (await emp(officer, { name: 'Kisan Tech' })).body.id;
    const edited = await officer.patch(`/placement-employers/${ids.infy}`, { contactPhone: '+91 80 2852 0261' }, infy.body.version);
    expect(edited.body).toMatchObject({ contactPhone: '+91 80 2852 0261', sector: 'IT services', contactName: 'R. Iyer' });
    expect((await instC.get('/placement-employers')).body.data).toEqual([]);
    expect((await faculty.get('/placement-employers')).status).toBe(403);
  });

  it('checks a drive, shows who is eligible and why not, and tells eligible students when it opens', async () => {
    expect((await drive(officer, { rounds: ['HR', 'hr'] })).status).toBe(422);
    expect((await drive(officer, { applyUntil: hours(-2) })).status).toBe(422);
    const cBatch = await owner(async (c) => (await c.query('select id from acad.batches where institution_id <> $1 limit 1', [w.institutions.a])).rows[0]?.id);
    if (cBatch) expect((await drive(officer, { batchIds: [cBatch] })).status).toBe(409);

    const d = await drive(officer, { minCgpa: 7, maxBacklogs: 0, minSecondaryPct: 60, minHigherSecondaryPct: 60, payMin: 360000, payMax: 450000, location: 'Pune' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body).toMatchObject({ status: 'draft', employer: 'Infosys', batchCodes: ['BSC-23'], funnel: [{ round: 1, name: 'Aptitude test' }, { round: 2, name: 'Technical interview' }] });
    ids.d1 = d.body.id;
    expect((await mine('s1')).drives.find((x: { id: string }) => x.id === ids.d1)).toBeUndefined(); // drafts are not shown

    const el = (await officer.get(`/placement-drives/${ids.d1}/eligible`)).body;
    expect(el).toMatchObject({ eligible: 1, total: 3 });
    const byName = Object.fromEntries(el.data.map((r: { studentName: string }) => [r.studentName, r]));
    expect(byName['Asha Nair']).toMatchObject({ eligible: true, reasons: [] });
    expect(byName['Bala Nair'].reasons).toEqual(['Needs a CGPA of 7.00; yours is 6.10', 'Allows at most 0 backlogs; you have 2']);
    expect(byName['Chitra Nair'].reasons).toEqual([
      'Needs a CGPA of 7.00; you have no published result yet', 'Needs 60.00% in Class 10; not on record', 'Needs 60.00% in Class 12; not on record',
    ]);

    const pub = await officer.postIf(`/placement-drives/${ids.d1}/publish`, d.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body).toMatchObject({ notified: 1, drive: { status: 'open' } });
    expect(await inbox(students.s1, 'placement.drive')).toEqual([expect.objectContaining({ title: 'Infosys: Systems Engineer', link: '/portal/placements' })]);
    expect(await inbox(students.s2, 'placement.drive')).toEqual([]);
    // The rules students applied under stay fixed; the description and closing time may change.
    expect((await officer.patch(`/placement-drives/${ids.d1}`, { minCgpa: 6 }, pub.body.drive.version)).status).toBe(409);
    const ok = await officer.patch(`/placement-drives/${ids.d1}`, { description: 'Bring two copies of your resume' }, pub.body.drive.version);
    expect(ok.body).toMatchObject({ description: 'Bring two copies of your resume', minCgpa: 7 });
    expect((await officer.del(`/placement-drives/${ids.d1}`, ok.body.version)).status).toBe(409);
  });
});

describe('applying', () => {
  it('lets eligible students apply once, with their consent, and tells others why they cannot', async () => {
    const seen = await driveOf('s1', ids.d1);
    expect(seen).toMatchObject({ canApply: true, employer: 'Infosys', eligibility: { eligible: true, cgpa: 8.2, secondaryPct: 85 }, application: null });
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/placements/drives/${ids.d1}/apply`, { consent: false })).status).toBe(422);
    const a = await students.s1.post(`/me/enrolments/${ids.s1}/placements/drives/${ids.d1}/apply`, { consent: true });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.drives.find((x: { id: string }) => x.id === ids.d1).application).toMatchObject({ status: 'applied', clearedRounds: 0 });
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/placements/drives/${ids.d1}/apply`, { consent: true })).status).toBe(409);
    const no = await students.s2.post(`/me/enrolments/${ids.s2}/placements/drives/${ids.d1}/apply`, { consent: true });
    expect(no.status).toBe(409);
    expect(no.body.detail).toMatch(/^You are not eligible: Needs a CGPA of 7\.00/);
    expect((await students.s2.post(`/me/enrolments/${ids.s1}/placements/drives/${ids.d1}/apply`, { consent: true })).status).toBe(404);
    expect((await driveOf('s2', ids.d1)).eligibility.eligible).toBe(false);
  });

  it('gives the office and the employer only placement fields, with the student consent recorded', async () => {
    const list = (await officer.get(`/placement-drives/${ids.d1}/applicants`)).body.data;
    expect(list).toEqual([
      expect.objectContaining({ studentName: 'Asha Nair', email: emailOf('s1'), mobile: '9876543210', programme: 'BSC 2023', batchCode: 'BSC-23', cgpa: 8.2, backlogs: 0, secondaryPct: 85, higherSecondaryPct: 78 }),
    ]);
    expect(Object.keys(list[0])).not.toContain('dateOfBirth');
    const consentText = await owner(async (c) => (await c.query('select consent_text from plc.applications where drive_id = $1', [ids.d1])).rows[0].consent_text);
    expect(consentText).toMatch(/share my name, enrolment number, programme, email, mobile, CGPA, backlogs and Class 10 and 12 percentages with Infosys/);
    const csv = await officer.get(`/placement-drives/${ids.d1}/applicants.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/Systems-Engineer-applicants\.csv/);
    const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : csv.text;
    expect(text).toContain('"Enrolment no.","Name","Email","Mobile"');
    expect(text).toContain('"Asha Nair"');
    expect((await instC.get(`/placement-drives/${ids.d1}/applicants`)).status).toBe(404);
    expect((await faculty.get(`/placement-drives/${ids.d1}/applicants`)).status).toBe(403);
  });
});

describe('interview slots', () => {
  it('books applicants waiting for a round into slots, keeps to capacity and never double-books a student', async () => {
    const d = await drive(officer, { employerId: ids.tcs, kind: 'internship', title: 'Graduate Trainee', rounds: ['Group discussion', 'Interview'] });
    ids.d3 = d.body.id;
    await officer.postIf(`/placement-drives/${ids.d3}/publish`, d.body.version);
    for (const k of ['s1', 's2', 's3']) {
      const a = await students[k].post(`/me/enrolments/${ids[k]}/placements/drives/${ids.d3}/apply`, { consent: true });
      expect(a.status, JSON.stringify(a.body)).toBe(201);
    }
    const apps = Object.fromEntries(
      (await officer.get(`/placement-drives/${ids.d3}/applicants`)).body.data.map((a: { studentName: string; id: string }) => [a.studentName.split(' ')[0], a.id]),
    );

    const slot = (b: Record<string, unknown>, c = officer, driveId = ids.d3) =>
      c.post(`/placement-drives/${driveId}/slots`, { roundNo: 1, startsAt: hours(48), minutes: 60, venue: 'Seminar hall', capacity: 2, ...b });
    expect((await slot({}, faculty)).status).toBe(403);
    expect((await slot({}, instC)).status).toBe(404);
    expect((await slot({ roundNo: 3 })).status).toBe(422);
    expect((await slot({ startsAt: hours(-1) })).status).toBe(422);
    expect((await slot({ minutes: 2 })).status).toBe(422);
    const a = await slot({});
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    await slot({ startsAt: hours(50), minutes: 30, venue: 'Room 12' });
    const all = (await slot({ roundNo: 2, startsAt: hours(72), venue: 'Online: the link comes by email', capacity: 5 })).body.data;
    expect(all.map((x: { round: string; venue: string }) => [x.round, x.venue])).toEqual([
      ['Group discussion', 'Seminar hall'], ['Group discussion', 'Room 12'], ['Interview', 'Online: the link comes by email'],
    ]);
    const [hall, room, online] = all.map((x: { id: string }) => x.id);

    const book = (slotId: string, names: string[], c = officer) => c.post(`/placement-slots/${slotId}/bookings`, { applicationIds: names.map((n) => apps[n]) });
    expect((await book(hall, ['Asha'], faculty)).status).toBe(403);
    expect((await book(hall, ['Asha'], instC)).status).toBe(404);
    const b1 = await book(hall, ['Asha', 'Bala']);
    expect(b1.status, JSON.stringify(b1.body)).toBe(200);
    expect(b1.body.booked).toBe(2);
    const full = await book(hall, ['Chitra']);
    expect(full.status).toBe(409);
    expect(full.body.detail).toBe('This slot takes 2 students');
    expect((await book(room, ['Chitra'])).status).toBe(200);
    // Booking again for the same round moves the student.
    const moved = await book(room, ['Bala']);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.data.map((x: { booked: { studentName: string }[] }) => x.booked.map((s) => s.studentName))).toEqual([['Asha Nair'], ['Bala Nair', 'Chitra Nair'], []]);
    // Only applicants waiting for the slot's round.
    const early = await book(online, ['Asha']);
    expect(early.status).toBe(409);
    expect(early.body.detail).toBe('An applicant is not waiting for Interview');
    // Not two interviews at once, even in different drives.
    const clashSlot = (await slot({ startsAt: hours(48.5), venue: 'Room 3' }, officer, ids.d1)).body.data[0].id;
    const clash = await officer.post(`/placement-slots/${clashSlot}/bookings`, { applicationIds: [(await officer.get(`/placement-drives/${ids.d1}/applicants`)).body.data[0].id] });
    expect(clash.status).toBe(409);
    expect(clash.body.detail).toBe(`${ids.no_s1} already has an interview at that time`);
    expect((await officer.del(`/placement-slots/${clashSlot}`)).status).toBe(200);

    const told = await inbox(students.s1, 'placement.interview');
    expect(told).toEqual([expect.objectContaining({ title: 'Interview: Graduate Trainee, Group discussion', link: '/portal/placements' })]);
    expect(told[0].body).toMatch(/ at Seminar hall \(60 minutes\)$/);
    expect(await inbox(students.s2, 'placement.interview')).toHaveLength(2);
    expect((await driveOf('s1', ids.d3)).application.interviews).toEqual([
      expect.objectContaining({ round: 'Group discussion', venue: 'Seminar hall', minutes: 60, startsAt: expect.any(String) }),
    ]);
    expect((await driveOf('s2', ids.d3)).application.interviews).toEqual([expect.objectContaining({ venue: 'Room 12' })]);

    // A slot with students in it cannot be deleted; cancelling tells the student.
    expect((await officer.del(`/placement-slots/${hall}`)).status).toBe(409);
    expect((await faculty.del(`/placement-applications/${apps.Asha}/interviews/1`)).status).toBe(403);
    expect((await officer.del(`/placement-applications/${apps.Asha}/interviews/1`)).status).toBe(200);
    expect((await officer.del(`/placement-applications/${apps.Asha}/interviews/1`)).status).toBe(404);
    expect((await inbox(students.s1, 'placement.interview')).map((n: { title: string }) => n.title)).toContain('Interview cancelled: Graduate Trainee, Group discussion');
    expect((await driveOf('s1', ids.d3)).application.interviews).toEqual([]);
    const gone = await officer.del(`/placement-slots/${hall}`);
    expect(gone.status).toBe(200);
    expect(gone.body.data).toHaveLength(2);
    expect((await instC.get(`/placement-drives/${ids.d3}/slots`)).status).toBe(404);

    // The slots and bookings are in the audit trail, and are written only through the API.
    const audited = await owner(async (c) => (await c.query(`select distinct entity_type from ops.audit_logs where entity_type like 'plc.interview%'`)).rows.map((r) => r.entity_type));
    expect(audited.sort()).toEqual(['plc.interview_bookings', 'plc.interview_slots']);
  });
});

describe('selection', () => {
  it('records rounds in order after applications close, then selects, offers and lets the student accept', async () => {
    const applicant = (await officer.get(`/placement-drives/${ids.d1}/applicants`)).body.data[0];
    ids.app1 = applicant.id;
    const r1 = { results: [{ applicationId: ids.app1, outcome: 'cleared' }] };
    expect((await officer.post(`/placement-drives/${ids.d1}/rounds/1`, r1)).status).toBe(409); // still open
    let d = (await officer.get(`/placement-drives/${ids.d1}`)).body;
    d = (await officer.postIf(`/placement-drives/${ids.d1}/close`, d.version)).body;
    expect(d.status).toBe('closed');
    expect((await officer.post(`/placement-drives/${ids.d1}/rounds/2`, r1)).status).toBe(409); // round 1 first
    expect((await officer.post(`/placement-drives/${ids.d1}/rounds/3`, r1)).status).toBe(422);
    expect((await faculty.post(`/placement-drives/${ids.d1}/rounds/1`, r1)).status).toBe(403);
    const round1 = await officer.post(`/placement-drives/${ids.d1}/rounds/1`, r1);
    expect(round1.status, JSON.stringify(round1.body)).toBe(200);
    expect(round1.body.drive.funnel[0]).toMatchObject({ taken: 1, cleared: 1 });
    expect((await officer.post(`/placement-drives/${ids.d1}/rounds/1`, r1)).status).toBe(409); // once only
    expect((await officer.postIf(`/placement-drives/${ids.d1}/complete`, round1.body.drive.version)).status).toBe(409); // someone is waiting
    const round2 = await officer.post(`/placement-drives/${ids.d1}/rounds/2`, { results: [{ applicationId: ids.app1, outcome: 'cleared', note: 'Strong in Java' }] });
    expect(round2.body.applicants[0]).toMatchObject({ status: 'selected', clearedRounds: 2 });
    const told = await inbox(students.s1, 'placement.round');
    expect(told.map((n: { body: string }) => n.body)).toEqual(expect.arrayContaining(['You cleared this round; next: Technical interview', 'You have been selected']));

    const offer = await officer.post(`/placement-applications/${ids.app1}/offer`, { role: 'Systems Engineer', pay: 400000, location: 'Pune', joiningDate: '2027-07-15', respondBy: '2027-01-15' });
    expect(offer.status, JSON.stringify(offer.body)).toBe(201);
    ids.offer1 = offer.body.offerId;
    expect((await officer.post(`/placement-applications/${ids.app1}/offer`, { role: 'Again', pay: 1 })).status).toBe(409);
    expect((await inbox(students.s1, 'placement.offer'))[0]).toMatchObject({ title: 'Offer: Systems Engineer' });
    const portal = await driveOf('s1', ids.d1);
    expect(portal.application).toMatchObject({ status: 'selected', results: [{ round: 'Aptitude test', outcome: 'cleared' }, { round: 'Technical interview', outcome: 'cleared' }] });
    expect(portal.application.offer).toMatchObject({ role: 'Systems Engineer', pay: 400000, status: 'offered' });
    const acc = await students.s1.post(`/me/enrolments/${ids.s1}/placements/offers/${ids.offer1}/respond`, { accept: true });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/placements/offers/${ids.offer1}/respond`, { accept: false })).status).toBe(409);
    const done = (await officer.get(`/placement-drives/${ids.d1}`)).body;
    expect((await officer.postIf(`/placement-drives/${ids.d1}/complete`, done.version)).body).toMatchObject({ status: 'completed', selected: 1, accepted: 1 });
  });

  it('applies the one-offer policy, except for drives open to placed students', async () => {
    const s = await officer.put('/placements/settings', { institutionId: w.institutions.a, maxAcceptedOffers: 1 });
    expect(s.body).toMatchObject({ maxAcceptedOffers: 1 });
    const d2 = await drive(officer, { employerId: ids.tcs, title: 'Assistant System Engineer', rounds: ['Interview'] });
    await officer.postIf(`/placement-drives/${d2.body.id}/publish`, d2.body.version);
    expect((await driveOf('s1', d2.body.id)).eligibility.reasons).toEqual(['You have already accepted a placement offer; this drive is not open to placed students']);
    const dream = await drive(officer, { employerId: ids.tcs, title: 'Digital Engineer', rounds: ['Interview'], openToPlaced: true });
    await officer.postIf(`/placement-drives/${dream.body.id}/publish`, dream.body.version);
    expect((await driveOf('s1', dream.body.id)).eligibility.eligible).toBe(true);
    ids.dream = dream.body.id;
    // Withdrawing is possible before the first round only.
    const a = await students.s1.post(`/me/enrolments/${ids.s1}/placements/drives/${ids.dream}/apply`, { consent: true });
    const appId = a.body.drives.find((x: { id: string }) => x.id === ids.dream).application.id;
    const wd = await students.s1.post(`/me/enrolments/${ids.s1}/placements/applications/${appId}/withdraw`);
    expect(wd.body.drives.find((x: { id: string }) => x.id === ids.dream).application.status).toBe('withdrawn');
    // Cancelling a drive closes its applications and tells applicants.
    await students.s3.post(`/me/enrolments/${ids.s3}/placements/drives/${d2.body.id}/apply`, { consent: true });
    const fresh = (await officer.get(`/placement-drives/${d2.body.id}`)).body;
    expect((await officer.postIf(`/placement-drives/${d2.body.id}/cancel`, fresh.version, { reason: 'no' })).status).toBe(422);
    const cancelled = await officer.postIf(`/placement-drives/${d2.body.id}/cancel`, fresh.version, { reason: 'The company postponed hiring' });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', cancelReason: 'The company postponed hiring' });
    expect((await driveOf('s3', d2.body.id)).application.status).toBe('rejected');
    expect(await inbox(students.s3, 'placement.cancelled')).toHaveLength(1);
  });
});

describe('internships', () => {
  it('turns an accepted internship offer into an internship, and records ones students found themselves', async () => {
    const d = await drive(officer, { employerId: ids.startup, kind: 'internship', title: 'Summer intern', rounds: ['Interview'], batchIds: [ids.batch], payMin: 10000 });
    await officer.postIf(`/placement-drives/${d.body.id}/publish`, d.body.version);
    // Internships do not count towards the one-offer rule.
    expect((await driveOf('s1', d.body.id)).eligibility.eligible).toBe(true);
    await students.s1.post(`/me/enrolments/${ids.s1}/placements/drives/${d.body.id}/apply`, { consent: true });
    await officer.postIf(`/placement-drives/${d.body.id}/close`, (await officer.get(`/placement-drives/${d.body.id}`)).body.version);
    const app = (await officer.get(`/placement-drives/${d.body.id}/applicants`)).body.data[0];
    await officer.post(`/placement-drives/${d.body.id}/rounds/1`, { results: [{ applicationId: app.id, outcome: 'cleared' }] });
    expect((await officer.post(`/placement-applications/${app.id}/offer`, { role: 'Data intern', pay: 12000 })).status).toBe(422);
    const o = await officer.post(`/placement-applications/${app.id}/offer`, { role: 'Data intern', pay: 12000, joiningDate: '2027-05-01', endDate: '2027-06-30' });
    const offered = (await officer.get(`/placement-drives/${d.body.id}/applicants`)).body.data[0];
    expect((await officer.postIf(`/placement-offers/${o.body.offerId}/decide`, offered.offerVersion, { status: 'accepted', note: 'ok' })).status).toBe(422);
    const acc = await officer.postIf(`/placement-offers/${o.body.offerId}/decide`, offered.offerVersion, { status: 'accepted', note: 'Accepted by email on 19 Dec' });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const list = (await officer.get(`/placement-internships?institutionId=${w.institutions.a}`)).body.data;
    expect(list).toEqual([expect.objectContaining({ studentName: 'Asha Nair', organisation: 'Kisan Tech', role: 'Data intern', stipend: 12000, status: 'ongoing', startDate: '2027-05-01' })]);
    expect((await mine('s1')).internships).toEqual([expect.objectContaining({ organisation: 'Kisan Tech', status: 'ongoing' })]);

    expect((await officer.post('/placement-internships', { institutionId: w.institutions.a, enrolmentNo: 'NOPE-1', organisation: 'X Corp', role: 'Intern', startDate: '2027-01-01', endDate: '2027-02-01' })).status).toBe(422);
    const own = await officer.post('/placement-internships', {
      institutionId: w.institutions.a, enrolmentNo: ids.no_s2, organisation: 'District Agriculture Office', role: 'Field survey intern', startDate: '2026-11-01', endDate: '2026-12-15', mentorName: 'Dr. Patil',
    });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const done = await officer.patch(`/placement-internships/${own.body.id}`, { status: 'completed', outcomeNote: 'Certificate received' }, own.body.version);
    expect(done.body).toMatchObject({ status: 'completed', outcomeNote: 'Certificate received', mentorName: 'Dr. Patil', stipend: 0 });
    expect((await instC.get('/placement-internships')).body.data).toEqual([]);
  });
});

describe('statistics and safeguards', () => {
  it('reports placement by batch and employer, with CTC figures and internships', async () => {
    const r = await officer.get(`/placements/report?institutionId=${w.institutions.a}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.summary).toMatchObject({ students: 3, placed: 1, placedPct: 33.3, acceptedOffers: 1, highest: 400000, median: 400000 });
    expect(r.body.byBatch.find((b: { code: string }) => b.code === 'BSC-23')).toMatchObject({ students: 3, applied: 2, placed: 1 });
    expect(r.body.byEmployer.find((e: { name: string }) => e.name === 'Infosys')).toMatchObject({ drives: 1, offers: 1, accepted: 1, highestCtc: 400000 });
    expect(r.body.internships).toMatchObject({ total: 2, ongoing: 1, completed: 1 });
    expect((await faculty.get(`/placements/report?institutionId=${w.institutions.a}`)).status).toBe(403);
    const hod = await Client.signIn(t, w.users.hodA);
    expect((await hod.get(`/placements/report?institutionId=${w.institutions.a}`)).status).toBe(200);
  });

  it('lets no one change applications, round results or offers by going around the API', async () => {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query(`update plc.applications set status = 'selected'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update plc.offers set pay = 1`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`delete from plc.round_results`)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
    await expect(owner((o) => o.query(`update plc.round_results set outcome = 'not_cleared'`))).rejects.toMatchObject({ code: '42501' });
    const audited = await owner(async (o) =>
      (await o.query(`select distinct entity_type from ops.audit_logs where entity_type like 'plc.%' and group_id = $1 order by 1`, [w.groups.g1])).rows.map((r) => r.entity_type),
    );
    expect(audited).toEqual(expect.arrayContaining(['plc.applications', 'plc.drives', 'plc.employers', 'plc.internships', 'plc.offers', 'plc.round_results', 'plc.settings']));
  });
});

describe('resumes', () => {
  it('keeps a student’s resumes, sends the chosen one with an application, and shows it only through the application', async () => {
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
    const base = `/me/enrolments/${ids.s3}/placements`;
    const upload = (c: Client, body: Buffer, label: string, name = 'resume.pdf', enrolment = ids.s3) =>
      c.agent
        .post(`/api/v1/me/enrolments/${enrolment}/placements/resumes`)
        .set('X-CSRF-Token', c.csrf)
        .set('Content-Type', 'application/octet-stream')
        .set('X-File-Name', encodeURIComponent(name))
        .set('X-Resume-Label', encodeURIComponent(label))
        .send(body);
    const chitra = students.s3;
    expect((await chitra.get(`${base}/resumes`)).body).toEqual({ resumes: [], applications: {} });
    expect((await upload(chitra, Buffer.from('just some words'), 'Plain text')).status).toBe(422);
    expect((await upload(chitra, PDF, 'x')).status).toBe(422);
    expect((await upload(students.s1, PDF, 'Not mine')).status).toBe(404);
    const up = await upload(chitra, PDF, 'Software roles', 'Chitra Nair CV.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.resumes).toEqual([expect.objectContaining({ label: 'Software roles', name: 'Chitra Nair CV.pdf', kind: 'pdf' })]);
    const cv = up.body.resumes[0].id;
    await upload(chitra, PDF, 'Second');
    await upload(chitra, PDF, 'Third');
    expect((await upload(chitra, PDF, 'Fourth')).status).toBe(409);
    const third = (await chitra.get(`${base}/resumes`)).body.resumes.find((r: { label: string }) => r.label === 'Third').id;
    expect((await chitra.del(`${base}/resumes/${third}`)).status).toBe(200);
    expect((await chitra.get(`${base}/resumes/${cv}/file`)).body.toString()).toContain('%PDF');
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/placements/resumes/${cv}/file`)).status).toBe(404);

    const d = await drive(officer, { kind: 'internship', title: 'Summer intern', rounds: ['Interview'] });
    expect((await officer.postIf(`/placement-drives/${d.body.id}/publish`, d.body.version)).status).toBe(200);
    // Someone else's resume cannot go with Chitra's application.
    const asha = (await upload(students.s1, PDF, 'Asha CV', 'asha.pdf', ids.s1)).body.resumes[0].id;
    expect((await chitra.post(`${base}/drives/${d.body.id}/apply`, { consent: true, resumeId: asha })).status).toBe(404);
    const applied = await chitra.post(`${base}/drives/${d.body.id}/apply`, { consent: true, resumeId: cv });
    expect(applied.status, JSON.stringify(applied.body)).toBe(201);
    const appId = applied.body.drives.find((x: { id: string }) => x.id === d.body.id).application.id;
    expect((await chitra.get(`${base}/resumes`)).body.applications[appId]).toEqual({ resumeId: cv, label: 'Software roles' });
    const consentText = await owner(async (c) => (await c.query('select consent_text from plc.applications where id = $1', [appId])).rows[0].consent_text);
    expect(consentText).toContain('percentages and my resume with');

    const list = (await officer.get(`/placement-drives/${d.body.id}/applicants`)).body.data;
    expect(list.find((x: { id: string }) => x.id === appId).resume).toEqual({ label: 'Software roles', name: 'Chitra Nair CV.pdf', kind: 'pdf' });
    const file = await officer.get(`/placement-applications/${appId}/resume`);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('Chitra%20Nair%20CV.pdf');
    expect((await faculty.get(`/placement-applications/${appId}/resume`)).status).toBe(403);
    expect((await instC.get(`/placement-applications/${appId}/resume`)).status).toBe(404);

    // Removing the resume keeps it with the application; she can change or drop it while waiting.
    expect((await chitra.del(`${base}/resumes/${cv}`)).status).toBe(200);
    expect((await officer.get(`/placement-applications/${appId}/resume`)).status).toBe(200);
    const second = (await chitra.get(`${base}/resumes`)).body.resumes.find((r: { label: string }) => r.label === 'Second').id;
    expect((await chitra.put(`${base}/applications/${appId}/resume`, { resumeId: second })).status).toBe(422);
    expect((await chitra.put(`${base}/applications/${appId}/resume`, { resumeId: cv, consent: true })).status).toBe(404);
    expect((await chitra.put(`${base}/applications/${appId}/resume`, { resumeId: second, consent: true })).body.applications[appId].label).toBe('Second');
    expect((await chitra.put(`${base}/applications/${appId}/resume`, { resumeId: null })).body.applications[appId]).toBeUndefined();
    expect((await officer.get(`/placement-applications/${appId}/resume`)).status).toBe(404);
  });
});

describe('offer letters', () => {
  it('lets the office attach and replace an offer letter, tells the student, and lets only them download it', async () => {
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
    const send = (c: Client, offer: string, body: Buffer, name: string) =>
      c.agent
        .post(`/api/v1/placement-offers/${offer}/letter`)
        .set('X-CSRF-Token', c.csrf)
        .set('Content-Type', 'application/octet-stream')
        .set('X-File-Name', encodeURIComponent(name))
        .send(body);
    const asha = `/me/enrolments/${ids.s1}/placements`;
    expect((await students.s1.get(`${asha}/offer-letters`)).body).toEqual({ data: {} });
    expect((await students.s1.get(`${asha}/offers/${ids.offer1}/letter`)).status).toBe(404);
    expect((await send(faculty, ids.offer1, PDF, 'offer.pdf')).status).toBe(403);
    expect((await send(instC, ids.offer1, PDF, 'offer.pdf')).status).toBe(404);
    expect((await send(officer, ids.offer1, Buffer.from('hello'), 'offer.txt')).status).toBe(422);
    const first = await send(officer, ids.offer1, PDF, 'Infosys offer.pdf');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.applicants.find((a: { offerId: string }) => a.offerId === ids.offer1).offerLetter).toMatchObject({ name: 'Infosys offer.pdf' });
    expect((await inbox(students.s1, 'placement.offer')).map((n: { title: string }) => n.title)).toContain('Your offer letter is ready');

    expect((await send(officer, ids.offer1, PDF, 'Infosys offer revised.pdf')).status).toBe(200);
    expect((await inbox(students.s1, 'placement.offer')).map((n: { title: string }) => n.title)).toContain('Your offer letter was updated');
    expect((await students.s1.get(`${asha}/offer-letters`)).body.data[ids.offer1]).toMatchObject({ name: 'Infosys offer revised.pdf' });
    const mine = await students.s1.get(`${asha}/offers/${ids.offer1}/letter`);
    expect(mine.status).toBe(200);
    expect(mine.headers['content-disposition']).toContain('Infosys%20offer%20revised.pdf');
    expect((await officer.get(`/placement-offers/${ids.offer1}/letter`)).status).toBe(200);
    expect((await instC.get(`/placement-offers/${ids.offer1}/letter`)).status).toBe(404);
    // Another student cannot reach it, even through their own enrolment.
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/placements/offers/${ids.offer1}/letter`)).status).toBe(404);
    expect((await students.s2.get(`${asha}/offers/${ids.offer1}/letter`)).status).toBe(404);
    const history = await owner(async (c) => (await c.query('select count(*)::int as n, count(*) filter (where replaced_at is null)::int as current from plc.offer_letters where offer_id = $1', [ids.offer1])).rows[0]);
    expect(history).toEqual({ n: 2, current: 1 });
  });
});

describe('pre-placement talks and training', () => {
  const session = (c: Client, b: Record<string, unknown>) =>
    c.post('/placement-sessions', {
      institutionId: w.institutions.a, kind: 'talk', employerId: ids.infy, title: 'Life at Infosys', startsAt: hours(48), endsAt: hours(50),
      venue: 'Seminar hall', batchIds: [ids.batch], ...b,
    });
  const asha = () => `/me/enrolments/${ids.s1}/placement-sessions`;
  const mineOf = async (k: string) => (await students[k].get(`/me/enrolments/${ids[k]}/placement-sessions`)).body.data;

  it('schedules a talk for chosen batches, tells their students, and keeps to its places', async () => {
    expect((await session(faculty, {})).status).toBe(403);
    expect((await session(officer, { venue: null })).status).toBe(422);
    expect((await session(officer, { kind: 'training' })).status).toBe(422);
    expect((await session(officer, { endsAt: hours(47) })).status).toBe(422);
    expect((await session(officer, { onlineUrl: 'http://meet.example.test/x' })).status).toBe(422);
    expect((await session(officer, { employerId: ids.infy, batchIds: [crypto.randomUUID()] })).status).toBe(422);

    const talk = await session(officer, { capacity: 2, description: 'Roles, training and pay.' });
    expect(talk.status, JSON.stringify(talk.body)).toBe(201);
    expect(talk.body).toMatchObject({ status: 'draft', employer: 'Infosys', batchCodes: ['BSC-23'], registered: 0 });
    ids.talk = talk.body.id;
    expect(await mineOf('s1')).toEqual([]);
    expect((await students.s1.post(`${asha()}/${ids.talk}/register`)).status).toBe(404);
    // A junior-batch session stays out of their list.
    const junior = await session(officer, { kind: 'training', employerId: null, title: 'Aptitude practice', batchIds: [ids.junior], venue: null, onlineUrl: 'https://meet.example.test/apt' });
    expect(junior.status).toBe(201);
    expect((await officer.postIf(`/placement-sessions/${junior.body.id}/publish`, junior.body.version)).status).toBe(200);

    const pub = await officer.postIf(`/placement-sessions/${ids.talk}/publish`, talk.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.notified).toBe(3);
    expect((await inbox(students.s2, 'placement.session')).map((n: { title: string }) => n.title)).toContain('Pre-placement talk: Life at Infosys');
    expect((await officer.patch(`/placement-sessions/${ids.talk}`, { startsAt: hours(24) }, pub.body.session.version)).status).toBe(409);
    expect((await instC.get(`/placement-sessions/${ids.talk}`)).status).toBe(404);
    expect((await instC.get('/placement-sessions')).body.data).toEqual([]);

    const list = await mineOf('s1');
    expect(list.map((s: { title: string }) => s.title)).toEqual(['Life at Infosys']);
    expect(list[0]).toMatchObject({ employer: 'Infosys', placesLeft: 2, canRegister: true, registered: false });
    expect((await students.s1.post(`${asha()}/${ids.talk}/register`)).body.data[0]).toMatchObject({ registered: true, placesLeft: 1 });
    expect((await students.s1.post(`${asha()}/${ids.talk}/register`)).status).toBe(200);
    expect((await students.s2.post(`/me/enrolments/${ids.s2}/placement-sessions/${ids.talk}/register`)).status).toBe(200);
    const full = await students.s3.post(`/me/enrolments/${ids.s3}/placement-sessions/${ids.talk}/register`);
    expect(full.status).toBe(409);
    expect(full.body.detail).toContain('full');
    // Someone else's enrolment, or a session for another batch, is out of reach.
    expect((await students.s2.post(`${asha()}/${ids.talk}/cancel`)).status).toBe(404);
    expect((await students.s1.post(`${asha()}/${junior.body.id}/register`)).status).toBe(404);

    expect((await students.s2.post(`/me/enrolments/${ids.s2}/placement-sessions/${ids.talk}/cancel`)).body.data[0]).toMatchObject({ registered: false });
    expect((await students.s3.post(`/me/enrolments/${ids.s3}/placement-sessions/${ids.talk}/register`)).status).toBe(200);
    const d = await officer.get(`/placement-sessions/${ids.talk}`);
    expect(d.body.registrations.map((r: { studentName: string }) => r.studentName)).toEqual(expect.arrayContaining(['Asha Nair', 'Chitra Nair']));
    expect(d.body.registered).toBe(2);
    expect((await officer.patch(`/placement-sessions/${ids.talk}`, { capacity: 1 }, d.body.version)).status).toBe(422);
  });

  it('marks attendance once it starts, and tells registered students when one is cancelled', async () => {
    const early = await officer.post(`/placement-sessions/${ids.talk}/attendance`, { marks: [{ enrolmentId: ids.s1, attended: true }] });
    expect(early.status).toBe(409);
    await owner(async (c) => {
      await c.query('begin');
      await c.query('alter table plc.sessions disable trigger check_session');
      await c.query(`update plc.sessions set starts_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' where id = $1`, [ids.talk]);
      await c.query('alter table plc.sessions enable trigger check_session');
      await c.query('commit');
    });
    expect((await students.s3.post(`/me/enrolments/${ids.s3}/placement-sessions/${ids.talk}/cancel`)).status).toBe(409);
    expect((await officer.post(`/placement-sessions/${ids.talk}/attendance`, { marks: [{ enrolmentId: ids.s2, attended: true }] })).status).toBe(422);
    const marked = await officer.post(`/placement-sessions/${ids.talk}/attendance`, {
      marks: [{ enrolmentId: ids.s1, attended: true }, { enrolmentId: ids.s3, attended: false }],
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    expect(marked.body.attended).toBe(1);
    expect((await mineOf('s1'))[0]).toMatchObject({ attended: true, canRegister: false });

    const later = await session(officer, { title: 'Campus connect', capacity: null });
    const p = await officer.postIf(`/placement-sessions/${later.body.id}/publish`, later.body.version);
    await students.s2.post(`/me/enrolments/${ids.s2}/placement-sessions/${later.body.id}/register`);
    expect((await officer.postIf(`/placement-sessions/${later.body.id}/cancel`, p.body.session.version, { reason: 'Hall unavailable' })).status).toBe(200);
    const s2 = await inbox(students.s2, 'placement.session');
    expect(s2.map((n: { title: string }) => n.title)).toContain('Cancelled: Campus connect');
    expect((await inbox(students.s1, 'placement.session')).map((n: { title: string }) => n.title)).not.toContain('Cancelled: Campus connect');
    expect((await mineOf('s2')).find((s: { id: string }) => s.id === later.body.id)).toMatchObject({ status: 'cancelled', cancelReason: 'Hall unavailable', canRegister: false });
    expect((await officer.del(`/placement-sessions/${later.body.id}`, (await officer.get(`/placement-sessions/${later.body.id}`)).body.version)).status).toBe(409);

    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query(`update plc.session_registrations set attended = true`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update plc.sessions set status = 'published'`)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
  });
  it('counts talks and training attended towards a drive that needs them, and keeps the rule once published', async () => {
    expect((await drive(officer, { kind: 'internship', title: 'Summer analyst', minSessionsAttended: 0 })).status).toBe(422);
    const d = await drive(officer, { kind: 'internship', title: 'Summer analyst', minSessionsAttended: 1 });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body.minSessionsAttended).toBe(1);
    const byName = Object.fromEntries((await officer.get(`/placement-drives/${d.body.id}/eligible`)).body.data.map((r: { studentName: string }) => [r.studentName, r]));
    expect(byName['Asha Nair']).toMatchObject({ eligible: true });
    expect(byName['Chitra Nair'].reasons).toEqual(['Needs 1 talk or training session attended; you have attended 0']);
    expect(byName['Bala Nair'].reasons).toEqual(['Needs 1 talk or training session attended; you have attended 0']);
    const pub = await officer.postIf(`/placement-drives/${d.body.id}/publish`, d.body.version);
    expect(pub.body.notified).toBe(1);
    const seen = (await mine('s3')).drives.find((x: { id: string }) => x.id === d.body.id);
    expect(seen.rules.minSessionsAttended).toBe(1);
    expect(seen.eligibility).toMatchObject({ eligible: false, sessionsAttended: 0 });
    expect((await students.s3.post(`/me/enrolments/${ids.s3}/placements/drives/${d.body.id}/apply`, { consent: true })).status).toBe(409);
    expect((await officer.patch(`/placement-drives/${d.body.id}`, { minSessionsAttended: 2 }, pub.body.drive.version)).status).toBe(409);
  });

  it('counts only the kinds of session a drive chooses', async () => {
    // Kinds go with a number of sessions, each kind once.
    expect((await drive(officer, { kind: 'internship', title: 'Kinds alone', sessionKinds: ['training'] })).status).toBe(422);
    expect((await drive(officer, { kind: 'internship', title: 'Twice', minSessionsAttended: 1, sessionKinds: ['training', 'training'] })).status).toBe(422);
    expect((await drive(officer, { kind: 'internship', title: 'Unknown', minSessionsAttended: 1, sessionKinds: ['webinar'] })).status).toBe(422);

    // Asha attended a pre-placement talk: it counts for a drive that takes talks, not for one that needs training.
    const training = await drive(officer, { kind: 'internship', title: 'Analyst trainee', minSessionsAttended: 1, sessionKinds: ['training'] });
    expect(training.status, JSON.stringify(training.body)).toBe(201);
    expect(training.body.sessionKinds).toEqual(['training']);
    let byName = Object.fromEntries((await officer.get(`/placement-drives/${training.body.id}/eligible`)).body.data.map((r: { studentName: string }) => [r.studentName, r]));
    expect(byName['Asha Nair'].reasons).toEqual(['Needs 1 training session attended; you have attended 0']);
    const talks = await drive(officer, { kind: 'internship', title: 'Campus ambassador', minSessionsAttended: 1, sessionKinds: ['talk'] });
    byName = Object.fromEntries((await officer.get(`/placement-drives/${talks.body.id}/eligible`)).body.data.map((r: { studentName: string }) => [r.studentName, r]));
    expect(byName['Asha Nair']).toMatchObject({ eligible: true });
    expect(byName['Chitra Nair'].reasons).toEqual(['Needs 1 pre-placement talk attended; you have attended 0']);
    // Both kinds read as before.
    const both = await drive(officer, { kind: 'internship', title: 'Any session', minSessionsAttended: 2, sessionKinds: ['talk', 'training'] });
    byName = Object.fromEntries((await officer.get(`/placement-drives/${both.body.id}/eligible`)).body.data.map((r: { studentName: string }) => [r.studentName, r]));
    expect(byName['Asha Nair'].reasons).toEqual(['Needs 2 talks or training sessions attended; you have attended 1']);

    // The student sees the kinds and counts only those; the kinds are fixed once published.
    const pub = await officer.postIf(`/placement-drives/${training.body.id}/publish`, training.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const seen = (await mine('s1')).drives.find((x: { id: string }) => x.id === training.body.id);
    expect(seen.rules).toMatchObject({ minSessionsAttended: 1, sessionKinds: ['training'] });
    expect(seen.eligibility).toMatchObject({ eligible: false, sessionsAttended: 0 });
    expect((await officer.patch(`/placement-drives/${training.body.id}`, { sessionKinds: ['talk'] }, pub.body.drive.version)).status).toBe(409);
    // A draft can change its kinds, or drop them.
    const edited = await officer.patch(`/placement-drives/${talks.body.id}`, { sessionKinds: null }, talks.body.version);
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.sessionKinds).toBeNull();
  });
});
