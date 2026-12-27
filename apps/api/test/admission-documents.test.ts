import supertest from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let groupAdmin: Client;
let instA: Client;
let instB: Client;
const ids: Record<string, string> = {};
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const rules = {
  version: 1,
  inputs: [{ key: 'hsc', label: 'HSC percentage', max: 100 }],
  eligibility: { minimums: [] },
  merit: { components: [{ input: 'hsc', weight: 100 }], tieBreakers: ['date_of_birth_older_first'] },
  documents: [
    { code: 'marksheet', label: 'HSC marksheet' },
    { code: 'caste', label: 'Caste certificate', categories: ['SC'] },
    { code: 'photo', label: 'Photograph', required: false },
  ],
};
const pub = () => supertest(t.app.getHttpServer());
const upload = (no: string, token: string, code: string, body: Buffer, name: string) =>
  pub().post(`/api/v1/public/application-documents?no=${no}&token=${token}&code=${code}`).set('Content-Type', 'application/octet-stream').set('X-File-Name', name).send(body);
const officeUpload = (c: Client, app: string, code: string, body: Buffer, name: string) =>
  c.agent.post(`/api/v1/applications/${app}/documents?code=${code}`).set('X-CSRF-Token', c.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', name).send(body);
const status = (no: string, token: string) => pub().get(`/api/v1/public/application-documents?no=${no}&token=${token}`);
type Doc = { code: string; label: string; required: boolean; file: { id: string; status: string; note: string | null; uploadedVia: string } | null };

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University A') returning id`, [`UD${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'R1', name: 'Regulation one' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-06-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, pv.body.version);
  ids.pv = pv.body.id;
  ids.batch = (await instA.post('/batches', { programmeVersionId: ids.pv, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;
  ids.open = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'OPEN', name: 'Open' })).body.id;
  ids.sc = (await groupAdmin.post('/reservation-categories', { groupId: w.groups.g1, code: 'SC', name: 'Scheduled Caste' })).body.id;
  ids.head = (await instA.post('/fee-heads', { institutionId: w.institutions.a, code: 'ADMFEE', name: 'Admission fee', refundable: false })).body.id;
  ids.headB = (await instB.post('/fee-heads', { institutionId: w.institutions.b, code: 'ADMFEE', name: 'Admission fee', refundable: false })).body.id;
});
afterAll(() => t.close());

describe('cycle settings', () => {
  it('takes a list of documents and an admission fee charged to a fee head of the same college', async () => {
    const base = {
      programmeVersionId: ids.pv, batchId: ids.batch, code: 'BCOM-26', name: 'BCom admissions 2026',
      opensOn: day(-1), closesOn: day(30), acceptsPublic: true, noticeVersion: 'ADM-N1', rules,
    };
    const dup = await instA.post('/admission-cycles', { ...base, rules: { ...rules, documents: [rules.documents[0], rules.documents[0]] } });
    expect(dup.status).toBe(422);
    const badCat = await instA.post('/admission-cycles', { ...base, rules: { ...rules, documents: [{ code: 'x1', label: 'X', categories: ['nope'] }] } });
    expect(badCat.status).toBe(422);
    expect((await instA.post('/admission-cycles', { ...base, admissionFee: 2500 })).status).toBe(422); // a fee needs a head
    const other = await instA.post('/admission-cycles', { ...base, admissionFee: 2500, feeHeadId: ids.headB });
    expect(other.status).toBe(422);
    const c = await instA.post('/admission-cycles', { ...base, admissionFee: 2500, feeHeadId: ids.head, feeDueDays: 10 });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ admissionFee: 2500, feeHeadId: ids.head, feeDueDays: 10 });
    ids.cycle = c.body.id;
    await instA.put(`/admission-cycles/${ids.cycle}/seats`, { seats: [{ categoryId: null, seats: 5 }] });
    expect((await instA.postIf(`/admission-cycles/${ids.cycle}/status`, c.body.version, { status: 'open' })).status).toBe(200);

    const listed = (await pub().get('/api/v1/public/admission-cycles')).body.data.find((x: { id: string }) => x.id === ids.cycle);
    expect(listed.documents.map((d: { code: string }) => d.code)).toEqual(['marksheet', 'caste', 'photo']);
  });
});

describe('applicant uploads', () => {
  it('asks each applicant only for the documents of their category and takes PDF, PNG or JPEG files', async () => {
    const apply = async (firstName: string, categoryId: string) => {
      const r = await pub().post(`/api/v1/public/admission-cycles/${ids.cycle}/applications`)
        .send({ firstName, gender: 'female', dateOfBirth: '2006-05-01', consentGivenBy: 'self', categoryId, inputs: { hsc: 80 } });
      expect(r.status).toBe(201);
      return r.body as { applicationNo: string; trackingToken: string };
    };
    const sc = await apply('Sana', ids.sc);
    const open = await apply('Om', ids.open);
    ids.scNo = sc.applicationNo; ids.scToken = sc.trackingToken; ids.openNo = open.applicationNo; ids.openToken = open.trackingToken;

    const s = (await status(sc.applicationNo, sc.trackingToken)).body;
    expect(s).toMatchObject({ canUpload: true, fee: null, admissionFee: 2500 });
    expect(s.documents.map((d: Doc) => [d.code, d.required, d.file])).toEqual([['caste', true, null], ['marksheet', true, null], ['photo', false, null]]);
    expect((await status(open.applicationNo, open.trackingToken)).body.documents.map((d: Doc) => d.code)).toEqual(['marksheet', 'photo']);
    expect((await status(sc.applicationNo, 'wrong-token-value')).status).toBe(404);

    expect((await upload(open.applicationNo, open.trackingToken, 'caste', PDF, 'caste.pdf')).status).toBe(422); // not asked of OPEN
    expect((await upload(sc.applicationNo, sc.trackingToken, 'marksheet', Buffer.from('hello'), 'm.txt')).status).toBe(422);
    expect((await upload(sc.applicationNo, 'wrong-token-value', 'marksheet', PDF, 'm.pdf')).status).toBe(404);
    const up = await upload(sc.applicationNo, sc.trackingToken, 'marksheet', PDF, 'HSC marksheet.pdf');
    expect(up.status).toBe(200);
    const m = up.body.documents.find((d: Doc) => d.code === 'marksheet');
    expect(m.file).toMatchObject({ status: 'uploaded', uploadedVia: 'applicant', name: 'HSC marksheet.pdf' });
    const back = await pub().get(`/api/v1/public/application-documents/${m.file.id}/file?no=${sc.applicationNo}&token=${sc.trackingToken}`).buffer(true);
    expect(back.status).toBe(200);
    expect(Buffer.from(back.body).equals(PDF)).toBe(true);
    expect((await pub().get(`/api/v1/public/application-documents/${m.file.id}/file?no=${open.applicationNo}&token=${open.trackingToken}`)).status).toBe(404);
  });
});

describe('office review', () => {
  it('turns a document down with a reason, takes the replacement and verifies only once required documents are accepted', async () => {
    const app = (await instA.get(`/applications?cycleId=${ids.cycle}&q=Sana`)).body.data[0];
    ids.app = app.id;
    expect((await instB.get(`/applications/${app.id}/documents`)).status).toBe(404);
    expect((await officeUpload(instB, app.id, 'caste', PDF, 'c.pdf')).status).toBe(404);

    let docs = await instA.get(`/applications/${app.id}/documents`);
    const mark = (docs.body.data as Doc[]).find((d) => d.code === 'marksheet')!.file!;
    expect((await instA.postIf(`/applications/${app.id}/documents/${mark.id}/reject`, docs.body.versions[mark.id], {})).status).toBe(422);
    const rej = await instA.postIf(`/applications/${app.id}/documents/${mark.id}/reject`, docs.body.versions[mark.id], { note: 'The scan is unreadable' });
    expect(rej.status).toBe(200);
    expect((await status(ids.scNo, ids.scToken)).body.documents.find((d: Doc) => d.code === 'marksheet').file).toMatchObject({ status: 'rejected', note: 'The scan is unreadable' });

    const verify = await instA.postIf(`/applications/${app.id}/actions`, app.version, { action: 'verify' });
    expect(verify.status).toBe(409);
    expect(verify.body.detail).toMatch(/Caste certificate.*HSC marksheet|HSC marksheet.*Caste certificate/);

    expect((await upload(ids.scNo, ids.scToken, 'marksheet', PNG, 'marksheet.png')).status).toBe(200);
    expect((await officeUpload(instA, app.id, 'caste', PDF, 'caste certificate.pdf')).status).toBe(200);
    docs = await instA.get(`/applications/${app.id}/documents`);
    const files = Object.fromEntries((docs.body.data as Doc[]).map((d) => [d.code, d.file!]));
    expect(files.marksheet).toMatchObject({ status: 'uploaded', uploadedVia: 'applicant' });
    expect(files.caste).toMatchObject({ status: 'uploaded', uploadedVia: 'office' });
    for (const code of ['marksheet', 'caste']) {
      const r = await instA.postIf(`/applications/${app.id}/documents/${files[code].id}/accept`, docs.body.versions[files[code].id]);
      expect(r.status, code).toBe(200);
    }
    expect((await instA.postIf(`/applications/${app.id}/documents/${files.caste.id}/accept`, docs.body.versions[files.caste.id] + 1)).status).toBe(409);
    expect((await upload(ids.scNo, ids.scToken, 'caste', PDF, 'again.pdf')).status).toBe(409); // already accepted
    const file = await instA.agent.get(`/api/v1/applications/${app.id}/documents/${files.marksheet.id}/file`).buffer(true);
    expect(Buffer.from(file.body).equals(PNG)).toBe(true);

    const ok = await instA.postIf(`/applications/${app.id}/actions`, app.version, { action: 'verify' });
    expect(ok.status).toBe(200);
    ids.appVersion = String(ok.body.version);

    const audit = await owner(async (c) =>
      (await c.query(`select action from ops.audit_logs where entity_type = 'adm.application_documents' and entity_id = $1 order by at`, [files.caste.id])).rows,
    );
    expect(audit.map((r) => r.action)).toEqual(['insert', 'update']);
  });
});

describe('admission fee', () => {
  it('raises the admission fee when the applicant is enrolled and shows it on the tracking page', async () => {
    const cyc = (await instA.get(`/admission-cycles/${ids.cycle}`)).body;
    expect((await instA.postIf(`/admission-cycles/${ids.cycle}/status`, cyc.version, { status: 'closed' })).status).toBe(200);
    expect((await instA.post(`/admission-cycles/${ids.cycle}/merit-list`)).status).toBe(200);
    expect((await instA.post(`/admission-cycles/${ids.cycle}/allot`)).body.offered).toBe(1);
    const app = (await instA.get(`/applications/${ids.app}`)).body;
    expect(app.status).toBe('offered');
    // The caste certificate is kept on student records already; the marksheet type is added after enrolment.
    ids.casteType = (await instA.post('/document-types', { institutionId: w.institutions.a, code: 'caste', label: 'Caste certificate' })).body.id;
    const acc = await instA.postIf(`/applications/${ids.app}/actions`, app.version, { action: 'accept' });
    const e = await instA.postIf(`/applications/${ids.app}/enrol`, acc.body.version, { admittedOn: day(0) });
    expect(e.status).toBe(200);

    const s = (await status(ids.scNo, ids.scToken)).body;
    expect(s.canUpload).toBe(false);
    expect(s.fee).toMatchObject({ title: 'Admission fee: BCom admissions 2026', dueDate: day(10) });
    expect(Number(s.fee.amount)).toBe(2500);
    expect(Number(s.fee.balance)).toBe(2500);
    expect((await upload(ids.scNo, ids.scToken, 'photo', PNG, 'me.png')).status).toBe(409);

    const inv = (await instA.get(`/fee-invoices?institutionId=${w.institutions.a}`)).body.data.find((i: { title: string }) => i.title === 'Admission fee: BCom admissions 2026');
    expect(inv).toBeTruthy();
    expect(inv.enrolmentId).toBe(e.body.enrolmentId);
  });
});

describe('documents on the student record', () => {
  it('carries the accepted admission documents over to the record, already verified', async () => {
    const studentId = await owner(async (c) =>
      (await c.query('select e.student_id from adm.applications a join stu.enrolments e on e.id = a.enrolment_id where a.id = $1', [ids.app])).rows[0].student_id,
    );
    type D = { typeCode: string; file: { status: string; uploadedVia: string; name: string } | null };
    const docs = async () => ((await instA.get(`/students/${studentId}/documents`)).body.data[0].documents as D[]);
    expect((await docs()).find((d) => d.typeCode === 'caste')!.file).toMatchObject({ status: 'accepted', uploadedVia: 'admission', name: 'caste certificate.pdf' });
    expect((await instA.post('/document-types', { institutionId: w.institutions.a, code: 'marksheet', label: 'HSC marksheet', required: true })).status).toBe(201);
    expect((await docs()).find((d) => d.typeCode === 'marksheet')!.file).toMatchObject({ status: 'accepted', uploadedVia: 'admission' });
  });
});

describe('privacy requests from applicants', () => {
  it('an applicant asks with the tracking link, the office completes it, and the applicant downloads the copy', async () => {
    const q = `no=${ids.openNo}&token=${ids.openToken}`;
    const ask = (body: object, query = q) => pub().post(`/api/v1/public/application-privacy/requests?${query}`).send(body);
    const access = { kind: 'access', details: 'Please send me a copy of the data you hold about my application.' };
    // Not before the college names its privacy contact.
    expect((await ask(access)).body.detail).toMatch(/has not set up its privacy contact/);
    expect(
      (await instA.put('/privacy-settings', { institutionId: w.institutions.a, officerName: 'Admissions Privacy', officerEmail: 'privacy@college-a.test', responseDays: 20 })).status,
    ).toBe(200);
    expect((await pub().get(`/api/v1/public/application-privacy?no=${ids.openNo}&token=wrong-token-value`)).status).toBe(404);
    expect((await ask(access, `no=${ids.openNo}&token=wrong-token-value`)).status).toBe(404);
    expect((await ask({ kind: 'access', details: 'short' })).status).toBe(422);

    const r = await ask(access);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ settings: { officerName: 'Admissions Privacy', responseDays: 20 }, requests: [{ kind: 'access', status: 'open', canDownload: false }] });
    const id = r.body.requests[0].id as string;
    expect((await ask(access)).status).toBe(409);
    const told = (await instA.get('/me/notifications')).body.data.find((n: { link: string }) => n.link === `/privacy-requests/${id}`);
    expect(told.title).toBe('Privacy request from an applicant: Copy of my personal data');

    const listed = (await instA.get(`/privacy-requests?institutionId=${w.institutions.a}&status=open`)).body.data.find((x: { id: string }) => x.id === id);
    expect(listed).toMatchObject({ subject: 'applicant', studentName: 'Om', applicationNo: ids.openNo, studentId: null, staffId: null });
    expect((await instB.get(`/privacy-requests/${id}`)).status).toBe(404);
    const preview = (await instA.get(`/privacy-requests/${id}/data`)).body;
    expect(preview.application).toMatchObject({ applicationNo: ids.openNo, firstName: 'Om', details: { hsc: 80 } });
    expect(preview.privacyRequests).toEqual([expect.objectContaining({ kind: 'access', status: 'open' })]);

    const req = (await instA.get(`/privacy-requests/${id}`)).body;
    expect((await instA.postIf(`/privacy-requests/${id}/decide`, req.version, { status: 'completed', resolution: 'Ready.', erase: ['mobile'] })).status).toBe(422);
    const done = await instA.postIf(`/privacy-requests/${id}/decide`, req.version, { status: 'completed', resolution: 'Your copy is ready on the tracking page.' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const mine = (await pub().get(`/api/v1/public/application-privacy?${q}`)).body;
    expect(mine.requests[0]).toMatchObject({ status: 'completed', resolution: 'Your copy is ready on the tracking page.', canDownload: true });
    const file = await pub().get(`/api/v1/public/application-privacy/requests/${id}/data?${q}`).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('my-application-data.json');
    const copy = JSON.parse(file.body instanceof Buffer ? file.body.toString() : file.text);
    expect(copy.application.firstName).toBe('Om');
    // Another applicant's link does not reach it.
    expect((await pub().get(`/api/v1/public/application-privacy/requests/${id}/data?no=${ids.scNo}&token=${ids.scToken}`)).status).toBe(404);
  });
});

describe('grievances from applicants', () => {
  it('an applicant raises one with the tracking link, the office handles it, and the applicant accepts the outcome', async () => {
    const q = `no=${ids.scNo}&token=${ids.scToken}`;
    const url = (path = '') => `/api/v1/public/application-grievances${path}?${q}`;
    const cat = await instA.post('/grievance-categories', {
      institutionId: w.institutions.a, code: 'ADM', name: 'Admissions', description: 'Merit lists, documents and fees', slaHours: 48, reopenDays: 5,
    });
    expect(cat.status, JSON.stringify(cat.body)).toBe(201);
    const cats = await pub().get(url('/categories'));
    expect(cats.status).toBe(200);
    expect(cats.body.data).toEqual([expect.objectContaining({ name: 'Admissions', allowConfidential: true })]);
    expect((await pub().get(url())).body.data).toEqual([]);
    expect((await pub().get(`/api/v1/public/application-grievances?no=${ids.scNo}&token=wrong-token-value`)).status).toBe(404);

    const g = await pub().post(url()).send({ categoryId: cat.body.id, subject: 'Marksheet turned down', description: 'My HSC marksheet was turned down but the scan is clear.', confidential: true });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ status: 'open', confidential: true, actions: [{ kind: 'submitted', by: 'You' }] });
    const id = g.body.id as string;
    // Another applicant's link does not reach it.
    expect((await pub().get(`/api/v1/public/application-grievances/${id}?no=${ids.openNo}&token=${ids.openToken}`)).status).toBe(404);
    expect((await instA.get('/me/notifications')).body.data.find((n: { link: string }) => n.link === `/grievances/${id}`)?.title).toMatch(/new grievance from an applicant \(Admissions\)$/);

    const seen = (await instA.get(`/grievances/${id}`)).body;
    expect(seen).toMatchObject({ fromApplicant: true, raisedBy: null, confidential: true });
    expect(seen.actions[0].by).toBe('Applicant');
    expect((await instB.get(`/grievances/${id}`)).status).toBe(404);
    const revealed = await instA.post(`/grievances/${id}/reveal`, { reason: 'Need to check the marksheet with the applicant' });
    expect(revealed.body).toMatchObject({ kind: 'applicant', studentName: 'Sana', applicationNo: ids.scNo });

    expect((await pub().post(url(`/${id}/replies`)).send({ body: 'I can send the original if needed.' })).status).toBe(200);
    // A scan of the marksheet, which the office downloads; another application's link cannot reach it.
    const up = await pub().post(url(`/${id}/files`)).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent('HSC original.pdf')).send(PDF);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.files).toEqual([expect.objectContaining({ name: 'HSC original.pdf', kind: 'pdf' })]);
    const fid = up.body.files[0].id as string;
    expect((await pub().get(url(`/${id}/files/${fid}`))).status).toBe(200);
    expect((await pub().get(`/api/v1/public/application-grievances/${id}/files/${fid}?no=${ids.openNo}&token=${ids.openToken}`)).status).toBe(404);
    expect((await pub().post(`/api/v1/public/application-grievances/${id}/files?no=${ids.openNo}&token=${ids.openToken}`)
      .set('Content-Type', 'application/octet-stream').set('X-File-Name', 'x.pdf').send(PDF)).status).toBe(404);
    expect((await instA.agent.get(`/api/v1/grievances/${id}/files/${fid}`)).status).toBe(200);
    const now = (await instA.get(`/grievances/${id}`)).body;
    const done = await instA.postIf(`/grievances/${id}/status`, now.version, { status: 'resolved', note: 'We checked the original and accepted the marksheet.' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const mine = (await pub().get(url(`/${id}`))).body;
    expect(mine).toMatchObject({ status: 'resolved', resolution: 'We checked the original and accepted the marksheet.' });
    expect(mine.actions.map((a: { by: string }) => a.by)).toContain('You');
    const closed = await pub().post(url(`/${id}/respond`)).send({ action: 'close', satisfaction: 4 });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect((await pub().get(url())).body.data).toEqual([expect.objectContaining({ id, status: 'closed' })]);
  });
});
