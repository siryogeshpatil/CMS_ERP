import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
let instC: Client;
let iqac: Client;
let hod: Client;
let faculty: Client;
const ids: Record<string, string> = {};

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');

const upload = (c: Client, institutionId: string, body: Buffer, name: string) =>
  c.agent
    .post(`/api/v1/accreditation/files?institutionId=${institutionId}`)
    .set('X-CSRF-Token', c.csrf)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .send(body);

const putValue = (c: Client, body: Record<string, unknown>, version?: number) => {
  const r = c.agent.put('/api/v1/accreditation/values').set('X-CSRF-Token', c.csrf);
  return (version === undefined ? r : r.set('If-Match', `"${version}"`)).send(body);
};

type Metric = { id: string; code: string; value: { id: string; status: string; version: number; numberValue: number | null } | null; evidence: { id: string }[] };
const workspace = async (c: Client, versionId: string, extra = '') => {
  const r = await c.get(`/accreditation/workspace?versionId=${versionId}&institutionId=${w.institutions.a}&academicYearId=${ids.year}${extra}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...r.body, byCode: Object.fromEntries((r.body.metrics as Metric[]).map((m) => [m.code, m])) as Record<string, Metric> };
};

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  instC = await Client.signIn(t, w.users.instAdminC);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  const coordinator = await owner(async (c) => {
    const email = `iqac-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Isha IQAC', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('iqac_coordinator'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  iqac = await Client.signIn(t, coordinator);
  ids.year = (await instA.post('/academic-years', { institutionId: w.institutions.a, label: 'AY-Q', startDate: '2025-06-01', endDate: '2026-05-31' })).body.id;
  ids.yearB = (await instB.post('/academic-years', { institutionId: w.institutions.b, label: 'AY-QB', startDate: '2025-06-01', endDate: '2026-05-31' })).body.id;
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UGQ', name: 'Undergraduate' });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BEC', name: 'BE Computer' });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  ids.programme = p.body.id;
});

afterAll(async () => {
  await t?.close();
});

describe('accreditation frameworks (QAC-01)', () => {
  it('builds a shared framework version as data, publishes it, freezes it and starts the next manual from a copy', async () => {
    // Only a group-wide administrator sets up a framework the whole group shares.
    const body = { groupId: w.groups.g1, code: 'NAAC', name: 'NAAC Accreditation', body: 'NAAC', unit: 'institution' };
    expect((await iqac.post('/accreditation/frameworks', body)).status).toBe(403);
    const f = await groupAdmin.post('/accreditation/frameworks', body);
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    ids.naac = f.body.id;
    expect((await groupAdmin.post('/accreditation/frameworks', body)).status).toBe(409);

    const v = await groupAdmin.post(`/accreditation/frameworks/${ids.naac}/versions`, { label: '2020 manual' });
    expect(v.status).toBe(201);
    expect(v.body.status).toBe('draft');
    ids.v1 = v.body.id;
    // Nothing to publish yet.
    expect((await groupAdmin.postIf(`/accreditation/versions/${ids.v1}/publish`, v.body.version)).status).toBe(409);

    let d = await groupAdmin.post(`/accreditation/versions/${ids.v1}/criteria`, { code: '1', title: 'Curricular Aspects', seq: 1 });
    const c1 = d.body.criteria.find((c: { code: string }) => c.code === '1').id;
    d = await groupAdmin.post(`/accreditation/versions/${ids.v1}/criteria`, { code: '1.1', title: 'Curriculum Design', parentId: c1 });
    const ki = d.body.criteria.find((c: { code: string }) => c.code === '1.1').id;
    // A key indicator cannot have its own key indicators.
    expect((await groupAdmin.post(`/accreditation/versions/${ids.v1}/criteria`, { code: '1.1.x', title: 'Too deep', parentId: ki })).status).toBe(409);
    d = await groupAdmin.post(`/accreditation/versions/${ids.v1}/criteria`, { code: '2', title: 'Teaching-Learning and Evaluation', seq: 2 });
    const c2 = d.body.criteria.find((c: { code: string }) => c.code === '2').id;
    d = await groupAdmin.post(`/accreditation/criteria/${ki}/metrics`, {
      code: '1.1.1', title: 'Programmes with syllabus revision', kind: 'quantitative', valueType: 'percent', unit: '%', weightage: 20,
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    await groupAdmin.post(`/accreditation/criteria/${c1}/metrics`, { code: '1.2.1', title: 'Curriculum feedback process', kind: 'qualitative', valueType: 'text' });
    d = await groupAdmin.post(`/accreditation/criteria/${c2}/metrics`, { code: '2.1.1', title: 'Enrolment percentage', kind: 'quantitative', valueType: 'number' });
    expect(d.body.metrics.map((m: { code: string }) => m.code)).toEqual(['1.2.1', '1.1.1', '2.1.1']);
    // A criterion with metrics stays until they are removed.
    const crit1 = d.body.criteria.find((c: { code: string }) => c.code === '1');
    expect((await groupAdmin.del(`/accreditation/criteria/${crit1.id}`, crit1.version)).status).toBe(409);

    const pub = await groupAdmin.postIf(`/accreditation/versions/${ids.v1}/publish`, d.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.status).toBe('published');
    ids.m111 = pub.body.metrics.find((m: { code: string }) => m.code === '1.1.1').id;
    ids.m121 = pub.body.metrics.find((m: { code: string }) => m.code === '1.2.1').id;
    ids.m211 = pub.body.metrics.find((m: { code: string }) => m.code === '2.1.1').id;
    // Published means frozen.
    const frozen = await groupAdmin.post(`/accreditation/versions/${ids.v1}/criteria`, { code: '3', title: 'Research' });
    expect(frozen.status).toBe(409);
    expect(frozen.body.detail).toMatch(/frozen/);
    const m = pub.body.metrics.find((x: { code: string }) => x.code === '2.1.1');
    expect((await groupAdmin.patch(`/accreditation/metrics/${m.id}`, { title: 'Changed' }, m.version)).status).toBe(409);
    expect((await groupAdmin.del(`/accreditation/versions/${ids.v1}`, pub.body.version)).status).toBe(409);

    // A new manual is a new version, copied and then edited.
    const v2 = await groupAdmin.post(`/accreditation/frameworks/${ids.naac}/versions`, { label: '2024 manual', copyFrom: ids.v1 });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    ids.v2 = v2.body.id;
    expect(v2.body.copiedFrom).toBe(ids.v1);
    expect(v2.body.metrics.map((x: { code: string }) => x.code)).toEqual(['1.2.1', '1.1.1', '2.1.1']);
    const kiCopy = v2.body.criteria.find((c: { code: string }) => c.code === '1.1');
    const c1Copy = v2.body.criteria.find((c: { code: string }) => c.code === '1');
    expect(kiCopy.parentId).toBe(c1Copy.id);
    const m2 = v2.body.metrics.find((x: { code: string }) => x.code === '2.1.1');
    const edited = await groupAdmin.patch(`/accreditation/metrics/${m2.id}`, { title: 'Enrolment against sanctioned seats' }, m2.version);
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    // The old version keeps its own wording.
    expect((await groupAdmin.get(`/accreditation/versions/${ids.v1}`)).body.metrics.find((x: { code: string }) => x.code === '2.1.1').title).toBe('Enrolment percentage');
    // A draft can be deleted whole.
    const v3 = await groupAdmin.post(`/accreditation/frameworks/${ids.naac}/versions`, { label: 'scratch', copyFrom: ids.v1 });
    expect((await groupAdmin.del(`/accreditation/versions/${v3.body.id}`, v3.body.version)).status).toBe(204);
  });

  it('keeps an institution’s own framework to that institution and every framework inside its group', async () => {
    // An institution's coordinator sets up its own framework (NBA, per programme).
    const own = await iqac.post('/accreditation/frameworks', {
      groupId: w.groups.g1, institutionId: w.institutions.a, code: 'NBA', name: 'NBA Tier II', body: 'NBA', unit: 'programme',
    });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    ids.nba = own.body.id;
    // ...but not for another institution.
    expect(
      (await iqac.post('/accreditation/frameworks', { groupId: w.groups.g1, institutionId: w.institutions.b, code: 'NBA', name: 'NBA', body: 'NBA', unit: 'programme' })).status,
    ).toBe(404);

    const codes = async (c: Client, q = '') => ((await c.get(`/accreditation/frameworks${q}`)).body.data ?? []).map((f: { code: string }) => f.code).sort();
    expect(await codes(iqac)).toEqual(['NAAC', 'NBA']);
    expect(await codes(instB)).toEqual(['NAAC']);
    expect(await codes(instB, `?institutionId=${w.institutions.b}`)).toEqual(['NAAC']);
    expect(await codes(instC)).toEqual([]);
    expect((await instC.get(`/accreditation/frameworks/${ids.naac}`)).status).toBe(404);
    expect((await instB.get(`/accreditation/frameworks/${ids.nba}`)).status).toBe(404);
    expect((await instC.get(`/accreditation/versions/${ids.v1}`)).status).toBe(404);
    // Seeing a shared framework does not allow changing it.
    const naac = await iqac.get(`/accreditation/frameworks/${ids.naac}`);
    expect(naac.body.canManage).toBe(false);
    expect((await iqac.patch(`/accreditation/frameworks/${ids.naac}`, { name: 'Renamed' }, naac.body.version)).status).toBe(403);
    // Faculty have no accreditation access.
    expect((await faculty.get('/accreditation/frameworks')).status).toBe(403);
  });
});

describe('metric values, evidence and readiness (QAC-02)', () => {
  it('records draft values by the metric’s type, finalises and reopens them', async () => {
    const base = { institutionId: w.institutions.a, academicYearId: ids.year };
    // Not against a draft version.
    const draft = (await groupAdmin.get(`/accreditation/versions/${ids.v2}`)).body.metrics[0].id;
    expect((await putValue(iqac, { ...base, metricId: draft, value: 5 })).status).toBe(409);
    // The value must fit the metric.
    expect((await putValue(iqac, { ...base, metricId: ids.m111, value: 120 })).status).toBe(422);
    expect((await putValue(iqac, { ...base, metricId: ids.m111, value: 'eighty' })).status).toBe(422);
    expect((await putValue(iqac, { ...base, metricId: ids.m111, value: 72.5 }).then((r) => r.status))).toBe(200);
    const again = await putValue(iqac, { ...base, metricId: ids.m111, value: 75 });
    expect(again.status).toBe(428);
    let ws = await workspace(iqac, ids.v1);
    const v = ws.byCode['1.1.1'].value!;
    expect(v.numberValue).toBe(72.5);
    const changed = await putValue(iqac, { ...base, metricId: ids.m111, value: 75, notes: 'From the BoS minutes' }, v.version);
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.numberValue).toBe(75);
    expect((await putValue(iqac, { ...base, metricId: ids.m121, value: 'Structured feedback from students, teachers and employers, analysed each year.' })).status).toBe(200);
    // Not per programme for an institution-level framework.
    expect((await putValue(iqac, { ...base, programmeId: ids.programme, metricId: ids.m211, value: 3 })).status).toBe(422);

    const fin = await iqac.postIf(`/accreditation/values/${changed.body.id}/finalise`, changed.body.version);
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body.status).toBe('final');
    expect(fin.body.finalisedBy).toBe('Isha IQAC');
    expect((await putValue(iqac, { ...base, metricId: ids.m111, value: 80 }, fin.body.version)).status).toBe(409);
    // HOD reads but does not record or finalise.
    expect((await workspace(hod, ids.v1)).byCode['1.1.1'].value?.status).toBe('final');
    expect((await putValue(hod, { ...base, metricId: ids.m211, value: 3 })).status).toBe(403);
    expect((await hod.postIf(`/accreditation/values/${fin.body.id}/finalise`, fin.body.version)).status).toBe(403);
    // Another institution's data stays out of reach.
    expect((await instB.get(`/accreditation/workspace?versionId=${ids.v1}&institutionId=${w.institutions.a}&academicYearId=${ids.year}`)).status).toBe(404);
    expect((await putValue(instB, { ...base, metricId: ids.m211, value: 3 })).status).toBe(404);
    expect((await instC.postIf(`/accreditation/values/${fin.body.id}/reopen`, fin.body.version)).status).toBe(404);
    // Institution B records its own value for the shared metric, separately.
    expect((await putValue(instB, { institutionId: w.institutions.b, academicYearId: ids.yearB, metricId: ids.m111, value: 40 })).status).toBe(200);
    ws = await workspace(iqac, ids.v1);
    expect(ws.byCode['1.1.1'].value?.numberValue).toBe(75);
  });

  it('uploads evidence, links it to metrics and years, and works out readiness', async () => {
    // Only someone who records accreditation data uploads for the institution.
    expect((await upload(instB, w.institutions.a, PDF, 'bos.pdf')).status).toBe(404);
    expect((await upload(hod, w.institutions.a, PDF, 'bos.pdf')).status).toBe(403);
    expect((await upload(iqac, w.institutions.a, Buffer.from([0xff, 0xfe, 0x00, 0xc3]), 'x.bin')).status).toBe(422);
    const f = await upload(iqac, w.institutions.a, PDF, 'BoS minutes 2025.pdf');
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    expect(f.body.kind).toBe('pdf');
    const e = await iqac.post('/accreditation/evidence', {
      institutionId: w.institutions.a, academicYearId: ids.year, title: 'Board of Studies minutes', fileId: f.body.id, metricIds: [ids.m111, ids.m121],
    });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    expect(e.body.metrics.map((m: { code: string }) => m.code)).toEqual(['1.1.1', '1.2.1']);
    ids.evidence = e.body.id;
    // A file goes on one piece of evidence; evidence needs a file or a link.
    expect((await iqac.post('/accreditation/evidence', { institutionId: w.institutions.a, academicYearId: ids.year, title: 'Again', fileId: f.body.id })).status).toBe(409);
    expect((await iqac.post('/accreditation/evidence', { institutionId: w.institutions.a, academicYearId: ids.year, title: 'Nothing' })).status).toBe(422);
    const link = await iqac.post('/accreditation/evidence', {
      institutionId: w.institutions.a, academicYearId: ids.year, title: 'Enrolment report on the website', url: 'https://college.example.test/enrolment-2025', metricIds: [ids.m211],
    });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    // Not to another group's metric, and not into another institution's year.
    const other = await instC.post('/accreditation/evidence', {
      institutionId: w.institutions.c, academicYearId: ids.year, title: 'Mine', url: 'https://c.example.test/x', metricIds: [],
    });
    expect(other.status).toBe(404);
    const yearC = (await instC.post('/academic-years', { institutionId: w.institutions.c, label: 'AY-QC', startDate: '2025-06-01', endDate: '2026-05-31' })).body.id;
    const foreign = await instC.post('/accreditation/evidence', {
      institutionId: w.institutions.c, academicYearId: yearC, title: 'Mine', url: 'https://c.example.test/x', metricIds: [ids.m111],
    });
    expect(foreign.status).toBe(404);

    const file = await hod.agent.get(`/api/v1/accreditation/evidence/${ids.evidence}/file`).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    expect((await instB.get(`/accreditation/evidence/${ids.evidence}/file`)).status).toBe(404);

    const ws = await workspace(iqac, ids.v1);
    expect(ws.byCode['1.1.1'].evidence.map((x: { id: string }) => x.id)).toEqual([ids.evidence]);
    const byCode = Object.fromEntries((ws.readiness as { code: string }[]).map((r) => [r.code, r]));
    expect(byCode['1']).toMatchObject({ metrics: 2, withValue: 2, final: 1, withEvidence: 2, ready: 1 });
    expect(byCode['2']).toMatchObject({ metrics: 1, withValue: 0, final: 0, withEvidence: 1, ready: 0 });
    expect(ws.total).toMatchObject({ metrics: 3, ready: 1 });
    // Evidence for another year does not count.
    const list = await iqac.get(`/accreditation/evidence?institutionId=${w.institutions.a}&academicYearId=${ids.year}`);
    expect(list.body.data).toHaveLength(2);
    expect((await instB.get(`/accreditation/evidence?institutionId=${w.institutions.a}`)).status).toBe(404);

    // Evidence behind a final value stays until the value is reopened.
    expect((await iqac.del(`/accreditation/evidence/${ids.evidence}`, e.body.version)).status).toBe(409);
    const value = (await workspace(iqac, ids.v1)).byCode['1.1.1'].value!;
    const reopened = await iqac.postIf(`/accreditation/values/${value.id}/reopen`, value.version);
    expect(reopened.body.status).toBe('draft');
    const relinked = await iqac.put(`/accreditation/evidence/${ids.evidence}/metrics`, { metricIds: [ids.m121] });
    expect(relinked.status, JSON.stringify(relinked.body)).toBe(200);
    expect((await iqac.del(`/accreditation/evidence/${ids.evidence}`, relinked.body.version)).status).toBe(204);
  });

  it('records programme-level values for a programme framework and keeps a retired version read-only', async () => {
    const v = await iqac.post(`/accreditation/frameworks/${ids.nba}/versions`, { label: 'SAR 2023' });
    const d = await iqac.post(`/accreditation/versions/${v.body.id}/criteria`, { code: 'C3', title: 'Course Outcomes and Program Outcomes' });
    const crit = d.body.criteria[0].id;
    const withMetric = await iqac.post(`/accreditation/criteria/${crit}/metrics`, { code: '3.1', title: 'COs and CO-PO matrix in place', kind: 'qualitative', valueType: 'yes_no' });
    const pub = await iqac.postIf(`/accreditation/versions/${v.body.id}/publish`, withMetric.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    const metricId = pub.body.metrics[0].id;
    const base = { institutionId: w.institutions.a, academicYearId: ids.year, metricId };
    expect((await putValue(iqac, { ...base, value: true })).status).toBe(422);
    const r = await putValue(iqac, { ...base, programmeId: ids.programme, value: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const ws = await workspace(iqac, v.body.id, `&programmeId=${ids.programme}`);
    expect(ws.metrics[0].value.boolValue).toBe(true);

    const retired = await iqac.postIf(`/accreditation/versions/${v.body.id}/retire`, pub.body.version);
    expect(retired.body.status).toBe('retired');
    expect((await putValue(iqac, { ...base, programmeId: ids.programme, value: false }, r.body.version)).status).toBe(409);
    // A retired version cannot go back.
    expect((await iqac.postIf(`/accreditation/versions/${v.body.id}/publish`, retired.body.version)).status).toBe(409);

    // Every change is on the audit trail.
    const audited = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type in ('qa.metric_values', 'qa.framework_versions', 'qa.evidence') and group_id = $1`, [w.groups.g1])).rows[0].n,
    );
    expect(audited).toBeGreaterThan(5);
  });
});
