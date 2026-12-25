import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

// Retention rules: off until the institution turns them on with its own period; a preview first;
// each run recorded; the audit log notes what went without keeping the personal data.
let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let ids: Record<string, string>;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w);
  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    // A cycle that closed long ago, with an applicant turned down and one still in the system's records.
    ids.cycle = (
      await c.query(
        `insert into adm.cycles (group_id, institution_id, programme_version_id, batch_id, code, name, opens_on, closes_on, accepts_public, notice_version, status, rules)
         values ($1, $2, $3, $4, 'OLD-24', 'Admissions 2024', $5, $6, false, 'N1', 'open', '{}') returning id`,
        [g, i, ids.pv, ids.batch, day(-1), day(30)],
      )
    ).rows[0].id;
    for (const [no, name] of [['APP-1', 'Kiran'], ['APP-2', 'Leela']]) {
      await c.query(
        `insert into adm.applications (group_id, institution_id, cycle_id, application_no, source, first_name, date_of_birth, gender, mobile, consent_given_by, consent_notice_version)
         values ($1, $2, $3, $4, 'office', $5, '2006-03-01', 'female', '9822099999', 'self', 'N1')`,
        [g, i, ids.cycle, no, name],
      );
    }
    await c.query(`select set_config('app.reason', 'Below the cut-off', false)`);
    await c.query(`update adm.applications set status = 'rejected', status_note = 'Below the cut-off' where application_no = 'APP-1' and cycle_id = $1`, [ids.cycle]);
    await c.query(`update adm.cycles set status = 'closed', opens_on = date '2024-05-01', closes_on = date '2024-06-30' where id = $1`, [ids.cycle]);
    // Bala left in 2023 (her record says so); Asha is still studying.
    const bala = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Bala])).rows[0].student_id;
    ids.balaStudent = bala;
    await c.query(`update stu.students set mobile = '9822077777', email = 'bala@example.test' where id = $1`, [bala]);
    await c.query(`insert into stu.guardians (group_id, student_id, relation, name, mobile, is_primary) values ($1, $2, 'mother', 'Uma Rao', '9822066666', true)`, [g, bala]);
    await c.query(`update stu.enrolments set status = 'withdrawn' where id = $1`, [ids.Bala]);
    await c.query(`update stu.enrolment_status_history set changed_at = timestamptz '2023-08-01 10:00+05:30' where enrolment_id = $1 and to_status = 'withdrawn'`, [ids.Bala]);
    // Old and new in-app notifications for a teacher.
    await c.query(`insert into ntf.notifications (user_id, group_id, institution_id, kind, title, created_at) values ($1, $2, $3, 'test.old', 'Old news', now() - interval '3 years'), ($1, $2, $3, 'test.new', 'New news', now())`, [
      w.users.facultyA.id, g, i,
    ]);
  });
});
afterAll(async () => {
  await t?.close();
});

describe('retention (DPDP: erase personal data once it is no longer needed)', () => {
  it('starts with every rule off and only the office of the institution may set one', async () => {
    const o = await instA.get(`/retention?institutionId=${w.institutions.a}`);
    expect(o.status).toBe(200);
    expect(o.body).toMatchObject({ rules: [], runs: [], canManage: true });
    expect((await instA.post('/retention/applications/run', { institutionId: w.institutions.a })).status).toBe(409);
    expect((await instB.get(`/retention?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await faculty.get(`/retention?institutionId=${w.institutions.a}`)).status).toBe(403);
    expect((await instB.put('/retention/applications', { institutionId: w.institutions.a, keepMonths: 12, enabled: true })).status).toBe(404);
    expect((await instA.put('/retention/applications', { institutionId: w.institutions.a, keepMonths: 0, enabled: true })).status).toBe(422);
    expect((await instA.put('/retention/everything', { institutionId: w.institutions.a, keepMonths: 12, enabled: true })).status).toBe(422);
  });

  it('previews what a period would remove without removing anything', async () => {
    const p = await instA.get(`/retention/applications/preview?institutionId=${w.institutions.a}&keepMonths=12`);
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ count: 2, examples: [{ since: '2024-06-30' }, { since: '2024-06-30' }] });
    expect((await instA.get(`/retention/applications/preview?institutionId=${w.institutions.a}&keepMonths=60`)).body.count).toBe(0);
    expect((await instA.get(`/retention/former_students/preview?institutionId=${w.institutions.a}&keepMonths=12`)).body).toMatchObject({ count: 1, examples: [{ since: '2023-08-01' }] });
    expect((await instA.get(`/retention/notifications/preview?institutionId=${w.institutions.a}&keepMonths=24`)).body.count).toBe(1);
    const left = await owner((c) => c.query('select count(*)::int as n from adm.applications where cycle_id = $1', [ids.cycle]));
    expect(left.rows[0].n).toBe(2);
  });

  it('a rule saved but off removes nothing; turned on, running it removes what the preview showed and is recorded', async () => {
    const saved = await instA.put('/retention/applications', { institutionId: w.institutions.a, keepMonths: 12, enabled: false });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ keepMonths: 12, enabled: false });
    expect((await instA.post('/retention/applications/run', { institutionId: w.institutions.a })).status).toBe(409);
    expect((await instA.put('/retention/applications', { institutionId: w.institutions.a, keepMonths: 12, enabled: true })).status).toBe(412);
    const on = await instA.put('/retention/applications', { institutionId: w.institutions.a, keepMonths: 12, enabled: true, version: saved.body.version });
    expect(on.body.enabled).toBe(true);

    const run = await instA.post('/retention/applications/run', { institutionId: w.institutions.a });
    expect(run.status).toBe(200);
    expect(run.body.removed).toBe(2);
    await owner(async (c) => {
      expect((await c.query('select count(*)::int as n from adm.applications where cycle_id = $1', [ids.cycle])).rows[0].n).toBe(0);
      const audit = (await c.query(`select before, after from ops.audit_logs where entity_type = 'adm.applications' and action = 'delete' and institution_id = $1`, [w.institutions.a])).rows;
      expect(audit).toHaveLength(2);
      for (const a of audit) {
        expect(JSON.stringify(a.before)).not.toContain('Kiran');
        expect(JSON.stringify(a.before)).not.toContain('9822099999');
        expect(Object.keys(a.before)).toEqual(['id']);
      }
    });
    const o = (await instA.get(`/retention?institutionId=${w.institutions.a}`)).body;
    expect(o.runs[0]).toMatchObject({ category: 'applications', keepMonths: 12, removed: 2 });
    expect(o.runs[0].runBy).toBeTruthy();
  });

  it('erases former students’ contact details but keeps the student record, and clears old notifications', async () => {
    await instA.put('/retention/former_students', { institutionId: w.institutions.a, keepMonths: 24, enabled: true });
    await instA.put('/retention/notifications', { institutionId: w.institutions.a, keepMonths: 24, enabled: true });
    expect((await instA.post('/retention/former_students/run', { institutionId: w.institutions.a })).body.removed).toBe(1);
    expect((await instA.post('/retention/notifications/run', { institutionId: w.institutions.a })).body.removed).toBe(1);
    await owner(async (c) => {
      const s = (await c.query('select first_name, mobile, email from stu.students where id = $1', [ids.balaStudent])).rows[0];
      expect(s).toEqual({ first_name: 'Bala', mobile: null, email: null });
      expect((await c.query('select mobile from stu.guardians where student_id = $1', [ids.balaStudent])).rows[0].mobile).toBeNull();
      const audit = (await c.query(`select after from ops.audit_logs where entity_type = 'stu.students' and entity_id = $1 and action = 'update' order by at desc limit 1`, [ids.balaStudent])).rows[0];
      expect(audit.after).toEqual({ id: ids.balaStudent, erased: ['email', 'mobile'] });
      expect((await c.query(`select array_agg(kind order by kind) as k from ntf.notifications where user_id = $1`, [w.users.facultyA.id])).rows[0].k).toEqual(['test.new']);
    });
    // Running again finds nothing left.
    expect((await instA.post('/retention/former_students/run', { institutionId: w.institutions.a })).body.removed).toBe(0);
  });

  it('the daily schedule applies enabled rules once a day', async () => {
    const n = await t.app.get((await import('../src/prv/retention.service')).RetentionService).sweep();
    expect(n).toBe(0);
    const runs = await owner((c) => c.query(`select category from prv.retention_runs where institution_id = $1 and run_by is null order by category`, [w.institutions.a]));
    expect(runs.rows.map((r) => r.category)).toEqual(['applications', 'former_students', 'notifications']);
    await t.app.get((await import('../src/prv/retention.service')).RetentionService).sweep();
    expect((await owner((c) => c.query(`select count(*)::int as n from prv.retention_runs where run_by is null and institution_id = $1`, [w.institutions.a]))).rows[0].n).toBe(3);
  });
});
