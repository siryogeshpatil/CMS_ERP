import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

// Faculty A keeps a doctorate in My HR and attaches the degree certificate; HR verifies it and can
// open the file; a new file clears the verification. Medical leave over two days needs a document:
// Faculty A applies for three days, attaches a certificate, and the head of department sees it.
let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (s: string, n: number) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));

const send = (c: Client, path: string, body: Buffer, name: string, version?: number) => {
  const r = c.agent.post(`/api/v1${path}`).set('X-CSRF-Token', c.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', name);
  if (version !== undefined) r.set('If-Match', `"${version}"`);
  return r.send(body);
};
const fetchFile = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  await owner(async (c) => {
    ids.faculty = (
      await c.query(
        `insert into hrm.staff (group_id, institution_id, user_id, employee_code, department_id, category, employment, designation, joined_on)
         values ($1, $2, $3, 'D-1', $4, 'teaching', 'permanent', 'Assistant Professor', '2018-06-01') returning id`,
        [w.groups.g1, w.institutions.a, w.users.facultyA.id, w.departments.a],
      )
    ).rows[0].id;
  });
});
afterAll(() => t?.close());

describe('staff documents', () => {
  it('keeps a certificate on a qualification, and a new file needs verifying again', async () => {
    const q = await faculty.post(`/me/hr/${ids.faculty}/records/qualifications`, { level: 'doctorate', degree: 'PhD', subject: 'Commerce', awardedBy: 'University of Pune', year: 2019 });
    expect(q.status).toBe(201);
    expect(q.body.file).toBeNull();
    const path = `/me/hr/records/qualifications/${q.body.id}/file`;
    expect((await send(faculty, path, Buffer.from('hello'), 'x.txt', q.body.version)).status).toBe(422);
    expect((await send(faculty, path, PDF, 'PhD.pdf', q.body.version + 5)).status).toBe(412);
    const up = await send(faculty, path, PDF, 'PhD degree.pdf', q.body.version);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.file).toMatchObject({ name: 'PhD degree.pdf', sizeBytes: PDF.length });

    const hr = `/staff-records/qualifications/${q.body.id}`;
    expect((await send(instB, `${hr}/file`, PDF, 'x.pdf', up.body.version)).status).toBe(404);
    expect((await fetchFile(instB, `${hr}/file`)).status).toBe(404);
    const file = await fetchFile(instA, `${hr}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(Buffer.from(file.body).equals(PDF)).toBe(true);
    expect((await fetchFile(faculty, path)).status).toBe(200);

    const v = await instA.postIf(`${hr}/verify`, up.body.version, { verified: true });
    expect(v.body.verifiedAt).not.toBeNull();
    const again = await send(faculty, path, PNG, 'scan.png', v.body.version);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ verifiedAt: null, file: { name: 'scan.png' } });
    const own = (await fetchFile(faculty, path)).body as Buffer;
    expect(Buffer.from(own).equals(PNG)).toBe(true);

    // The audit log keeps the file's name and checksum, not where it is stored.
    const log = await owner((c) => c.query(`select after from ops.audit_logs where entity_type = 'hrm.qualifications' and entity_id = $1 order by at desc limit 1`, [q.body.id]));
    expect(log.rows[0].after).toMatchObject({ file_name: 'scan.png' });
    expect(log.rows[0].after).not.toHaveProperty('file_storage_key');
  });

  it('asks for a document on longer medical leave and lets the approver open it', async () => {
    const lt = await instA.post('/leave-types', { institutionId: w.institutions.a, code: 'ML', name: 'Medical leave', annualQuota: 10, documentAfterDays: 2 });
    expect(lt.status, JSON.stringify(lt.body)).toBe(201);
    expect(lt.body.documentAfterDays).toBe(2);
    let m = new Date(Date.now() + 14 * 86_400_000);
    while (m.getUTCDay() !== 1) m = new Date(m.getTime() + 86_400_000);
    const monday = iso(m);
    const r = await faculty.post(`/me/hr/${ids.faculty}/leave`, { leaveTypeId: lt.body.id, fromDate: monday, toDate: plus(monday, 2), reason: 'Fever' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ documentNeeded: true, file: null });

    expect((await send(instB, `/leave-requests/${r.body.id}/file`, PDF, 'x.pdf')).status).toBe(404);
    expect((await send(hod, `/leave-requests/${r.body.id}/file`, PDF, 'x.pdf')).status).toBe(403);
    const up = await send(faculty, `/me/hr/leave/${r.body.id}/file`, PDF, 'Medical certificate.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.file).toMatchObject({ name: 'Medical certificate.pdf' });

    const list = await hod.get(`/leave-requests?institutionId=${w.institutions.a}&status=pending`);
    expect(list.body.data.find((x: { id: string }) => x.id === r.body.id)).toMatchObject({ documentNeeded: true, file: { name: 'Medical certificate.pdf' } });
    expect((await fetchFile(hod, `/leave-requests/${r.body.id}/file`)).status).toBe(200);
    expect((await fetchFile(instB, `/leave-requests/${r.body.id}/file`)).status).toBe(404);
    // Someone else's leave is not theirs to open through My HR.
    expect((await fetchFile(hod, `/me/hr/leave/${r.body.id}/file`)).status).toBe(404);

    expect((await faculty.post(`/me/hr/leave/${r.body.id}/withdraw`, {})).status).toBe(200);
    expect((await send(faculty, `/me/hr/leave/${r.body.id}/file`, PNG, 'late.png')).status).toBe(409);
    // HR can still add one to approved leave.
    const hr = await instA.post('/leave-requests', { staffId: ids.faculty, leaveTypeId: lt.body.id, fromDate: plus(monday, 7), toDate: plus(monday, 7), reason: 'Clinic visit' });
    expect(hr.status, JSON.stringify(hr.body)).toBe(201);
    expect(hr.body.documentNeeded).toBe(false);
    expect((await send(instA, `/leave-requests/${hr.body.id}/file`, PNG, 'slip.png')).status).toBe(200);
  });
});
