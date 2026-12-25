import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verhoeffDigit } from '../src/stu/identity';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
const ids: Record<string, string> = {};
const apps: Record<string, { id: string; version: number; [k: string]: unknown }> = {};

let seq = 0;
function aadhaar(): string {
  const base = `8${String(Date.now() % 1e7).padStart(7, '0')}${String(seq++).padStart(3, '0')}`;
  return base + verhoeffDigit(base);
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const rules = {
  version: 1,
  inputs: [
    { key: 'hsc', label: 'HSC percentage', max: 100 },
    { key: 'cet', label: 'Entrance test score', max: 200 },
  ],
  eligibility: { minimums: [{ input: 'hsc', min: 50, relaxed: { SC: 45 } }], minAge: 16 },
  merit: { components: [{ input: 'hsc', weight: 40 }, { input: 'cet', weight: 60 }], tieBreakers: [{ input: 'cet' }, 'date_of_birth_older_first'] },
};
const adult = { gender: 'female', dateOfBirth: '2006-05-01', consentGivenBy: 'self' };

/** Published BCOM in college A with a batch, a published BSC in college B, and categories OPEN and SC. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University A') returning id`, [`UA${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'R1', name: 'Regulation one' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-06-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const version = async (c: Client, institutionId: string, departmentId: string, code: string) => {
    const p = await c.post('/programmes', { institutionId, departmentId, categoryId: cat.body.id, code, name: `Programme ${code}` });
    const pv = await c.post('/programme-versions', {
      programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
      periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
    });
    await c.postIf(`/programme-versions/${pv.body.id}/publish`, pv.body.version);
    return pv.body.id as string;
  };
  ids.pvA = await version(instA, w.institutions.a, w.departments.a, 'BCOM');
  ids.pvB = await version(instB, w.institutions.b, w.departments.b, 'BSC');
  ids.batchA = (await instA.post('/batches', { programmeVersionId: ids.pvA, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.batchB = (await instB.post('/batches', { programmeVersionId: ids.pvB, code: 'BSC-26', name: 'BSc 2026', admissionYear: 2026 })).body.id;
  ids.open = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'OPEN', name: 'Open' })).body.id;
  ids.sc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'SC', name: 'Scheduled Caste' })).body.id;
});
afterAll(() => t.close());

describe('admission cycle', () => {
  it('validates the rules, needs seats to open, and freezes the rules once open', async () => {
    expect((await instA.get('/admission-cycles/template')).body.merit.components[0].weight).toBe(100);
    const base = {
      programmeVersionId: ids.pvA, batchId: ids.batchA, code: 'BCOM-2026', name: 'BCom admissions 2026',
      opensOn: day(-1), closesOn: day(30), acceptsPublic: true, noticeVersion: 'ADM-N1',
    };
    const bad = await instA.post('/admission-cycles', { ...base, rules: { ...rules, merit: { ...rules.merit, components: [{ input: 'hsc', weight: 90 }] } } });
    expect(bad.status).toBe(422);
    expect(bad.body.errors.map((e: { path: string }) => e.path)).toContain('rules.merit.components');
    const unknown = await instA.post('/admission-cycles', {
      ...base, rules: { ...rules, eligibility: { minimums: [{ input: 'jee', min: 1 }] } },
    });
    expect(unknown.body.errors[0].message).toMatch(/no input called jee/);

    const c = await instA.post('/admission-cycles', { ...base, rules });
    expect(c.status).toBe(201);
    expect(c.body.status).toBe('draft');
    ids.cycle = c.body.id;
    let version = c.body.version;
    expect((await instA.postIf(`/admission-cycles/${ids.cycle}/status`, version, { status: 'open' })).body.detail).toMatch(/seat matrix/);

    const seats = await instA.put(`/admission-cycles/${ids.cycle}/seats`, { seats: [{ categoryId: null, seats: 2 }, { categoryId: ids.sc, seats: 1 }] });
    expect(seats.status).toBe(204);
    const opened = await instA.postIf(`/admission-cycles/${ids.cycle}/status`, version, { status: 'open' });
    expect(opened.status).toBe(200);
    version = opened.body.version;
    const change = await instA.patch(`/admission-cycles/${ids.cycle}`, { rules: { ...rules, eligibility: { minimums: [] } } }, version);
    expect(change.status).toBe(409);
    expect(change.body.detail).toMatch(/rules and programme can no longer change/);

    const got = (await instA.get(`/admission-cycles/${ids.cycle}`)).body;
    expect(got.seats.map((s: { categoryCode: string | null; seats: number }) => [s.categoryCode, s.seats])).toEqual([[null, 2], ['SC', 1]]);
    expect(got.programmeLabel).toBe('BCOM 2026');
  });
});

describe('applications', () => {
  it('the office enters applications; scores are checked against the cycle inputs', async () => {
    const entries: [string, Record<string, unknown>][] = [
      ['a1', { firstName: 'Anil', categoryId: ids.open, inputs: { hsc: 90, cet: 150 } }],
      ['a2', { firstName: 'Bina', categoryId: ids.sc, inputs: { hsc: 80, cet: 180 } }],
      ['a3', { firstName: 'Chetan', categoryId: ids.sc, inputs: { hsc: 47, cet: 190 }, aadhaar: (ids.chetanAadhaar = aadhaar()) }],
      ['a4', { firstName: 'Deepa', categoryId: ids.open, inputs: { hsc: 47, cet: 100 } }],
      ['a5', { firstName: 'Esha', categoryId: ids.open, inputs: { hsc: 70, cet: 120 } }],
    ];
    for (const [k, body] of entries) {
      const r = await instA.post('/applications', { cycleId: ids.cycle, ...adult, ...body });
      expect(r.status, k).toBe(201);
      expect(r.body.status).toBe('submitted');
      expect(r.body.applicationNo).toMatch(/-APP-0+\d$/);
      apps[k] = r.body;
    }
    expect(apps.a3).not.toHaveProperty('aadhaarEnc');
    expect(apps.a3.aadhaarMasked).toBe(`XXXX XXXX ${ids.chetanAadhaar.slice(-4)}`);

    const tooHigh = await instA.post('/applications', { cycleId: ids.cycle, ...adult, firstName: 'X', inputs: { hsc: 90, cet: 250 } });
    expect(tooHigh.status).toBe(422);
    expect(tooHigh.body.errors[0].path).toBe('inputs.cet');
    const extra = await instA.post('/applications', { cycleId: ids.cycle, ...adult, firstName: 'X', inputs: { hsc: 90, cet: 100, jee: 3 } });
    expect(extra.body.errors[0].path).toBe('inputs.jee');
    const minor = await instA.post('/applications', { cycleId: ids.cycle, ...adult, dateOfBirth: day(-365 * 15), firstName: 'Y', inputs: { hsc: 90, cet: 100 } });
    expect(minor.status).toBe(409);
    expect(minor.body.detail).toMatch(/under 18/);
  });

  it('a public applicant applies without signing in and follows the status with a private link', async () => {
    const list = await t.app.getHttpServer();
    const pub = await (await import('supertest')).default(list).get('/api/v1/public/admission-cycles');
    const cycle = pub.body.data.find((c: { id: string }) => c.id === ids.cycle);
    expect(cycle.inputs.map((i: { key: string }) => i.key)).toEqual(['hsc', 'cet']);
    expect(cycle).not.toHaveProperty('rules');
    expect(cycle.categories.map((c: { code: string }) => c.code)).toEqual(['OPEN', 'SC']);

    const req = (await import('supertest')).default(list);
    const body = { firstName: 'Farah', ...adult, categoryId: ids.open, email: `farah.${w.suffix}@example.test`, inputs: { hsc: 85, cet: 160 } };
    const r = await req.post(`/api/v1/public/admission-cycles/${ids.cycle}/applications`).send(body);
    expect(r.status).toBe(201);
    expect(r.body.trackingToken).toBeTruthy();
    const mail = t.mailer.outbox.find((m) => m.template === 'application_received' && m.to === body.email)!;
    expect(mail.data).toEqual({ applicationNo: r.body.applicationNo, token: r.body.trackingToken });

    const s = await req.get(`/api/v1/public/application-status?no=${r.body.applicationNo}&token=${r.body.trackingToken}`);
    expect(s.body).toMatchObject({ applicationNo: r.body.applicationNo, status: 'submitted', cycle: 'BCom admissions 2026' });
    expect((await req.get(`/api/v1/public/application-status?no=${r.body.applicationNo}&token=wrong-token-value`)).status).toBe(404);
    expect((await req.post(`/api/v1/public/admission-cycles/${ids.cycle}/applications`).send(body)).status).toBe(409);

    const row = (await instA.get(`/applications?cycleId=${ids.cycle}&q=Farah`)).body.data[0];
    expect(row.source).toBe('public');
    apps.a6 = row;
  });

  it('verification checks eligibility, with category relaxations', async () => {
    for (const k of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']) {
      const r = await instA.postIf(`/applications/${apps[k].id}/actions`, apps[k].version, { action: 'verify' });
      expect(r.status, k).toBe(200);
      apps[k] = r.body;
    }
    expect(apps.a3.status).toBe('eligible'); // 47 meets the SC minimum of 45
    expect(apps.a4).toMatchObject({
      status: 'ineligible',
      statusNote: 'HSC percentage 47 is below the minimum of 50',
    });
    const d = (await instA.get(`/applications/${apps.a4.id}`)).body;
    expect(d.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['submitted', 'verified', 'ineligible']);
    // Marks are frozen after verification.
    expect((await instA.patch(`/applications/${apps.a1.id}`, { inputs: { hsc: 99, cet: 200 } }, apps.a1.version)).status).toBe(409);
  });
});

describe('merit and seats', () => {
  it('ranks by the merit formula and allots open seats first, then reserved, then waitlists', async () => {
    expect((await instA.post(`/admission-cycles/${ids.cycle}/merit-list`)).status).toBe(409);
    const c = (await instA.get(`/admission-cycles/${ids.cycle}`)).body;
    expect((await instA.postIf(`/admission-cycles/${ids.cycle}/status`, c.version, { status: 'closed' })).status).toBe(200);
    expect((await instA.post(`/admission-cycles/${ids.cycle}/allot`)).body.detail).toMatch(/merit list first/);

    const m = await instA.post(`/admission-cycles/${ids.cycle}/merit-list`);
    expect(m.body).toEqual({ ranked: 5 });
    const list = (await instA.get(`/applications?cycleId=${ids.cycle}&limit=50`)).body.data as { firstName: string; meritRank: number; meritScore: number }[];
    const ranked = list.filter((a) => a.meritRank).sort((x, y) => x.meritRank - y.meritRank).map((a) => [a.firstName, a.meritScore]);
    // 0.4 × HSC + 0.6 × CET/200 × 100
    expect(ranked).toEqual([['Bina', 86], ['Farah', 82], ['Anil', 81], ['Chetan', 75.8], ['Esha', 64]]);

    const a = await instA.post(`/admission-cycles/${ids.cycle}/allot`);
    expect(a.body).toEqual({ offered: 3, waitlisted: 2 });
    const by = async () =>
      Object.fromEntries(
        ((await instA.get(`/applications?cycleId=${ids.cycle}&limit=50`)).body.data as { firstName: string; status: string; allottedPool: string | null; version: number; id: string }[])
          .map((x) => [x.firstName, x]),
      );
    let s = await by();
    // Bina is SC but takes an open seat on merit; Chetan gets the SC seat; Anil (OPEN) has no seat left.
    expect([s.Bina.status, s.Bina.allottedPool]).toEqual(['offered', 'open']);
    expect([s.Farah.status, s.Farah.allottedPool]).toEqual(['offered', 'open']);
    expect([s.Chetan.status, s.Chetan.allottedPool]).toEqual(['offered', 'reserved']);
    expect(s.Anil.status).toBe('waitlisted');
    expect(s.Esha.status).toBe('waitlisted');

    // Farah declines; re-running allotment offers the freed open seat to the next on the waitlist.
    expect((await instA.postIf(`/applications/${s.Farah.id}/actions`, s.Farah.version, { action: 'decline' })).body.detail).toMatch(/reason is required/);
    expect((await instA.postIf(`/applications/${s.Farah.id}/actions`, s.Farah.version, { action: 'decline' }, 'Joined another college')).status).toBe(200);
    expect((await instA.post(`/admission-cycles/${ids.cycle}/allot`)).body).toEqual({ offered: 1, waitlisted: 0 });
    s = await by();
    expect([s.Anil.status, s.Anil.allottedPool]).toEqual(['offered', 'open']);
    expect(s.Esha.status).toBe('waitlisted');

    const seats = (await instA.get(`/admission-cycles/${ids.cycle}`)).body.seats;
    expect(seats.map((x: { taken: number }) => x.taken)).toEqual([2, 1]);
    // The seat matrix cannot change while the cycle is closed.
    expect((await instA.put(`/admission-cycles/${ids.cycle}/seats`, { seats: [{ categoryId: null, seats: 1 }] })).status).toBe(409);
    apps.bina = s.Bina;
    apps.chetan = s.Chetan;
  });

  it('a head of department cannot run the merit list', async () => {
    const hod = await Client.signIn(t, w.users.hodA);
    expect((await hod.post(`/admission-cycles/${ids.cycle}/merit-list`)).status).toBe(403);
  });
});

describe('enrolment from an application', () => {
  it('an accepted applicant becomes a student with an enrolment in the cycle batch', async () => {
    const early = await instA.postIf(`/applications/${apps.bina.id}/enrol`, apps.bina.version, { admittedOn: day(0) });
    expect(early.status).toBe(409);
    const acc = await instA.postIf(`/applications/${apps.bina.id}/actions`, apps.bina.version, { action: 'accept' });
    expect(acc.status).toBe(200);
    const e = await instA.postIf(`/applications/${apps.bina.id}/enrol`, acc.body.version, { admittedOn: day(0) });
    expect(e.status).toBe(200);
    expect(e.body).toMatchObject({ status: 'enrolled', linkedExistingStudent: false });
    const st = (await instA.get(`/students/${e.body.studentId}`)).body;
    expect(st.firstName).toBe('Bina');
    expect(st.categoryId).toBe(ids.sc);
    expect(st.consents[0]).toMatchObject({ noticeVersion: 'ADM-N1', givenBy: 'self' });
    expect(st.enrolments[0]).toMatchObject({ batchCode: 'BCOM-26', status: 'admitted', enrolmentNo: e.body.enrolmentNo });
  });

  it('a person already on record in the group is linked, not duplicated', async () => {
    // Chetan was first admitted at college B.
    const b = await instB.post('/students', {
      institutionId: w.institutions.b, firstName: 'Chetan', gender: 'male', dateOfBirth: '2006-05-01', aadhaar: ids.chetanAadhaar,
      consent: { noticeVersion: 'B-1', givenBy: 'self' },
    });
    expect(b.status).toBe(201);
    const acc = await instA.postIf(`/applications/${apps.chetan.id}/actions`, apps.chetan.version, { action: 'accept' });
    const e = await instA.postIf(`/applications/${apps.chetan.id}/enrol`, acc.body.version, { admittedOn: day(0) });
    expect(e.status).toBe(200);
    expect(e.body).toMatchObject({ studentId: b.body.id, linkedExistingStudent: true });
    const g = (await groupAdmin.get(`/students/${b.body.id}`)).body;
    expect(g.enrolments).toHaveLength(1); // college B created the record but has not enrolled him; college A has
    expect(g.consents.map((c: { noticeVersion: string }) => c.noticeVersion)).toEqual(['B-1']);
  });
});

describe('isolation and privacy', () => {
  it('other colleges and groups see no cycles or applications', async () => {
    expect((await instB.get(`/admission-cycles/${ids.cycle}`)).status).toBe(404);
    expect((await instB.get(`/applications?cycleId=${ids.cycle}`)).body.data).toHaveLength(0);
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get('/admission-cycles')).body.data).toHaveLength(0);
    const faculty = await Client.signIn(t, w.users.facultyA);
    expect((await faculty.get('/applications')).status).toBe(403);
  });

  it('the audit log never holds the Aadhaar ciphertext, its hash or the tracking token hash', async () => {
    const rows = await owner(async (c) =>
      (await c.query(`select after from ops.audit_logs where entity_type = 'adm.applications' and institution_id = $1`, [w.institutions.a])).rows,
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      expect(r.after ?? {}).not.toHaveProperty('aadhaar_enc');
      expect(r.after ?? {}).not.toHaveProperty('aadhaar_hash');
      expect(r.after ?? {}).not.toHaveProperty('tracking_token_hash');
    }
  });
});
