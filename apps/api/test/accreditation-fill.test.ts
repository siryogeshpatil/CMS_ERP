import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instC: Client;
let faculty: Client;
let ids: Record<string, string>;
const v: Record<string, string> = {};

type Source = { key: string; label: string; valueType: string; byProgramme: boolean };
type Metric = { id: string; code: string; source: string | null; version: number; value: { id: string; status: string; version: number; numberValue: number | null; notes: string } | null };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
});

afterAll(async () => {
  await t?.close();
});

const q = () => ({ versionId: v.version, institutionId: w.institutions.a, academicYearId: ids.year });
const workspace = async () => {
  const r = await instA.get(`/accreditation/workspace?versionId=${v.version}&institutionId=${w.institutions.a}&academicYearId=${ids.year}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return Object.fromEntries((r.body.metrics as Metric[]).map((m) => [m.code, m])) as Record<string, Metric>;
};

describe('metrics filled from data (QAC-03)', () => {
  it('links metrics of a published manual to data sources and fills every one for the year', async () => {
    const sources = (await instA.get('/accreditation/sources')).body as Source[];
    expect(sources.length).toBeGreaterThan(10);
    // The queries stay on the server.
    expect(JSON.stringify(sources)).not.toContain('select');

    const f = await groupAdmin.post('/accreditation/frameworks', { groupId: w.groups.g1, code: 'AQAR', name: 'Annual Quality Assurance Report', body: 'NAAC', unit: 'institution' });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    const ver = await groupAdmin.post(`/accreditation/frameworks/${f.body.id}/versions`, { label: '2025-26' });
    v.version = ver.body.id;
    let d = await groupAdmin.post(`/accreditation/versions/${v.version}/criteria`, { code: '1', title: 'Institutional data' });
    const crit = d.body.criteria[0].id;
    for (const [i, s] of sources.entries()) {
      d = await groupAdmin.post(`/accreditation/criteria/${crit}/metrics`, { code: `M${i + 1}`, title: s.label, kind: 'quantitative', valueType: s.valueType, seq: i });
      expect(d.status, JSON.stringify(d.body)).toBe(201);
    }
    d = await groupAdmin.post(`/accreditation/criteria/${crit}/metrics`, { code: 'Q1', title: 'Best practice', kind: 'qualitative', valueType: 'text', seq: 99 });
    const pub = await groupAdmin.postIf(`/accreditation/versions/${v.version}/publish`, d.body.version);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);

    // The link can be set on a published manual; nothing else about the metric can change there.
    const metrics = pub.body.metrics as Metric[];
    const byTitle = (title: string) => metrics.find((m) => (m as unknown as { title: string }).title === title)!;
    for (const s of sources) {
      const m = byTitle(s.label);
      const r = await groupAdmin.putIf(`/accreditation/metrics/${m.id}/source`, m.version, { source: s.key });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const m1 = byTitle(sources[0].label);
    expect((await groupAdmin.patch(`/accreditation/metrics/${m1.id}`, { title: 'Changed' }, m1.version + 1)).status).toBe(409);
    // The source must give what the metric takes, and must be one that is offered.
    const text = metrics.find((m) => m.code === 'Q1')!;
    expect((await groupAdmin.putIf(`/accreditation/metrics/${text.id}/source`, text.version, { source: 'students.admitted' })).status).toBe(422);
    expect((await groupAdmin.putIf(`/accreditation/metrics/${text.id}/source`, text.version, { source: 'nothing.here' })).status).toBe(422);
    // Only those who manage the framework link sources.
    expect((await instA.putIf(`/accreditation/metrics/${m1.id}/source`, m1.version + 1, { source: null })).status).toBe(403);

    // Filling needs the right to record data, for this institution only.
    expect((await faculty.post('/accreditation/fill', q())).status).toBe(403);
    // Another group cannot even see the institution.
    expect((await instC.post('/accreditation/fill', q())).status).toBe(404);
    const fill = await instA.post('/accreditation/fill', q());
    expect(fill.status, JSON.stringify(fill.body)).toBe(200);
    expect(fill.body.filled).toHaveLength(sources.length);
    expect(fill.body.skipped).toEqual([]);

    const ws = await workspace();
    const valueOf = (key: string) => ws[`M${sources.findIndex((s) => s.key === key) + 1}`].value!;
    // Three students admitted on 1 July 2026, all women; two published results, one a pass.
    expect(valueOf('students.admitted').numberValue).toBe(3);
    expect(valueOf('students.admitted').notes).toMatch(/^Filled from data on .*: Students admitted, AY-W\. 3 enrolments admitted/);
    expect(valueOf('students.admitted_female_percent').numberValue).toBe(100);
    expect(valueOf('results.declared').numberValue).toBe(2);
    expect(valueOf('results.pass_percent').numberValue).toBe(50);
    expect(valueOf('results.pass_percent').notes).toContain('1 passed of 2 results');
    expect(valueOf('results.pass_percent').status).toBe('draft');
    expect(ws.Q1.value).toBeNull();

    // A final value is kept as it is; a fresh fill updates the drafts.
    const fin = valueOf('students.admitted');
    const r = await instA.postIf(`/accreditation/values/${fin.id}/finalise`, fin.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await owner((c) => c.query(`update stu.enrolments set admitted_on = '2026-07-02' where id = $1`, [ids.Bala]));
    const again = await instA.post('/accreditation/fill', q());
    expect(again.body.skipped).toEqual([{ code: ws[`M${sources.findIndex((s) => s.key === 'students.admitted') + 1}`].code, reason: 'its value is final; reopen it to fill it again' }]);
    expect(again.body.filled).toHaveLength(sources.length - 1);

    // Filling is on the audit trail.
    const n = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'qa.metric_values' and group_id = $1`, [w.groups.g1])).rows[0].n);
    expect(n).toBeGreaterThanOrEqual(sources.length);
  });

  it('counts the whole institution for a coordinator who cannot open student or staff records', async () => {
    const coordinator = await owner(async (c) => {
      const email = `iqac-fill.${w.suffix.toLowerCase()}@example.test`;
      const id = (
        await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Isha IQAC', password_hash from iam.users where id = $2 returning id`, [email, w.users.facultyA.id])
      ).rows[0].id;
      await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
        id, await w.roleId('iqac_coordinator'), w.groups.g1, w.institutions.a,
      ]);
      return { id, email };
    });
    const iqac = await Client.signIn(t, coordinator);
    expect((await iqac.get(`/students?institutionId=${w.institutions.a}`)).status).toBe(403);
    const r = await iqac.post('/accreditation/fill', q());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const pass = r.body.filled.find((x: { detail: string }) => x.detail.includes('passed of'));
    expect(pass).toMatchObject({ value: 50, detail: '1 passed of 2 results' });
  });

  it('exports the year’s data as a spreadsheet and a PDF', async () => {
    const base = `/accreditation/export?versionId=${v.version}&institutionId=${w.institutions.a}&academicYearId=${ids.year}`;
    const x = await instA.agent.get(`/api/v1${base}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    expect(x.headers['content-disposition']).toMatch(/attachment; filename="annual-quality-assurance-report-2025-26-.*\.xlsx"/);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const csv = await instA.get(`${base}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Students admitted');
    expect(csv.text).toContain('Filled from data');
    const pdf = await instA.get(`${base}&format=pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    // Another group's administrator cannot export this institution's data.
    expect((await instC.get(`${base}&format=csv`)).status).toBe(404);
    const n = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where action = 'qa.data_exported' and entity_id = $1`, [v.version])).rows[0].n);
    expect(n).toBe(3);
  });
});
