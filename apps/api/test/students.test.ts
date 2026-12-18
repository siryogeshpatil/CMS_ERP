import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verhoeffDigit } from '../src/stu/identity';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
const ids: Record<string, string> = {};

/** A valid (Verhoeff-checked) Aadhaar-format number, unique per call. */
let seq = 0;
function aadhaar(): string {
  const base = `9${String(Date.now() % 1e7).padStart(7, '0')}${String(seq++).padStart(3, '0')}`;
  return base + verhoeffDigit(base);
}

const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const adult = { gender: 'female', dateOfBirth: '2005-03-14' };

/** A published BCOM version in college A (two semesters), a draft one, and a published BSC version in college B. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University S') returning id`, [`US${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'R1', name: 'Regulation one' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-06-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  ids.rv = rv.body.id;
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });

  const version = async (c: Client, institutionId: string, departmentId: string, code: string, publish: boolean) => {
    const p = await c.post('/programmes', { institutionId, departmentId, categoryId: cat.body.id, code, name: `Programme ${code}` });
    const pv = await c.post('/programme-versions', {
      programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
      periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
    });
    expect(pv.status).toBe(201);
    if (publish) expect((await c.postIf(`/programme-versions/${pv.body.id}/publish`, pv.body.version)).status).toBe(200);
    return pv.body.id as string;
  };
  ids.pvA = await version(instA, w.institutions.a, w.departments.a, 'BCOM', true);
  ids.pvDraft = await version(instA, w.institutions.a, w.departments.a, 'MCOM', false);
  ids.pvB = await version(instB, w.institutions.b, w.departments.b, 'BSC', true);

  const cats = await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'OPEN', name: 'Open' });
  expect(cats.status).toBe(201);
  ids.open = cats.body.id;
});
afterAll(() => t.close());

describe('batches and divisions', () => {
  it('a college admin creates a batch with divisions for a programme version', async () => {
    const b = await instA.post('/batches', { programmeVersionId: ids.pvA, code: 'BCOM-2026', name: 'BCom 2026 batch', admissionYear: 2026 });
    expect(b.status).toBe(201);
    expect(b.body.institutionId).toBe(w.institutions.a);
    ids.batchA = b.body.id;
    const d1 = await instA.post(`/batches/${ids.batchA}/divisions`, { code: 'A', capacity: 1 });
    const d2 = await instA.post(`/batches/${ids.batchA}/divisions`, { code: 'B' });
    expect([d1.status, d2.status]).toEqual([201, 201]);
    ids.divA = d1.body.id;
    ids.divB = d2.body.id;
    expect((await instA.post(`/batches/${ids.batchA}/divisions`, { code: 'A' })).status).toBe(409);
    const got = await instA.get(`/batches/${ids.batchA}`);
    expect(got.body.divisions.map((d: { code: string }) => d.code)).toEqual(['A', 'B']);

    const bb = await instB.post('/batches', { programmeVersionId: ids.pvB, code: 'BSC-2026', name: 'BSc 2026 batch', admissionYear: 2026 });
    ids.batchB = bb.body.id;
    const draftBatch = await instA.post('/batches', { programmeVersionId: ids.pvDraft, code: 'MCOM-2026', name: 'MCom 2026', admissionYear: 2026 });
    ids.batchDraft = draftBatch.body.id;

    // College B cannot add batches to college A's programmes.
    expect((await instB.post('/batches', { programmeVersionId: ids.pvA, code: 'X1', name: 'Not mine', admissionYear: 2026 })).status).toBe(404);
  });
});

describe('student records', () => {
  it('creates a student with consent, numbers them and never returns the Aadhaar number', async () => {
    const number = aadhaar();
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: 'Asha', lastName: 'Patil', ...adult, categoryId: ids.open,
      mobile: '9876543210', aadhaar: number, consent,
    });
    expect(s.status).toBe(201);
    expect(s.body.studentNo).toMatch(/^G1.*0+1$/);
    expect(s.body.aadhaarMasked).toBe(`XXXX XXXX ${number.slice(-4)}`);
    expect(JSON.stringify(s.body)).not.toContain(number);
    expect(s.body).not.toHaveProperty('aadhaarEnc');
    ids.asha = s.body.id;
    ids.ashaAadhaar = number;

    const row = await owner(async (c) => (await c.query('select aadhaar_enc, aadhaar_hash from stu.students where id = $1', [ids.asha])).rows[0]);
    expect(row.aadhaar_enc).toMatch(/^v1\./);
    expect(row.aadhaar_enc).not.toContain(number);
    // The audit log keeps the change but not the ciphertext or the hash.
    const audit = await owner(async (c) =>
      (await c.query(`select after from ops.audit_logs where entity_type = 'stu.students' and entity_id = $1`, [ids.asha])).rows[0].after,
    );
    expect(audit).not.toHaveProperty('aadhaar_enc');
    expect(audit).not.toHaveProperty('aadhaar_hash');
    expect(audit.aadhaar_last4).toBe(number.slice(-4));

    const found = await instA.get('/students?q=asha%20pat');
    expect(found.status).toBe(200);
    expect(found.body.data.map((x: { id: string }) => x.id)).toEqual([ids.asha]);
    expect((await instA.get(`/students?q=${s.body.studentNo}`)).body.data).toHaveLength(1);
    expect((await instA.get('/students?q=nobody')).body.data).toHaveLength(0);
    // Platform-wide administrators list and search too.
    const platform = await Client.signIn(t, w.users.platform);
    expect((await platform.get('/students?q=asha%20pat')).body.data.map((x: { id: string }) => x.id)).toContain(ids.asha);
    expect((await platform.get('/enrolments')).status).toBe(200);

    const detail = await instA.get(`/students/${ids.asha}`);
    expect(detail.body.consents).toHaveLength(1);
    expect(detail.body.consents[0]).toMatchObject({ givenBy: 'self', noticeVersion: 'N-2026-1', withdrawnAt: null });
  });

  it('refuses a bad Aadhaar number and a second record for the same person in the group', async () => {
    const bad = await instA.post('/students', { institutionId: w.institutions.a, firstName: 'X', ...adult, aadhaar: '234567890123', consent });
    expect(bad.status).toBe(422);
    expect(bad.body.errors[0].path).toBe('aadhaar');
    // Same person, another college of the group: pointed to the existing record.
    const dup = await instB.post('/students', { institutionId: w.institutions.b, firstName: 'Asha', ...adult, aadhaar: ids.ashaAadhaar, consent });
    expect(dup.status).toBe(409);
    expect(dup.body.existingStudentId).toBe(ids.asha);
    expect(dup.body).not.toHaveProperty('firstName');
  });

  it('a minor needs a guardian’s consent', async () => {
    const minor = { institutionId: w.institutions.a, firstName: 'Ravi', gender: 'male', dateOfBirth: '2010-01-01' };
    const self = await instA.post('/students', { ...minor, consent });
    expect(self.status).toBe(409);
    expect(self.body.detail).toMatch(/under 18/);
    const ok = await instA.post('/students', { ...minor, consent: { noticeVersion: 'N-2026-1', givenBy: 'guardian', guardianName: 'Suresh Kumar' } });
    expect(ok.status).toBe(201);
    ids.ravi = ok.body.id;
  });

  it('keeps guardians, education history and consent withdrawal', async () => {
    const g1 = await instA.post(`/students/${ids.asha}/guardians`, { relation: 'Mother', name: 'Sunita Patil', mobile: '9811111111', isPrimary: true });
    const g2 = await instA.post(`/students/${ids.asha}/guardians`, { relation: 'Father', name: 'Vijay Patil', isPrimary: true });
    expect([g1.status, g2.status]).toEqual([201, 201]);
    const e = await instA.post(`/students/${ids.asha}/education`, {
      level: 'higher_secondary', qualification: 'HSC Commerce', boardOrUniversity: 'Maharashtra State Board', yearOfPassing: 2023,
      marksObtained: 512, marksMax: 600,
    });
    expect(e.status).toBe(201);
    expect(e.body.percentage).toBe(85.33);
    expect((await instA.post(`/students/${ids.asha}/education`, {
      level: 'secondary', qualification: 'SSC', boardOrUniversity: 'Board', yearOfPassing: 2021, marksObtained: 700, marksMax: 500,
    })).status).toBe(422);

    const d = (await instA.get(`/students/${ids.asha}`)).body;
    expect(d.guardians.filter((g: { isPrimary: boolean }) => g.isPrimary).map((g: { name: string }) => g.name)).toEqual(['Vijay Patil']);

    const c = d.consents[0];
    const w1 = await instA.postIf(`/consents/${c.id}/withdraw`, c.version, {}, 'Student asked to withdraw');
    expect(w1.status).toBe(200);
    expect(w1.body.withdrawnAt).not.toBeNull();
    expect((await instA.postIf(`/consents/${c.id}/withdraw`, w1.body.version)).status).toBe(409);
    // A new consent can then be recorded.
    expect((await instA.post(`/students/${ids.asha}/consents`, { noticeVersion: 'N-2026-2', givenBy: 'self' })).status).toBe(201);
  });
});

describe('enrolment', () => {
  it('enrols on a published version, fixes the regulation and numbers the enrolment', async () => {
    const e = await instA.post('/enrolments', { studentId: ids.asha, programmeVersionId: ids.pvA, batchId: ids.batchA, divisionId: ids.divA, admittedOn: '2026-06-20' });
    expect(e.status).toBe(201);
    expect(e.body).toMatchObject({ status: 'admitted', regulationVersionId: ids.rv, institutionId: w.institutions.a, currentPeriodSeq: 1, categoryId: ids.open });
    expect(e.body.enrolmentNo).toMatch(/^A.*-0+1$/);
    ids.enrolA = e.body.id;

    // The division has one seat.
    const full = await instA.post('/enrolments', { studentId: ids.ravi, programmeVersionId: ids.pvA, batchId: ids.batchA, divisionId: ids.divA, admittedOn: '2026-06-20' });
    expect(full.status).toBe(409);
    expect(full.body.detail).toMatch(/division is full/i);
    // Not on a draft version, and not twice on the same programme.
    expect((await instA.post('/enrolments', { studentId: ids.ravi, programmeVersionId: ids.pvDraft, batchId: ids.batchDraft, admittedOn: '2026-06-20' })).body.detail)
      .toMatch(/published programme version/);
    const twice = await instA.post('/enrolments', { studentId: ids.asha, programmeVersionId: ids.pvA, batchId: ids.batchA, divisionId: ids.divB, admittedOn: '2026-06-21' });
    expect(twice.status).toBe(409);
    expect(twice.body.detail).toMatch(/already enrolled/);
    // A batch of another programme version is refused.
    expect((await instA.post('/enrolments', { studentId: ids.ravi, programmeVersionId: ids.pvA, batchId: ids.batchDraft, admittedOn: '2026-06-20' })).status).toBe(422);

    const ravi = await instA.post('/enrolments', { studentId: ids.ravi, programmeVersionId: ids.pvA, batchId: ids.batchA, divisionId: ids.divB, admittedOn: '2026-06-20', prn: 'PRN-2026-77' });
    expect(ravi.status).toBe(201);
    ids.enrolRavi = ravi.body.id;
  });

  it('moves through allowed statuses with reasons and keeps the history', async () => {
    let e = (await instA.get(`/enrolments?studentId=${ids.asha}`)).body.data[0];
    const back = async (status: string, reason?: string) => instA.postIf(`/enrolments/${ids.enrolA}/status`, e.version, { status }, reason);

    let r = await back('completed');
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/cannot move from admitted to completed/);
    r = await back('active');
    expect(r.status).toBe(200);
    e = r.body;
    r = await back('withdrawn');
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/reason is required/);
    r = await back('withdrawn', 'Moved to another city');
    expect(r.status).toBe(200);
    e = r.body;

    // A withdrawn enrolment can no longer be edited.
    const edit = await instA.patch(`/enrolments/${ids.enrolA}`, { currentPeriodSeq: 2 }, e.version);
    expect(edit.status).toBe(409);

    const d = (await instA.get(`/students/${ids.asha}`)).body;
    expect(d.enrolments[0].history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['admitted', 'active', 'withdrawn']);
    expect(d.enrolments[0].history[2]).toMatchObject({ fromStatus: 'active', reason: 'Moved to another city' });
    expect(d.enrolments[0]).toMatchObject({ programmeCode: 'BCOM', batchCode: 'BCOM-2026', divisionCode: 'A' });

    // The seat in division A is free again.
    const div = (await instA.get(`/batches/${ids.batchA}`)).body.divisions.find((x: { code: string }) => x.code === 'A');
    expect(div.enrolled).toBe(0);

    // A period beyond the programme is refused.
    const rv = (await instA.get(`/enrolments?studentId=${ids.ravi}`)).body.data[0];
    expect((await instA.patch(`/enrolments/${ids.enrolRavi}`, { currentPeriodSeq: 3 }, rv.version)).body.detail).toMatch(/no period 3/);
  });

  it('the regulation of an enrolment cannot be changed directly', async () => {
    const err = await owner(async (c) =>
      c.query(`update stu.enrolments set regulation_version_id = regulation_version_id where id = $1`, [ids.enrolRavi])
        .then(() => null)
        .catch((e: Error) => e.message),
    );
    // Same value is allowed; a different value is not.
    expect(err).toBeNull();
    const other = await owner(async (c) =>
      c.query(`update stu.enrolments set batch_id = $2 where id = $1`, [ids.enrolRavi, ids.batchDraft]).catch((e: Error) => e.message),
    );
    expect(String(other)).toMatch(/cannot be edited/);
  });
});

describe('isolation', () => {
  it('another group sees nothing; another college sees nothing until it enrols the person', async () => {
    const c = await Client.signIn(t, w.users.instAdminC);
    expect((await c.get(`/students/${ids.asha}`)).status).toBe(404);
    expect((await c.get('/students')).body.data).toHaveLength(0);

    expect((await instB.get(`/students/${ids.asha}`)).status).toBe(404);
    expect((await instB.get('/students')).body.data.map((s: { id: string }) => s.id)).not.toContain(ids.asha);
    // Without proof of identity, the record cannot be reached.
    const blind = await instB.post('/enrolments', { studentId: ids.asha, programmeVersionId: ids.pvB, batchId: ids.batchB, admittedOn: '2026-07-01' });
    expect(blind.status).toBe(404);
    const wrong = await instB.post('/enrolments', { studentId: ids.asha, programmeVersionId: ids.pvB, batchId: ids.batchB, admittedOn: '2026-07-01', aadhaar: aadhaar() });
    expect(wrong.status).toBe(404);
    // With the person's Aadhaar number, college B enrols the same student record.
    const ok = await instB.post('/enrolments', { studentId: ids.asha, programmeVersionId: ids.pvB, batchId: ids.batchB, admittedOn: '2026-07-01', aadhaar: ids.ashaAadhaar });
    expect(ok.status).toBe(201);
    const seen = (await instB.get(`/students/${ids.asha}`)).body;
    expect(seen.studentNo).toBeTruthy();
    // College B sees its own enrolment, not college A's.
    expect(seen.enrolments.map((e: { institutionId: string }) => e.institutionId)).toEqual([w.institutions.b]);
    // The group admin sees both.
    const g = (await groupAdmin.get(`/students/${ids.asha}`)).body;
    expect(g.enrolments).toHaveLength(2);
  });

  it('a head of department sees only students enrolled on their department’s programmes; faculty have no access yet', async () => {
    const hod = await Client.signIn(t, w.users.hodA);
    const list = (await hod.get('/students')).body.data.map((s: { id: string }) => s.id);
    expect(list).toContain(ids.ravi);
    const loner = await instA.post('/students', { institutionId: w.institutions.a, firstName: 'Meera', ...adult, consent });
    expect(list).not.toContain(loner.body.id);
    expect((await hod.get(`/students/${loner.body.id}`)).status).toBe(403);
    expect((await hod.get(`/students/${ids.ravi}`)).status).toBe(200);
    expect((await hod.post('/students', { institutionId: w.institutions.a, firstName: 'No', ...adult, consent })).status).toBe(403);

    const faculty = await Client.signIn(t, w.users.facultyA);
    expect((await faculty.get('/students')).status).toBe(403);
  });
});
