import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let accounts: Client;
let principal: Client;
const ids: Record<string, string> = {};

type Step = { seq: number; name: string; programmeNames?: string[] | null; studyYears?: number[] | null };
const act = (c: Client, r: { id: string; version: number }, action: string) =>
  c.agent.post(`/api/v1/requests/${r.id}/actions`).set('X-CSRF-Token', c.csrf).set('If-Match', `"${r.version}"`).send({ action });
const scheme = async (k: string, value: number) => {
  const s = await instA.post('/fee-schemes', { institutionId: w.institutions.a, code: k, name: `Discount ${k}`, kind: 'discount', fundedBy: 'institution', basis: 'fixed', value });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  return s.body.id as string;
};
const propose = async (k: string) => {
  const schemeId = await scheme(k, 100);
  const r = await accounts.post(`/fee-invoices/${ids.inv}/concessions`, { schemeId, reason: `Relief ${k}` });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const c = r.body.concessions.find((x: { schemeId: string }) => x.schemeId === schemeId);
  return (await principal.get(`/requests/${c.workflowRequestId}`)).body as { id: string; version: number; steps: Step[] };
};
const names = (q: { steps: Step[] }) => q.steps.map((s) => s.name);
/** Moves the student to a period: semesters 1 and 2 are the first year of the three-year, six-semester BCom. */
const toPeriod = (n: number) => owner((c) => c.query('update stu.enrolments set current_period_seq = $2 where id = $1', [ids.enrolment, n]));

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  await seedClass(t, w);
  instA = await Client.signIn(t, w.users.instAdminA);
  const person = (name: string, role: string) =>
    owner(async (c) => {
      const email = `${role}.py.${w.suffix.toLowerCase()}@example.test`;
      const id = (
        await c.query(
          `insert into iam.users (email, display_name, password_hash, mfa_enabled, mfa_secret_enc)
           select $1, $2, password_hash, mfa_enabled, mfa_secret_enc from iam.users where id = $3 returning id`,
          [email, name, w.users.instAdminA.id],
        )
      ).rows[0].id;
      await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
        id, await w.roleId(role), w.groups.g1, w.institutions.a,
      ]);
      return { id, email, totpSecret: w.users.instAdminA.totpSecret };
    });
  accounts = await Client.signIn(t, await person('Arun Accounts', 'accounts_officer'));
  principal = await Client.signIn(t, await person('Prakash Principal', 'principal'));
  await owner(async (c) => {
    const inv = (await c.query('select id, enrolment_id from fin.invoices where number = $1', [`INV-EW-${w.suffix}`])).rows[0];
    ids.inv = inv.id;
    ids.enrolment = inv.enrolment_id;
    const p = (await c.query('select p.id, p.category_id from stu.enrolments e join acad.programme_versions v on v.id = e.programme_version_id join acad.programmes p on p.id = v.programme_id where e.id = $1', [inv.enrolment_id])).rows[0];
    ids.bcom = p.id;
    ids.programmeCategory = p.category_id;
    for (const r of (await c.query(`select id, code from iam.roles where group_id is null and code in ('principal', 'institution_admin')`)).rows) ids[r.code] = r.id;
  });
  const bsc = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: ids.programmeCategory, code: 'BSW', name: 'BSc' });
  expect(bsc.status, JSON.stringify(bsc.body)).toBe(201);
  ids.bsc = bsc.body.id;
});

afterAll(() => t?.close());

describe('workflow steps that apply only to some students’ programmes or years', () => {
  const steps = (extra: Record<string, unknown>[]) => [
    { name: 'Principal', roleId: ids.principal, scope: 'institution', slaHours: 48 },
    ...extra.map((x, i) => ({ name: `Step ${i + 2}`, roleId: ids.institution_admin, scope: 'institution', slaHours: 24, ...x })),
  ];
  const useWorkflow = async (id: string) => {
    const first = await instA.put('/fee-settings', { institutionId: w.institutions.a, concessionWorkflowId: id });
    if (first.status === 200) return;
    const cur = (await instA.get(`/fee-settings?institutionId=${w.institutions.a}`)).body;
    const r = await instA.putIf('/fee-settings', cur.version, { institutionId: w.institutions.a, concessionWorkflowId: id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };

  it('keeps the programmes and years on a step, and refuses ones that do not fit', async () => {
    const base = { institutionId: w.institutions.a, name: 'Relief by programme and year' };
    for (const bad of [
      { programmeIds: [ids.bcom], minDays: 2 },
      { studyYears: [3], leaveTypeIds: [crypto.randomUUID()] },
      { programmeIds: [ids.bcom, ids.bcom] },
      { studyYears: [2, 2] },
      { studyYears: [0] },
      { studyYears: [11] },
      { programmeIds: [crypto.randomUUID()] },
    ]) {
      expect((await instA.post('/workflows', { ...base, steps: steps([bad]) })).status, JSON.stringify(bad)).toBe(422);
    }
    // The database refuses another institution's programme too.
    await expect(
      owner(async (c) => {
        const other = (await c.query('select id from acad.programmes where institution_id <> $1 limit 1', [w.institutions.a])).rows[0]?.id ?? crypto.randomUUID();
        const wf = (await c.query(`select id from wfl.workflows where institution_id = $1 limit 1`, [w.institutions.a])).rows[0]?.id;
        await c.query(
          `insert into wfl.workflows (id, group_id, institution_id, name) values (coalesce($1, app.uuid_v7()), $2, $3, 'Direct') on conflict do nothing`,
          [wf ?? null, w.groups.g1, w.institutions.a],
        );
        const id = wf ?? (await c.query(`select id from wfl.workflows where institution_id = $1 and name = 'Direct'`, [w.institutions.a])).rows[0].id;
        await c.query(
          `insert into wfl.steps (group_id, institution_id, workflow_id, seq, name, role_id, scope, sla_hours, programme_ids) values ($1, $2, $3, 9, 'X', $4, 'institution', 24, $5)`,
          [w.groups.g1, w.institutions.a, id, ids.principal, [other]],
        );
      }),
    ).rejects.toThrow(/programme not found/);

    const wf = await instA.post('/workflows', {
      ...base,
      steps: steps([
        { name: 'BCom coordinator', programmeIds: [ids.bcom] },
        { name: 'Placement officer', studyYears: [3] },
        { name: 'First-year BSc mentor', programmeIds: [ids.bsc], studyYears: [1] },
      ]),
    });
    expect(wf.status, JSON.stringify(wf.body)).toBe(201);
    expect(wf.body.steps[1]).toMatchObject({ name: 'BCom coordinator', programmeIds: [ids.bcom], programmeNames: ['BCom'], studyYears: null });
    expect(wf.body.steps[2]).toMatchObject({ name: 'Placement officer', programmeIds: null, studyYears: [3] });
    ids.wf = wf.body.id;
    // Steps only for some programmes or years cannot serve request types alone, since staff requests carry neither.
    const only = await instA.post('/workflows', { ...base, name: 'Final year only', steps: [steps([{ studyYears: [3] }])[1]] });
    expect(only.status).toBe(201);
    expect((await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Final year letter', workflowId: only.body.id, requesters: 'staff' })).status).toBe(422);
    await useWorkflow(ids.wf);
  });

  it('adds a step only for a student of that programme and year of study', async () => {
    // A first-year BCom student: the BCom coordinator, but not the final-year or BSc steps.
    await toPeriod(1);
    const y1 = await propose('Y1');
    expect(names(y1)).toEqual(['Principal', 'BCom coordinator']);
    expect(y1.steps[1].programmeNames).toEqual(['BCom']);
    // Semester 2 is still the first year; semester 5 is the third.
    await toPeriod(2);
    expect(names(await propose('Y2'))).toEqual(['Principal', 'BCom coordinator']);
    await toPeriod(5);
    const y3 = await propose('Y3');
    expect(names(y3)).toEqual(['Principal', 'BCom coordinator', 'Placement officer']);
    expect(y3.steps[2].studyYears).toEqual([3]);
    // The steps run in order and the last approval approves the relief.
    let r = (await act(principal, y3, 'approve')).body;
    expect(r).toMatchObject({ status: 'in_progress', currentStepName: 'BCom coordinator' });
    r = (await act(instA, r, 'approve')).body;
    expect(r).toMatchObject({ status: 'in_progress', currentStepName: 'Placement officer' });
    expect((await act(instA, r, 'approve')).body.status).toBe('approved');
    await toPeriod(1);
  });

  it('works out the year from the programme’s own structure', async () => {
    // Make the BCom a two-year programme of six trimesters: period 4 is then the second year. A published
    // version cannot change, so its lock is lifted for this check only.
    const y = await owner(async (c) => {
      await c.query('alter table acad.programme_versions disable trigger lock');
      await c.query(`update acad.programme_versions set duration_value = 2 where id = (select programme_version_id from stu.enrolments where id = $1)`, [ids.enrolment]);
      await c.query('update stu.enrolments set current_period_seq = 4 where id = $1', [ids.enrolment]);
      const r = (await c.query('select wfl.enrolment_year($1) as y', [ids.enrolment])).rows[0].y;
      await c.query(`update acad.programme_versions set duration_unit = 'hours' where id = (select programme_version_id from stu.enrolments where id = $1)`, [ids.enrolment]);
      const unknown = (await c.query('select wfl.enrolment_year($1) as y', [ids.enrolment])).rows[0].y;
      await c.query(`update acad.programme_versions set duration_value = 3, duration_unit = 'years' where id = (select programme_version_id from stu.enrolments where id = $1)`, [ids.enrolment]);
      await c.query('alter table acad.programme_versions enable trigger lock');
      await c.query('update stu.enrolments set current_period_seq = 1 where id = $1', [ids.enrolment]);
      return { y: r, unknown };
    });
    expect(y).toEqual({ y: 2, unknown: null });
  });

  it('adds it to a request a student of that programme raises, and leaves it out for staff', async () => {
    const email = `py.${w.suffix.toLowerCase()}@student.test`;
    const studentId = await owner(async (c) => {
      const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.enrolment])).rows[0].student_id;
      await c.query('update stu.students set email = $2 where id = $1', [id, email]);
      return id;
    });
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${studentId}/portal-access`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: 'Student-passphrase-2026' })).status).toBe(204);
    const student = await Client.signIn(t, { id: g.body.userId, email }, 'Student-passphrase-2026');
    const type = await instA.post('/request-types', { institutionId: w.institutions.a, name: 'Bonafide for a visa', workflowId: ids.wf, requesters: 'everyone' });
    expect(type.status, JSON.stringify(type.body)).toBe(201);
    const raise = async (c: Client) => {
      const r = await c.post('/requests', { requestTypeId: type.body.id, title: 'Letter for the consulate', details: '' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return names((await principal.get(`/requests/${r.body.id}`)).body);
    };
    await toPeriod(6);
    expect(await raise(student)).toEqual(['Principal', 'BCom coordinator', 'Placement officer']);
    expect(await raise(accounts)).toEqual(['Principal']);
    // Request types list only the steps every request goes through.
    const mine = (await student.get('/requests/available')).body;
    expect(JSON.stringify(mine)).toContain('Bonafide for a visa');
    await toPeriod(1);
  });
});
