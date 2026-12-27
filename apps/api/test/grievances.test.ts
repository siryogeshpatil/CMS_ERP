import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appUrl, Client, owner, seedWorld, startApp, type SeededUser, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let support: Client;
let supportUser: SeededUser;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.grv.${w.suffix}@example.test`.toLowerCase();
const inbox = async (c: Client) => (await c.get('/me/notifications?limit=200')).body.data as { kind: string; title: string; link: string }[];
const mine = (k: string) => `/me/enrolments/${ids[k]}/grievances`;
const sweep = () => owner(async (c) => (await c.query('select grv.sweep() as n')).rows[0].n as number);

/** College A: a batch with two students who use the portal, and a student support officer. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  supportUser = await owner(async (c) => {
    const email = `support-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Support Officer', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(
      `insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`,
      [id, await w.roleId('student_support'), w.groups.g1, w.institutions.a],
    );
    return { id, email };
  });
  support = await Client.signIn(t, supportUser);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University G') returning id`, [`UG${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RG', name: 'Regulation G' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'COM101', name: 'Accounting', subjectType: 'theory', credits: 4 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BCOM', name: 'BCom' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  const batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BCOM-26', name: 'BCom 2026', admissionYear: 2026 })).body.id;

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala']] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Rao', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: batch, admittedOn: day(-90) });
    ids[k] = e.body.id;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
    ids[`${k}User`] = g.body.userId;
  }
});
afterAll(() => t.close());

describe('grievance categories', () => {
  it('are configured per institution, with handlers who can handle grievances there', async () => {
    const fields = { institutionId: w.institutions.a, code: 'acad', name: 'Academic', description: 'Teaching, marks and exams', slaHours: 72, reopenDays: 7 };
    expect((await faculty.post('/grievance-categories', fields)).status).toBe(403);
    expect((await instA.post('/grievance-categories', { ...fields, handlerUserId: w.users.facultyA.id })).status).toBe(409);

    const handlers = (await instA.get(`/grievances/handlers?institutionId=${w.institutions.a}`)).body.data.map((h: { id: string }) => h.id);
    expect(handlers).toContain(supportUser.id);
    expect(handlers).toContain(w.users.instAdminA.id);
    expect(handlers).not.toContain(w.users.facultyA.id);
    expect(handlers).not.toContain(w.users.instAdminB.id);

    const c = await instA.post('/grievance-categories', { ...fields, handlerUserId: supportUser.id, escalateToUserId: w.users.instAdminA.id });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({ code: 'ACAD', handlerName: 'Support Officer', slaHours: 72, active: true, allowConfidential: true });
    ids.acad = c.body.id;
    const other = await instA.post('/grievance-categories', { ...fields, code: 'FAC', name: 'Facilities', slaHours: 48, reopenDays: 3, allowConfidential: false });
    ids.fac = other.body.id;
    expect((await instA.post('/grievance-categories', fields)).status).toBe(409);

    expect((await instC.get('/grievance-categories')).body.data).toEqual([]);
    expect((await instC.patch(`/grievance-categories/${ids.acad}`, { name: 'Xy' }, 1)).status).toBe(404);
    const off = await instA.post('/grievance-categories', { ...fields, code: 'OLD', name: 'Old' });
    const edited = await instA.patch(`/grievance-categories/${off.body.id}`, { active: false }, off.body.version);
    expect(edited.body.active).toBe(false);
    const kept = await instA.patch(`/grievance-categories/${ids.acad}`, { description: 'Teaching, internal marks and exams' }, c.body.version);
    expect(kept.body).toMatchObject({ handlerUserId: supportUser.id, escalateToUserId: w.users.instAdminA.id, slaHours: 72 });
    expect((await instA.patch(`/grievance-categories/${off.body.id}`, { active: true }, off.body.version)).status).toBe(412);

    const forStudent = (await students.s1.get(`${mine('s1')}/categories`)).body.data.map((x: { name: string }) => x.name);
    expect(forStudent).toEqual(['Academic', 'Facilities']);
  });
});

describe('raising and handling a grievance', () => {
  it('lets a student raise one, tells the handler, and keeps it from other students and colleges', async () => {
    const bad = await students.s1.post(mine('s1'), { categoryId: ids.fac, subject: 'Broken fans', description: 'Fans in room 12 do not work.', confidential: true });
    expect(bad.status).toBe(422);
    const g = await students.s1.post(mine('s1'), { categoryId: ids.acad, subject: 'Internal marks missing', description: 'My COM101 unit test marks are not shown.' });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ status: 'open', categoryName: 'Academic', confidential: false });
    expect(g.body.ref).toMatch(/^GRV-\d{4}-00001$/);
    expect(g.body.actions).toMatchObject([{ kind: 'submitted', by: 'You', toStatus: 'open' }]);
    ids.g1 = g.body.id;

    const n = (await inbox(support)).find((x) => x.kind === 'grievance.new');
    expect(n).toMatchObject({ title: `${g.body.ref}: new grievance (Academic)`, link: `/grievances/${ids.g1}` });
    expect((await inbox(faculty)).some((x) => x.kind.startsWith('grievance'))).toBe(false);

    expect((await students.s2.get(`${mine('s2')}/${ids.g1}`)).status).toBe(404);
    expect((await students.s2.get(`${mine('s1')}/${ids.g1}`)).status).toBe(404);
    expect((await students.s2.get(mine('s2'))).body.data).toEqual([]);
    expect((await students.s1.get('/grievances')).status).toBe(403);
    expect((await faculty.get(`/grievances/${ids.g1}`)).status).toBe(403);
    expect((await instC.get(`/grievances/${ids.g1}`)).status).toBe(404);
    expect((await instC.get('/grievances')).body.data).toEqual([]);

    const staff = await support.get(`/grievances/${ids.g1}`);
    expect(staff.body).toMatchObject({ assignedToName: 'Support Officer', raisedBy: { studentName: 'Asha Rao' }, canHandle: true, canReveal: false });
  });

  it('works it through: take up, internal note, reply, resolve, reopen, resolve and close', async () => {
    let g = (await support.get(`/grievances/${ids.g1}`)).body;
    const up = await support.postIf(`/grievances/${ids.g1}/status`, g.version, { status: 'in_progress', note: 'Checking with the subject teacher' });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.status).toBe('in_progress');
    expect((await support.postIf(`/grievances/${ids.g1}/status`, g.version, { status: 'resolved', note: 'x' })).status).toBe(412);
    g = up.body;

    await support.post(`/grievances/${ids.g1}/comments`, { body: 'Teacher forgot to submit the sheet', internal: true });
    await support.post(`/grievances/${ids.g1}/comments`, { body: 'Can you tell us the test date?' });
    let seen = (await students.s1.get(`${mine('s1')}/${ids.g1}`)).body;
    expect(seen.actions.map((a: { body: string }) => a.body)).not.toContain('Teacher forgot to submit the sheet');
    expect(seen.actions.at(-1)).toMatchObject({ kind: 'comment', by: 'Support Officer', body: 'Can you tell us the test date?' });
    const updates = (await inbox(students.s1)).filter((x) => x.kind === 'grievance.update').map((x) => x.title);
    expect(updates).toEqual([`${g.ref}: new reply`, `${g.ref}: being looked into`]);

    expect((await students.s1.post(`${mine('s1')}/${ids.g1}/replies`, { body: 'It was on 2 December.' })).status).toBe(200);
    expect((await inbox(support)).map((x) => x.kind)).toContain('grievance.reply');

    g = (await support.get(`/grievances/${ids.g1}`)).body;
    expect((await support.postIf(`/grievances/${ids.g1}/status`, g.version, { status: 'resolved' })).status).toBe(422);
    const done = await support.postIf(`/grievances/${ids.g1}/status`, g.version, { status: 'resolved', note: 'Marks uploaded and visible in the portal.' });
    expect(done.body).toMatchObject({ status: 'resolved', outcome: 'resolved', resolution: 'Marks uploaded and visible in the portal.' });
    expect((await students.s1.post(`${mine('s1')}/${ids.g1}/replies`, { body: 'Thanks' })).status).toBe(409);

    seen = (await students.s1.get(`${mine('s1')}/${ids.g1}`)).body;
    expect(seen).toMatchObject({ status: 'resolved', resolution: 'Marks uploaded and visible in the portal.' });
    expect(seen.canReopenUntil).toBeTruthy();
    expect((await students.s1.post(`${mine('s1')}/${ids.g1}/respond`, { action: 'reopen' })).status).toBe(422);
    const re = await students.s1.post(`${mine('s1')}/${ids.g1}/respond`, { action: 'reopen', body: 'The marks shown are for a different test.' });
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    expect(re.body).toMatchObject({ status: 'in_progress', resolution: null });
    expect((await inbox(support)).map((x) => x.kind)).toContain('grievance.reopened');

    g = (await support.get(`/grievances/${ids.g1}`)).body;
    expect(g.reopenCount).toBe(1);
    const again = await support.postIf(`/grievances/${ids.g1}/status`, g.version, { status: 'resolved', note: 'Corrected to the unit test 2 marks.' });
    expect(again.body.status).toBe('resolved');
    expect((await students.s1.post(`${mine('s1')}/${ids.g1}/respond`, { action: 'withdraw' })).status).toBe(409);
    const closed = await students.s1.post(`${mine('s1')}/${ids.g1}/respond`, { action: 'close', satisfaction: 4 });
    expect(closed.body).toMatchObject({ status: 'closed', satisfaction: 4 });
    expect((await support.post(`/grievances/${ids.g1}/comments`, { body: 'late' })).status).toBe(409);
    const trail = (await support.get(`/grievances/${ids.g1}`)).body.actions.map((a: { kind: string; by: string }) => `${a.kind}:${a.by}`);
    expect(trail).toEqual([
      'submitted:Student', 'status:Support Officer', 'comment:Support Officer', 'comment:Support Officer', 'comment:Student',
      'status:Support Officer', 'reopened:Student', 'status:Support Officer', 'closed:Student',
    ]);
  });

  it('assigns only to staff who can handle grievances there', async () => {
    const g = await students.s1.post(mine('s1'), { categoryId: ids.fac, subject: 'Library closes early', description: 'The library closes at 4 pm on exam days.' });
    ids.g3 = g.body.id;
    const v = (await instA.get(`/grievances/${ids.g3}`)).body;
    expect(v.assignedTo).toBeNull();
    expect((await faculty.postIf(`/grievances/${ids.g3}/assign`, v.version, { userId: supportUser.id })).status).toBe(403);
    expect((await instA.postIf(`/grievances/${ids.g3}/assign`, v.version, { userId: w.users.facultyA.id })).status).toBe(409);
    const a = await instA.postIf(`/grievances/${ids.g3}/assign`, v.version, { userId: supportUser.id, note: 'Please check timings' });
    expect(a.body).toMatchObject({ assignedTo: supportUser.id, assignedToName: 'Support Officer' });
    expect((await inbox(support)).some((x) => x.kind === 'grievance.assigned' && x.link === `/grievances/${ids.g3}`)).toBe(true);
    const listed = (await support.get(`/grievances?mine=true&status=active`)).body.data.map((x: { id: string }) => x.id);
    expect(listed).toContain(ids.g3);
    expect(listed).not.toContain(ids.g1);
    const rej = await support.postIf(`/grievances/${ids.g3}/status`, a.body.version, { status: 'rejected', note: 'Timings are set by the university for exam days.' });
    expect(rej.body).toMatchObject({ status: 'rejected', outcome: 'rejected' });
  });
});

describe('confidential grievances', () => {
  it('hide who raised them from staff, the API and the audit log, unless someone allowed reveals it with a reason', async () => {
    const g = await students.s2.post(mine('s2'), {
      categoryId: ids.acad, subject: 'Remarks in class', description: 'A teacher keeps making remarks about my accent in class.', confidential: true,
    });
    expect(g.body.confidential).toBe(true);
    ids.g2 = g.body.id;
    await students.s2.post(`${mine('s2')}/${ids.g2}/replies`, { body: 'It happened again today.' });

    const staff = (await support.get(`/grievances/${ids.g2}`)).body;
    expect(staff.raisedBy).toBeNull();
    expect(staff.canReveal).toBe(false);
    expect(JSON.stringify(staff)).not.toMatch(/Bala|Rao/);
    expect(staff.actions.filter((a: { actorKind: string }) => a.actorKind === 'student').map((a: { by: string }) => a.by)).toEqual(['Student', 'Student']);
    const listed = (await support.get('/grievances')).body.data.find((x: { id: string }) => x.id === ids.g2);
    expect(listed.raisedBy).toBeNull();
    expect((await support.post(`/grievances/${ids.g2}/reveal`, { reason: 'Need to follow up' })).status).toBe(403);

    expect((await instA.get(`/grievances/${ids.g2}`)).body.canReveal).toBe(true);
    expect((await instA.post(`/grievances/${ids.g2}/reveal`, { reason: 'x' })).status).toBe(422);
    const who = await instA.post(`/grievances/${ids.g2}/reveal`, { reason: 'Committee hearing on 20 December' });
    expect(who.status).toBe(200);
    expect(who.body).toMatchObject({ studentName: 'Bala Rao', batchCode: 'BCOM-26' });

    const logs = await owner(async (c) =>
      (await c.query(`select action, reason, after from ops.audit_logs where entity_id = $1 order by at`, [ids.g2])).rows,
    );
    expect(logs.find((l) => l.action === 'grv.identity_revealed')).toMatchObject({ reason: 'Committee hearing on 20 December' });
    for (const l of logs.filter((x) => x.after && x.action !== 'grv.identity_revealed')) {
      expect(l.after).not.toHaveProperty('enrolment_id');
      expect(l.after).not.toHaveProperty('raised_by');
      expect(l.after).not.toHaveProperty('updated_by');
    }
    // Nor does any entry name the student as the one who made it.
    const byBala = await owner(async (c) =>
      (await c.query(`select entity_type, action from ops.audit_logs where actor_id = $1 and entity_type like 'grv.%'`, [ids.s2User])).rows,
    );
    expect(byBala).toEqual([]);
    const raised = await owner(async (c) =>
      (await c.query(`select actor_id, ip, request_id from ops.audit_logs where entity_id = $1 and action = 'insert'`, [ids.g2])).rows,
    );
    expect(raised).toEqual([{ actor_id: null, ip: null, request_id: null }]);
    // A grievance that is not confidential keeps its actor, and staff actions on this one keep theirs.
    const open = await owner(async (c) => (await c.query(`select actor_id from ops.audit_logs where entity_id = $1 and action = 'insert'`, [ids.g1])).rows);
    expect(open).toEqual([{ actor_id: ids.s1User }]);
    expect(logs.find((l) => l.action === 'grv.identity_revealed')).toBeTruthy();
  });

  it('cannot be read around through the database role the API uses', async () => {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query('select enrolment_id from grv.grievances')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('select actor_id from grv.actions')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update grv.grievances set status = 'closed'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`insert into grv.actions (grievance_id, group_id, institution_id, kind, actor_kind) values ($1, $2, $3, 'comment', 'system')`, [
        ids.g2, w.groups.g1, w.institutions.a,
      ])).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
    await expect(owner((o) => o.query(`update grv.actions set body = 'changed' where grievance_id = $1`, [ids.g2]))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('files with a grievance', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
  const send = (c: Client, k: string, gid: string, body: Buffer, name: string) =>
    c.agent
      .post(`/api/v1${mine(k)}/${gid}/files`)
      .set('X-CSRF-Token', c.csrf)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent(name))
      .send(body);
  const bytes = (c: Client, url: string) =>
    c.agent.get(`/api/v1${url}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('lets the student attach checked files that staff download without learning who sent them', async () => {
    expect((await send(students.s2, 's2', ids.g2, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0xff, 0xfe]), 'x.exe')).status).toBe(422);
    expect((await send(students.s1, 's1', ids.g2, PDF, 'mine.pdf')).status).toBe(404);
    const r = await send(students.s2, 's2', ids.g2, PDF, 'Screenshot of the remark.pdf');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.files).toEqual([expect.objectContaining({ name: 'Screenshot of the remark.pdf', kind: 'pdf', sizeBytes: PDF.length })]);
    const fid = r.body.files[0].id as string;
    expect(r.body.actions.at(-1)).toMatchObject({ by: 'You', body: 'Attached a file: Screenshot of the remark.pdf' });

    const own = await bytes(students.s2, `${mine('s2')}/${ids.g2}/files/${fid}`);
    expect(own.status).toBe(200);
    expect(Buffer.compare(own.body as Buffer, PDF)).toBe(0);

    // Staff see and download it, but nothing says who sent it.
    const staff = (await support.get(`/grievances/${ids.g2}`)).body;
    expect(staff.files).toEqual([expect.objectContaining({ id: fid, name: 'Screenshot of the remark.pdf' })]);
    expect(JSON.stringify(staff)).not.toMatch(/Bala|Rao|uploaded/);
    const dl = await bytes(support, `/grievances/${ids.g2}/files/${fid}`);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect((await instC.get(`/grievances/${ids.g2}/files/${fid}`)).status).toBe(404);
    expect((await students.s1.get(`${mine('s1')}/${ids.g2}/files/${fid}`)).status).toBe(404);
    const cols = await owner(async (c) => (await c.query(`select column_name from information_schema.columns where table_schema = 'grv' and table_name = 'files'`)).rows.map((x) => x.column_name));
    expect(cols).not.toEqual(expect.arrayContaining(['uploaded_by']));
    const fileLog = await owner(async (c) => (await c.query(`select actor_id from ops.audit_logs where entity_type = 'grv.files' and entity_id = $1`, [fid])).rows);
    expect(fileLog).toEqual([{ actor_id: null }]);

    // Five at most.
    for (let i = 0; i < 4; i++) expect((await send(students.s2, 's2', ids.g2, PDF, `more ${i}.pdf`)).status).toBe(201);
    expect((await send(students.s2, 's2', ids.g2, PDF, 'sixth.pdf')).body.detail).toMatch(/at most 5/);
  });
});

describe('the SLA sweep', () => {
  it('escalates an overdue grievance to the escalation contact, then to every handler', async () => {
    await owner((c) => c.query(`update grv.grievances set due_at = now() - interval '1 minute' where id = $1`, [ids.g2]));
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    let g = (await instA.get(`/grievances/${ids.g2}`)).body;
    expect(g).toMatchObject({ escalationLevel: 1, assignedTo: w.users.instAdminA.id, overdue: false });
    expect(new Date(g.dueAt).getTime()).toBeGreaterThan(Date.now() + 71 * 3_600_000);
    expect(g.actions.at(-1)).toMatchObject({ kind: 'escalated', by: 'System' });
    expect((await inbox(instA)).some((x) => x.kind === 'grievance.escalated' && x.link === `/grievances/${ids.g2}`)).toBe(true);
    const s = (await students.s2.get(`${mine('s2')}/${ids.g2}`)).body;
    expect(s).toMatchObject({ escalationLevel: 1 });
    expect(s.actions.at(-1).kind).toBe('escalated');

    await owner((c) => c.query(`update grv.grievances set due_at = now() - interval '1 minute' where id = $1`, [ids.g2]));
    await sweep();
    g = (await instA.get(`/grievances/${ids.g2}`)).body;
    expect(g.escalationLevel).toBe(2);
    expect((await inbox(support)).some((x) => x.kind === 'grievance.escalated' && x.title.includes('level 2'))).toBe(true);
    expect(await sweep()).toBe(0);
  });

  it('closes a decision the student did not reopen in time, after which it cannot be reopened', async () => {
    await owner((c) => c.query(`update grv.grievances set resolved_at = now() - interval '4 days' where id = $1`, [ids.g3]));
    await sweep();
    const s = (await students.s1.get(`${mine('s1')}/${ids.g3}`)).body;
    expect(s.status).toBe('closed');
    expect(s.actions.at(-1)).toMatchObject({ kind: 'closed', by: 'System' });
    expect((await students.s1.post(`${mine('s1')}/${ids.g3}/respond`, { action: 'reopen', body: 'Still a problem' })).status).toBe(409);
  });

  it('lets a student withdraw one that is still being handled', async () => {
    const g = await students.s1.post(mine('s1'), { categoryId: ids.fac, subject: 'Water cooler', description: 'The water cooler on floor 2 leaks.' });
    const w2 = await students.s1.post(`${mine('s1')}/${g.body.id}/respond`, { action: 'withdraw', body: 'Fixed now' });
    expect(w2.body.status).toBe('closed');
    expect((await inbox(instA)).some((x) => x.kind === 'grievance.withdrawn')).toBe(true);
  });
});

describe('the action-taken report', () => {
  it('summarises the period by category, with the action taken for each grievance', async () => {
    expect((await faculty.get(`/grievances/report?institutionId=${w.institutions.a}&from=${day(-1)}&to=${day(1)}`)).status).toBe(403);
    expect((await instC.get(`/grievances/report?institutionId=${w.institutions.a}&from=${day(-1)}&to=${day(1)}`)).status).toBe(404);
    const r = await support.get(`/grievances/report?institutionId=${w.institutions.a}&from=${day(-1)}&to=${day(1)}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.summary).toMatchObject({ total: 4, pending: 1, overdue: 0, resolved: 1, rejected: 1, withdrawn: 1, withinSla: 1, escalated: 1, avgSatisfaction: 4 });
    expect(r.body.byCategory.map((c: { name: string; total: number }) => `${c.name}:${c.total}`)).toEqual(['Academic:2', 'Facilities:2']);
    const row = r.body.rows.find((x: { id: string }) => x.id === ids.g1);
    expect(row).toMatchObject({ status: 'closed', outcome: 'resolved', actionTaken: 'Corrected to the unit test 2 marks.', reopenCount: 1 });
    expect(JSON.stringify(r.body)).not.toMatch(/Bala|Asha/);
    const empty = await support.get(`/grievances/report?institutionId=${w.institutions.a}&from=${day(-30)}&to=${day(-10)}`);
    expect(empty.body.summary.total).toBe(0);
  });
});

describe('grievances from staff', () => {
  const staffOf = (userId: string, code: string) =>
    owner(async (c) =>
      (await c.query(
        `insert into hrm.staff (group_id, institution_id, user_id, employee_code, category, employment, designation, joined_on)
         values ($1, $2, $3, $4, 'teaching', 'permanent', 'Assistant Professor', '2021-07-01') returning id`,
        [w.groups.g1, w.institutions.a, userId, code],
      )).rows[0].id as string,
    );

  it('a teacher raises one from My HR, and the office sees it is from staff', async () => {
    const staffId = await staffOf(w.users.facultyA.id, 'GRV-T1');
    const base = `/me/hr/${staffId}/grievances`;
    expect((await faculty.get(`${base}/categories`)).body.data.map((x: { name: string }) => x.name)).toEqual(['Academic', 'Facilities']);
    expect((await students.s1.get(base)).status).toBe(404);
    expect((await support.post(base, { categoryId: ids.fac, subject: 'Not mine', description: 'Raising for someone else.' })).status).toBe(404);
    const g = await faculty.post(base, { categoryId: ids.fac, subject: 'Staff room projector', description: 'The staff room projector has not worked for a month.' });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ status: 'open', categoryName: 'Facilities', actions: [{ kind: 'submitted', by: 'You' }] });
    expect((await faculty.get(base)).body.data).toEqual([expect.objectContaining({ id: g.body.id, subject: 'Staff room projector' })]);
    expect((await inbox(instA)).find((x) => x.link === `/grievances/${g.body.id}`)?.title).toBe(`${g.body.ref}: new grievance from staff (Facilities)`);

    const seen = (await instA.get(`/grievances/${g.body.id}`)).body;
    expect(seen).toMatchObject({ fromStaff: true, raisedBy: { kind: 'staff', studentName: 'faculty-a', employeeCode: 'GRV-T1' } });
    expect(seen.actions[0].by).toBe('Staff member');
    expect((await instA.postIf(`/grievances/${g.body.id}/assign`, seen.version, { userId: w.users.facultyA.id })).status).toBe(409);
    const done = await instA.postIf(`/grievances/${g.body.id}/status`, seen.version, { status: 'resolved', note: 'The projector lamp was replaced.' });
    expect(done.status).toBe(200);
    expect((await inbox(faculty)).find((x) => x.kind === 'grievance.update')).toMatchObject({ link: `/my-hr/grievances/${g.body.id}` });
    const closed = await faculty.post(`${base}/${g.body.id}/respond`, { action: 'close', satisfaction: 5 });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect((await instA.get(`/grievances/${g.body.id}`)).body.actions.at(-1)).toMatchObject({ kind: 'closed', by: 'Staff member' });
  });

  it('a handler who raises a confidential one cannot see who they are told about, or handle it themselves', async () => {
    const staffId = await staffOf(supportUser.id, 'GRV-T2');
    const base = `/me/hr/${staffId}/grievances`;
    const g = await support.post(base, { categoryId: ids.acad, subject: 'Unfair duty roster', description: 'I am always given the Saturday duty.', confidential: true });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    // The category's handler raised it, so it is left unassigned and the other handlers are told.
    const seen = (await instA.get(`/grievances/${g.body.id}`)).body;
    expect(seen).toMatchObject({ fromStaff: true, raisedBy: null, assignedTo: null, confidential: true });
    expect((await inbox(instA)).some((x) => x.link === `/grievances/${g.body.id}` && x.kind === 'grievance.new')).toBe(true);
    expect((await inbox(support)).some((x) => x.link === `/grievances/${g.body.id}` && x.kind === 'grievance.new')).toBe(false);
    expect((await support.postIf(`/grievances/${g.body.id}/status`, seen.version, { status: 'in_progress' })).status).toBe(409);
    expect((await instA.postIf(`/grievances/${g.body.id}/assign`, seen.version, { userId: supportUser.id })).status).toBe(409);
    const audit = await owner(async (c) =>
      (await c.query(`select actor_id, after from ops.audit_logs where entity_type = 'grv.grievances' and entity_id = $1`, [g.body.id])).rows,
    );
    expect(JSON.stringify(audit)).not.toContain(staffId);
    expect(JSON.stringify(audit)).not.toContain(supportUser.id);

    expect((await support.post(`${base}/${g.body.id}/replies`, { body: 'It has happened six Saturdays in a row.' })).status).toBe(200);
    const w2 = await support.post(`${base}/${g.body.id}/respond`, { action: 'withdraw', body: 'Sorted out with the head of department.' });
    expect(w2.body.status).toBe('closed');
  });

  it('a teacher attaches a file, which the office downloads and no other staff member can reach', async () => {
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
    const staffId = await owner(async (c) => (await c.query(`select id from hrm.staff where employee_code = 'GRV-T1'`)).rows[0].id as string);
    const base = `/me/hr/${staffId}/grievances`;
    const g = (await faculty.post(base, { categoryId: ids.fac, subject: 'Leaking roof', description: 'Water drips onto the desks in room 9 when it rains.' })).body;
    const send = (c: Client, url: string) =>
      c.agent.post(`/api/v1${url}`).set('X-CSRF-Token', c.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent('Room 9.pdf')).send(PDF);
    expect((await send(support, `${base}/${g.id}/files`)).status).toBe(404);
    const r = await send(faculty, `${base}/${g.id}/files`);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.files).toEqual([expect.objectContaining({ name: 'Room 9.pdf', kind: 'pdf' })]);
    const fid = r.body.files[0].id as string;
    expect((await faculty.agent.get(`/api/v1${base}/${g.id}/files/${fid}`)).status).toBe(200);
    expect((await support.agent.get(`/api/v1${base}/${g.id}/files/${fid}`)).status).toBe(404);
    expect((await instA.agent.get(`/api/v1/grievances/${g.id}/files/${fid}`)).status).toBe(200);
    expect((await faculty.get(`${base}/${g.id}`)).body.files).toHaveLength(1);
  });
});
