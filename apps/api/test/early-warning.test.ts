import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
const ids: Record<string, string> = {};

type Flag = { id: string; studentName: string; ruleName: string; status: string; lastValue: number; detail: string; version: number; canAct: boolean; mentorName: string | null };
const flags = async (c: Client, q = '') => {
  const r = await c.get(`/early-warning/flags?institutionId=${w.institutions.a}${q}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as Flag[];
};
const names = (fs: Flag[]) => fs.map((f) => `${f.studentName.split(' ')[0]}:${f.ruleName}`).sort();
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  Object.assign(ids, await seedClass(t, w));
});

afterAll(() => t?.close());

describe('early warning (DSH-02)', () => {
  it('lets the institution set its own rules, each checked for its settings', async () => {
    const base = { institutionId: w.institutions.a, severity: 'high' };
    // Settings must fit the kind of rule.
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Low attendance', kind: 'attendance_below', params: { percent: 75 } })).status).toBe(422);
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Low attendance', kind: 'attendance_below', params: { percent: 175, days: 7, minLectures: 3 } })).status).toBe(422);
    const rules = [
      { name: 'Attendance under 60% this week', kind: 'attendance_below', params: { percent: 60, days: 7, minLectures: 3 } },
      { name: 'Unit tests under 40%', kind: 'marks_below', params: { percent: 40, days: 30, minAssessments: 1 }, severity: 'medium' },
      { name: 'Fees overdue', kind: 'fees_overdue', params: { graceDays: 15, minAmount: 1000 }, severity: 'low' },
      { name: 'Two or more backlogs', kind: 'backlogs', params: { count: 2 } },
    ];
    for (const r of rules) {
      const res = await instA.post('/early-warning/rules', { ...base, ...r });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      ids[r.kind] = res.body.id;
    }
    expect((await instA.post('/early-warning/rules', { ...base, ...rules[0] })).status).toBe(409);
    // Only those who manage rules set them; nobody outside the institution sees them.
    expect((await hod.post('/early-warning/rules', { ...base, ...rules[3], name: 'Other' })).status).toBe(403);
    expect((await instB.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await faculty.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).status).toBe(200);
  });

  it('assigns mentors from the institution’s staff', async () => {
    const staff = await instA.get(`/early-warning/staff?institutionId=${w.institutions.a}`);
    expect(staff.body.data.map((s: { id: string }) => s.id)).toContain(w.users.facultyA.id);
    expect(staff.body.data.map((s: { id: string }) => s.id)).not.toContain(w.users.instAdminB.id);
    expect((await instA.put('/early-warning/mentors', { enrolmentIds: [ids.Bala], mentorUserId: w.users.instAdminB.id })).status).toBe(409);
    expect((await faculty.put('/early-warning/mentors', { enrolmentIds: [ids.Bala], mentorUserId: w.users.facultyA.id })).status).toBe(403);
    // The HOD assigns mentors in the department.
    const r = await hod.put('/early-warning/mentors', { enrolmentIds: [ids.Bala, ids.Chitra], mentorUserId: w.users.facultyA.id });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const list = await hod.get(`/early-warning/mentors?batchId=${ids.batch}`);
    expect(Object.fromEntries(list.body.data.map((s: { name: string; mentorName: string | null }) => [s.name.split(' ')[0], s.mentorName]))).toEqual({
      Asha: null, Bala: 'faculty-a', Chitra: 'faculty-a',
    });
    expect((await instB.get(`/early-warning/mentors?batchId=${ids.batch}`)).status).toBe(404);
  });

  it('flags students by the rules, tells the mentor, and keeps flags to those who may see them', async () => {
    expect((await hod.post('/early-warning/run', { institutionId: w.institutions.a })).status).toBe(403);
    // The institution sends early warnings to mentors by SMS too; the mentor has a mobile number.
    const tpl = await instA.post('/notification-templates', {
      institutionId: w.institutions.a, kind: 'ews.flag', channel: 'sms', body: '{{institution}}: {{title}}. {{body}} {{link}}', dltTemplateId: '1107161234567890124',
    });
    expect(tpl.status, JSON.stringify(tpl.body)).toBe(201);
    await owner((c) => c.query(`update iam.users set mobile = $2 where id = $1`, [w.users.facultyA.id, '+919812345678']));
    const run = await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body).toEqual({ raised: 4, live: 4 });
    const all = await flags(instA);
    expect(names(all)).toEqual(['Bala:Attendance under 60% this week', 'Bala:Unit tests under 40%', 'Chitra:Fees overdue', 'Chitra:Two or more backlogs']);
    const att = all.find((f) => f.ruleName.startsWith('Attendance'))!;
    expect(att.lastValue).toBe(25);
    expect(att.detail).toBe('Attendance 25% over the last 7 days (4 lectures)');
    expect(all.find((f) => f.ruleName === 'Fees overdue')!.detail).toMatch(/^₹5000 overdue on 1 invoice/);
    // Checking again raises nothing new.
    expect((await instA.post('/early-warning/run', { institutionId: w.institutions.a })).body).toEqual({ raised: 0, live: 4 });

    // The mentor was told once per flag.
    const told = await owner(async (c) =>
      (await c.query(`select count(*)::int as n from ntf.notifications where user_id = $1 and kind = 'ews.flag'`, [w.users.facultyA.id])).rows[0].n,
    );
    expect(told).toBe(4);
    // ...and each flag is queued as an SMS to the mentor's mobile, masked in the log.
    const texts = await owner(async (c) =>
      (await c.query(`select status::text, to_masked from ntf.deliveries where user_id = $1 and kind = 'ews.flag' and channel = 'sms'`, [w.users.facultyA.id])).rows,
    );
    expect(texts).toHaveLength(4);
    for (const d of texts) {
      expect(d.status).toBe('queued');
      expect(d.to_masked).not.toContain('12345');
      expect(d.to_masked).toMatch(/678$/);
    }
    // The sender is shared by every test file: pause the template and drop these messages so no other test sends them.
    await owner(async (c) => {
      await c.query(`update ntf.templates set active = false where id = $1`, [tpl.body.id]);
      await c.query(`delete from ntf.deliveries where user_id = $1 and kind = 'ews.flag'`, [w.users.facultyA.id]);
    });
    // The mentor sees their mentees' flags; HOD sees the department's; another institution sees nothing.
    expect(await flags(faculty, '&mine=true')).toHaveLength(4);
    expect(await flags(hod)).toHaveLength(4);
    expect((await instB.get(`/early-warning/flags?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await instB.get(`/early-warning/flags/${att.id}`)).status).toBe(404);
    // Flags never change the student's records: attendance and marks are as they were.
    const marks = await owner(async (c) => (await c.query(`select count(*)::int as n from att.marks where enrolment_id = $1`, [ids.Bala])).rows[0].n);
    expect(marks).toBe(4);
  });

  it('records interventions and closes a flag with its outcome; clears flags whose condition no longer holds', async () => {
    const all = await flags(faculty, '&mine=true');
    const att = all.find((f) => f.ruleName.startsWith('Attendance'))!;
    expect(att.canAct).toBe(true);
    expect((await faculty.post(`/early-warning/flags/${att.id}/interventions`, { kind: 'meeting', happenedOn: day(1), notes: 'Met Bala' })).status).toBe(422);
    const i = await faculty.post(`/early-warning/flags/${att.id}/interventions`, {
      kind: 'meeting', happenedOn: day(0), notes: 'Met Bala; she was unwell. Agreed a catch-up plan.', followUpOn: day(7),
    });
    expect(i.status, JSON.stringify(i.body)).toBe(201);
    expect(i.body.status).toBe('in_progress');
    expect(i.body.interventionList).toHaveLength(1);
    expect(i.body.interventionList[0].by).toBe('faculty-a');
    const closed = await faculty.postIf(`/early-warning/flags/${att.id}/close`, i.body.version, { outcome: 'Attendance back above 80% after the plan.' });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect((await faculty.post(`/early-warning/flags/${att.id}/interventions`, { kind: 'other', happenedOn: day(0), notes: 'Late note' })).status).toBe(409);

    // Chitra pays: on the next check her fees flag clears by itself.
    await owner(async (c) => {
      await c.query(`update fin.invoices set paid = 5000 where enrolment_id = $1`, [ids.Chitra]);
    });
    const run = await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    // Bala's attendance still matches, so a new flag is raised after the closed one.
    expect(run.body).toEqual({ raised: 1, live: 3 });
    const fees = (await flags(instA, '&status=cleared'))[0];
    expect(fees.ruleName).toBe('Fees overdue');
    // Switching a rule off clears its flags.
    const rules = (await instA.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).body.data as { id: string; kind: string; version: number }[];
    const backlog = rules.find((r) => r.kind === 'backlogs')!;
    expect((await instA.patch(`/early-warning/rules/${backlog.id}`, { active: false }, backlog.version)).status).toBe(200);
    await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    expect(names(await flags(instA))).toEqual(['Bala:Attendance under 60% this week', 'Bala:Unit tests under 40%']);
    expect((await flags(instA, '&status=closed'))[0].studentName).toMatch(/^Bala/);
  });

  it('runs the daily check for every institution with active rules', async () => {
    await owner(async (c) => {
      await c.query(`update ews.rules set last_run_at = now() - interval '1 day' where institution_id = $1`, [w.institutions.a]);
    });
    const n = await t.app.get((await import('../src/ews/early-warning.service')).EarlyWarningService).sweep();
    expect(n).toBeGreaterThanOrEqual(0);
    const last = await owner(async (c) => (await c.query(`select min(last_run_at) > now() - interval '1 minute' as fresh from ews.rules where institution_id = $1 and active`, [w.institutions.a])).rows[0].fresh);
    expect(last).toBe(true);
  });

  it('flags a student by a combined rule only when every condition holds at once', async () => {
    const base = { institutionId: w.institutions.a, severity: 'high', kind: 'combined' };
    const att = { kind: 'attendance_below', params: { percent: 60, days: 7, minLectures: 3 } };
    const marks = { kind: 'marks_below', params: { percent: 40, days: 30, minAssessments: 1 } };
    const fees = { kind: 'fees_overdue', params: { graceDays: 15, minAmount: 1000 } };
    // Two to four conditions, each a simple kind with its own settings.
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Only one', params: { conditions: [att] } })).status).toBe(422);
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Nested', params: { conditions: [att, { kind: 'combined', params: {} }] } })).status).toBe(422);
    expect((await instA.post('/early-warning/rules', { ...base, name: 'Bad', params: { conditions: [att, { kind: 'marks_below', params: { percent: 40 } }] } })).status).toBe(422);
    // The database refuses one that slipped past the API too.
    await expect(owner((c) => c.query(
      `insert into ews.rules (group_id, institution_id, name, kind, params, severity) values ($1, $2, 'Direct', 'combined', $3, 'low')`,
      [w.groups.g1, w.institutions.a, JSON.stringify({ conditions: [att] })],
    ))).rejects.toThrow(/two to four/);

    const both = await instA.post('/early-warning/rules', { ...base, name: 'Low attendance and low marks', params: { conditions: [att, marks] } });
    expect(both.status, JSON.stringify(both.body)).toBe(201);
    expect(both.body).toMatchObject({ kind: 'combined', params: { conditions: [att, marks] } });
    const none = await instA.post('/early-warning/rules', { ...base, name: 'Low attendance and fees overdue', params: { conditions: [att, fees] } });
    expect(none.status).toBe(201);

    await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    const live = await flags(instA);
    const combined = live.filter((f) => f.ruleName.startsWith('Low attendance and'));
    // Bala has low attendance and low marks, but no overdue fees.
    expect(names(combined)).toEqual(['Bala:Low attendance and low marks']);
    expect(combined[0].detail).toBe('Attendance 25% over the last 7 days (4 lectures); ' + live.find((f) => f.ruleName === 'Unit tests under 40%')!.detail);
    expect(combined[0].lastValue).toBe(25);

    // Switched off again, so the dashboards below count only the simple rules' flags.
    const now = (await instA.get(`/early-warning/rules?institutionId=${w.institutions.a}`)).body.data as { id: string; version: number }[];
    for (const r of now.filter((x) => x.id === both.body.id || x.id === none.body.id)) {
      expect((await instA.patch(`/early-warning/rules/${r.id}`, { active: false }, r.version)).status).toBe(200);
    }
    await instA.post('/early-warning/run', { institutionId: w.institutions.a });
    expect((await flags(instA)).some((f) => f.ruleName.startsWith('Low attendance and'))).toBe(false);
  });

  it('shows week by week how many flags were live, raised, closed and cleared', async () => {
    // Move the history back: every flag raised three weeks ago, and those that ended, ended two weeks ago.
    // Ended flags cannot change, so the guard is lifted for this rewrite of the dates only.
    const counts = await owner(async (c) => {
      await c.query('alter table ews.flags disable trigger check_flag');
      await c.query(`update ews.flags set raised_at = now() - interval '21 days', checked_at = now() - interval '21 days' where institution_id = $1`, [w.institutions.a]);
      await c.query(`update ews.flags set closed_at = now() - interval '14 days' where institution_id = $1 and closed_at is not null`, [w.institutions.a]);
      await c.query('alter table ews.flags enable trigger check_flag');
      return (
        await c.query(
          `select count(*)::int as total, count(*) filter (where status in ('open', 'in_progress'))::int as live,
                  count(*) filter (where status = 'closed')::int as closed, count(*) filter (where status = 'cleared')::int as cleared
             from ews.flags where institution_id = $1`,
          [w.institutions.a],
        )
      ).rows[0] as { total: number; live: number; closed: number; cleared: number };
    });
    expect(counts.closed).toBeGreaterThan(0);
    expect(counts.cleared).toBeGreaterThan(0);

    type Week = { weekStart: string; weekEnd: string; live: number; high: number; medium: number; low: number; raised: number; closed: number; cleared: number };
    const r = await instA.get(`/early-warning/trends?institutionId=${w.institutions.a}&weeks=8`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const weeks = r.body.weeks as Week[];
    expect(weeks).toHaveLength(8);
    // Weeks start on Monday and follow one another; the last one ends today.
    for (const [i, x] of weeks.entries()) {
      expect(new Date(`${x.weekStart}T00:00:00Z`).getUTCDay()).toBe(1);
      if (i) expect(Date.parse(x.weekStart) - Date.parse(weeks[i - 1].weekStart)).toBe(7 * 86400000);
    }
    const back = (days: number) => new Date(Date.now() + 5.5 * 3600000 - days * 86400000).toISOString().slice(0, 10);
    expect(weeks[7].weekEnd).toBe(back(0));
    const weekOf = (d: string) => weeks.findIndex((x) => x.weekStart <= d && d <= x.weekEnd);
    const raisedIn = weekOf(back(21));
    const endedIn = weekOf(back(14));
    expect(raisedIn).toBe(4);
    expect(endedIn).toBe(5);
    // Nothing before the flags were raised; all of them live at the end of that week; then only those still live.
    expect(weeks.slice(0, raisedIn).every((x) => x.live === 0 && x.raised === 0)).toBe(true);
    expect(weeks[raisedIn]).toMatchObject({ live: counts.total, raised: counts.total, closed: 0, cleared: 0 });
    expect(weeks[endedIn]).toMatchObject({ live: counts.live, raised: 0, closed: counts.closed, cleared: counts.cleared });
    expect(weeks[7].live).toBe(counts.live);
    expect(weeks[7].high + weeks[7].medium + weeks[7].low).toBe(counts.live);
    // Per rule: raised in the period and live now.
    const byRule = r.body.byRule as { ruleName: string; raised: number; live: number }[];
    expect(byRule.reduce((n, x) => n + x.raised, 0)).toBe(counts.total);
    expect(byRule.reduce((n, x) => n + x.live, 0)).toBe(counts.live);

    // A shorter look back gives the same last weeks.
    const short = (await instA.get(`/early-warning/trends?institutionId=${w.institutions.a}&weeks=4`)).body;
    expect(short.weeks).toEqual(weeks.slice(4));
    // The mentor's own view counts their mentees only; another institution sees nothing; the range is limited.
    const mine = (await faculty.get(`/early-warning/trends?institutionId=${w.institutions.a}&weeks=8&mine=true`)).body.weeks as Week[];
    const mentees = await owner(async (c) =>
      (await c.query(
        `select count(*)::int as n from ews.flags f join ews.mentors m on m.enrolment_id = f.enrolment_id where f.institution_id = $1 and m.mentor_user_id = $2`,
        [w.institutions.a, w.users.facultyA.id],
      )).rows[0].n,
    );
    expect(mine[raisedIn].raised).toBe(mentees);
    // A mentor need not choose an institution for their own mentees; anyone else must.
    expect((await faculty.get('/early-warning/trends?weeks=8&mine=true')).body.weeks).toEqual(mine);
    expect((await instA.get('/early-warning/trends?weeks=8')).status).toBe(422);
    expect((await instB.get(`/early-warning/trends?institutionId=${w.institutions.a}`)).status).toBe(404);
    expect((await instA.get(`/early-warning/trends?institutionId=${w.institutions.a}&weeks=3`)).status).toBe(422);
    expect((await instA.get(`/early-warning/trends?institutionId=${w.institutions.a}&weeks=53`)).status).toBe(422);
  });
});

describe('role dashboards (DSH-01)', () => {
  type Card = { key: string; value: number; detail: string | null };
  const cards = async (c: Client) => {
    const r = await c.get('/dashboard');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return Object.fromEntries((r.body.cards as Card[]).map((x) => [x.key, x]));
  };

  it('shows each user live figures for their own scope only', async () => {
    const a = await cards(instA);
    expect(a.students.value).toBe(3);
    expect(a.ews.value).toBe(2);
    expect(a.ews.detail).toBe('1 high severity, 2 with no intervention yet');
    expect(a['fees-overdue'].value).toBe(0);
    expect(a['fees-month']).toBeDefined();
    // The HOD's figures are the department's; the mentor sees their mentees.
    const h = await cards(hod);
    expect(h.students.value).toBe(3);
    expect(h.ews.value).toBe(2);
    expect(h['fees-overdue']).toBeUndefined();
    const f = await cards(faculty);
    expect(f['ews-mine'].value).toBe(1);
    expect(f['ews-mine'].detail).toBe('of 2 mentees');
    expect(f.students).toBeUndefined();
    expect(f.ews).toBeUndefined();
    // Another institution's administrator sees none of college A's students or flags.
    const b = await cards(instB);
    expect(b.students.value).toBe(0);
    expect(b.ews.value).toBe(0);
    // A user with no roles gets an empty dashboard, not an error.
    const none = await Client.signIn(t, w.users.noRoles);
    expect((await none.get('/dashboard')).body.cards).toEqual([]);
  });
});
