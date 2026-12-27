import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { makePng } from './png';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let hod: Client;
const ids: Record<string, string> = {};

const pdf = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const text = (r: { body: unknown }) => (r.body as Buffer).toString('latin1');
const pages = (b: string) => (b.match(/\/Type \/Page\b/g) ?? []).length;
const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });
const putPhoto = (c: Client, id: string, version: number, body: Buffer, name = 'photo.png') =>
  c.agent
    .post(`/api/v1/staff/${id}/photo`)
    .set('X-CSRF-Token', c.csrf).set('If-Match', `"${version}"`).set('Content-Type', 'application/octet-stream').set('X-File-Name', name)
    .send(body);

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  hod = await Client.signIn(t, w.users.hodA);
  const f = await instA.post('/staff', {
    institutionId: w.institutions.a, email: w.users.facultyA.email, employeeCode: 'T-101', departmentId: w.departments.a, category: 'teaching',
    employment: 'permanent', designation: 'Assistant Professor', joinedOn: '2020-06-15',
  });
  expect(f.status, JSON.stringify(f.body)).toBe(201);
  ids.faculty = f.body.id;
  const h = await instA.post('/staff', {
    institutionId: w.institutions.a, email: w.users.hodA.email, employeeCode: 'T-102', departmentId: w.departments.a, category: 'teaching',
    employment: 'permanent', designation: 'Associate Professor', joinedOn: '2012-07-01',
  });
  ids.hod = h.body.id;
});
afterAll(() => t?.close());

describe('staff identity cards', () => {
  it('prints one card or everyone working at the institution, inside the institution only', async () => {
    const one = await pdf(instA, `/staff/${ids.faculty}/identity-card`);
    expect(one.status).toBe(200);
    expect(one.headers['content-disposition']).toBe('attachment; filename="identity-card-T-101.pdf"');
    const body = text(one);
    expect(body).toContain('(Staff identity card)');
    expect(body).toContain('(Assistant Professor)');
    expect(body).toContain('(T-101)');
    expect(body).toContain('valid while working here');
    expect(pages(body)).toBe(1);

    const all = await pdf(instA, `/staff-identity-cards?institutionId=${w.institutions.a}`);
    expect(all.status).toBe(200);
    expect(pages(text(all))).toBe(2);
    expect(pages(text(await pdf(instA, `/staff-identity-cards?institutionId=${w.institutions.a}&departmentId=${w.departments.a}`)))).toBe(2);

    expect((await pdf(instB, `/staff/${ids.faculty}/identity-card`)).status).toBe(404);
    expect((await pdf(instB, `/staff-identity-cards?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await pdf(faculty, `/staff/${ids.hod}/identity-card`)).status).toBe(403);

    const logged = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where action = 'hrm.identity_cards_printed'`)).rows[0].n);
    expect(logged).toBe(3);
  });

  it('prints the photo HR keeps, and only a JPEG or PNG is accepted', async () => {
    const s = (await instA.get(`/staff/${ids.faculty}`)).body;
    expect(s.photoUploadedAt).toBeNull();
    expect((await putPhoto(instA, ids.faculty, s.version, Buffer.from('%PDF-1.4\n%%EOF\n'), 'scan.pdf')).status).toBe(422);
    const other = await putPhoto(instB, ids.faculty, s.version, makePng(6, 8, 2, [0, 2]));
    expect(other.status, JSON.stringify(other.body)).toBe(404);
    expect((await putPhoto(faculty, ids.faculty, s.version, makePng(6, 8, 2, [0, 2]))).status).toBe(403);
    expect((await putPhoto(instA, ids.faculty, s.version + 5, makePng(6, 8, 2, [0, 2]))).status).toBe(412);

    const up = await putPhoto(instA, ids.faculty, s.version, makePng(6, 8, 2, [0, 2]));
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.version).toBe(s.version + 1);
    expect((await instA.get(`/staff/${ids.faculty}`)).body.photoUploadedAt).not.toBeNull();
    const photo = await pdf(instA, `/staff/${ids.faculty}/photo`);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toBe('image/png');

    const card = text(await pdf(instA, `/staff/${ids.faculty}/identity-card`));
    expect(card).toContain('/Im1 Do');
    expect(card).toContain('/Subtype /Image /Width 6 /Height 8');

    // Replacing the photo removes the old file from the store.
    const before = await owner(async (c) => (await c.query('select photo_storage_key as k from hrm.staff where id = $1', [ids.faculty])).rows[0].k);
    expect((await putPhoto(instA, ids.faculty, up.body.version, makePng(4, 4, 2, [0]))).status).toBe(200);
    const after = await owner(async (c) => (await c.query('select photo_storage_key as k from hrm.staff where id = $1', [ids.faculty])).rows[0].k);
    expect(after).not.toBe(before);
  });

  it('lets staff download their own card, which checks as valid only while they work here', async () => {
    const mine = await pdf(faculty, `/me/hr/${ids.faculty}/identity-card`);
    expect(mine.status).toBe(200);
    expect((await pdf(faculty, `/me/hr/${ids.hod}/identity-card`)).status).toBe(404);

    const code = (await owner((c) => c.query('select card_code from hrm.staff where id = $1', [ids.faculty]))).rows[0].card_code as string;
    expect(code).toMatch(/^[0-9A-F]{12}$/);
    expect(text(mine)).toContain(`Check code ${code}`);
    const ok = await check('t-101', code.toLowerCase());
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      kind: 'identity card', number: 'T-101', title: 'Staff identity card', issuedTo: 'faculty-a', cancelled: false,
      details: { Designation: 'Assistant Professor', Department: 'Commerce', Status: 'Working here' },
    });
    expect((await check('T-101', '000000000000')).status).toBe(404);

    // Relieved: the card checks as no longer valid, and none is printed.
    const s = (await instA.get(`/staff/${ids.hod}`)).body;
    const rel = await instA.postIf(`/staff/${ids.hod}/relieve`, s.version, { relievedOn: '2026-12-01', reason: 'Retired after long service' });
    expect(rel.status, JSON.stringify(rel.body)).toBe(200);
    const hodCode = (await owner((c) => c.query('select card_code from hrm.staff where id = $1', [ids.hod]))).rows[0].card_code as string;
    expect((await check('T-102', hodCode)).body).toMatchObject({ cancelled: true, cancelledOn: '2026-12-01', details: { Status: 'No longer working here' } });
    expect((await pdf(instA, `/staff/${ids.hod}/identity-card`)).status).toBe(409);
    expect((await pdf(hod, `/me/hr/${ids.hod}/identity-card`)).status).toBe(409);
    expect(pages(text(await pdf(instA, `/staff-identity-cards?institutionId=${w.institutions.a}`)))).toBe(1);
  });
});
