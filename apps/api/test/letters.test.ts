import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let asha: Client;
let ids: Record<string, string>;
let enrolmentNo: string;

const act = (c: Client, r: { id: string; version: number }, action: string) =>
  c.agent.post(`/api/v1/requests/${r.id}/actions`).set('X-CSRF-Token', c.csrf).set('If-Match', `"${r.version}"`).send({ action });
const pdf = (c: Client, id: string) =>
  c.agent
    .get(`/api/v1/requests/${id}/letter`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

const BODY = `This is to certify that {{ name }} (enrolment no. {{enrolment_no}}) is a bonafide student of {{institution}}, studying in {{programme}}, batch {{batch}}.

This certificate is issued on request for: {{details}}`;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  const email = `asha.${w.suffix.toLowerCase()}@student.test`;
  const studentId = await owner(async (c) => {
    const e = (await c.query('select student_id, enrolment_no::text from stu.enrolments where id = $1', [ids.Asha])).rows[0];
    enrolmentNo = e.enrolment_no;
    await c.query('update stu.students set email = $2 where id = $1', [e.student_id, email]);
    ids.office = (await c.query(`select id from iam.roles where group_id is null and code = 'institution_admin'`)).rows[0].id;
    return e.student_id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
  const wf = await instA.post('/workflows', { institutionId: w.institutions.a, name: 'Office check', steps: [{ name: 'Office', roleId: ids.office, scope: 'institution', slaHours: 24 }] });
  expect(wf.status, JSON.stringify(wf.body)).toBe(201);
  ids.wf = wf.body.id;
});

afterAll(() => t?.close());

describe('certificates and letters from approved requests (WFL-01)', () => {
  it('lets a request type carry a letter template, checking its placeholders', async () => {
    const base = { institutionId: w.institutions.a, name: 'Bonafide certificate', workflowId: ids.wf, requesters: 'students' };
    const bad = await instA.post('/request-types', { ...base, letterTitle: 'Bonafide certificate', letterBody: 'Certified that {{nmae}} studies here.', signatory: 'Principal' });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('{{nmae}}');
    expect((await instA.post('/request-types', { ...base, letterTitle: 'Bonafide certificate', letterBody: BODY })).status).toBe(422);
    const ok = await instA.post('/request-types', { ...base, letterTitle: 'Bonafide certificate', letterBody: BODY, signatory: 'Principal' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ letterTitle: 'Bonafide certificate', signatory: 'Principal' });
    expect(ok.body.letterBody).toContain('{{name}} (enrolment');
    ids.bonafide = ok.body.id;
    ids.plain = (await instA.post('/request-types', { ...base, name: 'Library no-dues' })).body.id;
  });

  it('issues a numbered letter, filled from the requester\'s records, once the request is approved', async () => {
    const r = (await asha.post('/requests', { requestTypeId: ids.bonafide, title: 'Bonafide for scholarship', details: 'a state scholarship application' })).body;
    expect(r.letter).toBeNull();
    expect((await pdf(asha, r.id)).status).toBe(404);
    const done = await act(instA, r, 'approve');
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.status).toBe('approved');
    const year = new Date().getFullYear();
    expect(done.body.letter).toMatchObject({ title: 'Bonafide certificate' });
    expect(done.body.letter.number).toMatch(new RegExp(`/LTR/${year}/00001$`));

    const body = await owner(async (c) => (await c.query('select body from wfl.letters where request_id = $1', [r.id])).rows[0].body as string);
    expect(body).toContain(`(enrolment no. ${enrolmentNo})`);
    expect(body).toContain('This certificate is issued on request for: a state scholarship application');
    expect(body).not.toContain('{{');

    const file = await pdf(asha, r.id);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain(`LTR-${year}-00001.pdf`);
    const text = (file.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain(enrolmentNo);
    expect(text).toContain('(Principal)');

    // The office that approved it can download it; another institution and other staff cannot.
    expect((await pdf(instA, r.id)).status).toBe(200);
    expect((await pdf(instB, r.id)).status).toBe(404);
    expect((await pdf(faculty, r.id)).status).toBe(404);
    ids.first = r.id;

    // Anyone holding the letter can check it online with the code printed on it.
    const l = (await owner((c) => c.query('select number, verify_code as code from wfl.letters where request_id = $1', [r.id]))).rows[0];
    expect(text).toContain(`check code ${l.code}`);
    const v = await request(t.http).get('/api/v1/public/verify').query({ number: l.number, code: l.code });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body).toMatchObject({ kind: 'letter', number: l.number, title: 'Bonafide certificate', issuedTo: expect.stringContaining('Asha'), cancelled: false });
  });

  it('freezes an issued letter, numbers the next one in turn, and issues none for rejected requests or types without a letter', async () => {
    const type = ((await instA.get(`/request-types?institutionId=${w.institutions.a}`)).body.data as { id: string; name: string; version: number }[]).find((x) => x.id === ids.bonafide)!;
    const edit = await instA.agent
      .patch(`/api/v1/request-types/${ids.bonafide}`)
      .set('X-CSRF-Token', instA.csrf)
      .set('If-Match', `"${type.version}"`)
      .send({ name: type.name, description: '', workflowId: ids.wf, requesters: 'students', letterTitle: 'Bonafide', letterBody: 'Changed text for {{name}}.', signatory: 'Registrar' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const first = await owner(async (c) => (await c.query('select body, signatory from wfl.letters where request_id = $1', [ids.first])).rows[0]);
    expect(first.signatory).toBe('Principal');
    expect(first.body).toContain('bonafide student');

    const second = (await asha.post('/requests', { requestTypeId: ids.bonafide, title: 'Bonafide for bus pass', details: 'bus pass' })).body;
    const approved = (await act(instA, second, 'approve')).body;
    expect(approved.letter.number).toMatch(/\/00002$/);
    expect(approved.letter.title).toBe('Bonafide');

    const rejected = (await asha.post('/requests', { requestTypeId: ids.bonafide, title: 'Another', details: 'x' })).body;
    expect((await instA.agent.post(`/api/v1/requests/${rejected.id}/actions`).set('X-CSRF-Token', instA.csrf).set('If-Match', `"${rejected.version}"`).send({ action: 'reject', comment: 'Duplicate.' })).status).toBe(200);
    expect((await instA.get(`/requests/${rejected.id}`)).body.letter).toBeNull();

    const plain = (await asha.post('/requests', { requestTypeId: ids.plain, title: 'No dues', details: 'x' })).body;
    expect((await act(instA, plain, 'approve')).body).toMatchObject({ status: 'approved', letter: null });
  });

  it('keeps letters read-only and audited', async () => {
    await owner(async (c) => {
      const a = (await c.query(`select count(*)::int as n from ops.audit_logs where entity_type = 'wfl.letters'`)).rows[0].n;
      expect(a).toBeGreaterThanOrEqual(2);
      const g = (await c.query(`select privilege_type from information_schema.role_table_grants where table_schema = 'wfl' and table_name = 'letters' and grantee = 'ucmaqs_app'`)).rows;
      expect(g.map((x) => x.privilege_type)).toEqual(['SELECT']);
    });
  });
});
