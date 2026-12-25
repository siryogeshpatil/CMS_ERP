import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let faculty: Client;
let ids: Record<string, string>;
const students: Record<string, Client> = {};
const PASSWORD = 'Student-passphrase-2026';
const emailOf = (k: string) => `${k}.elective.${w.suffix}@example.test`.toLowerCase();
type Subject = { subjectId: string; code: string; seatsLeft: number | null; missingPrerequisites: string[]; registrationId: string | null };
type Win = { id: string; open: boolean; subjects: Subject[] };
const mine = async (k: string) => (await students[k].get(`/me/enrolments/${ids[k]}/electives`)).body.data as Win[];
const subj = (win: Win, code: string) => win.subjects.find((s) => s.code === code)!;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w, {
    electives: [
      { code: 'ECO201', group: 'A' },
      { code: 'HIS201', group: 'A' },
      { code: 'MKT201', group: 'B' },
    ],
  });
  await owner(async (c) => {
    for (const k of ['Asha', 'Bala', 'Chitra']) {
      await c.query(`update stu.students set email = $2 where id = (select student_id from stu.enrolments where id = $1)`, [ids[k], emailOf(k)]);
    }
    // Asha passed COM101 in the published semester 1 result; the others have not.
    await c.query('alter table exm.results disable trigger user');
    await c.query(
      `update exm.results set subjects = jsonb_build_array(jsonb_build_object('subjectId', $2::text, 'code', 'COM101', 'passed', true)) where enrolment_id = $1`,
      [ids.Asha, ids.subject],
    );
    await c.query('alter table exm.results enable trigger user');
  });
  for (const k of ['Asha', 'Bala', 'Chitra']) {
    const sid = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids[k]])).rows[0].student_id);
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${sid}/portal-access`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
  }
});
afterAll(() => t.close());

describe('prerequisites', () => {
  it('sets the subjects a subject requires, and refuses loops and other colleges', async () => {
    const put = await instA.put(`/subjects/${ids.ECO201}/prerequisites`, { requires: [ids.subject] });
    expect(put.status).toBe(200);
    expect(put.body.data.map((s: { code: string }) => s.code)).toEqual(['COM101']);
    const loop = await instA.put(`/subjects/${ids.subject}/prerequisites`, { requires: [ids.ECO201] });
    expect(loop.status).toBe(422);
    expect(loop.body.detail).toMatch(/prerequisite of itself/);
    expect((await instB.get(`/subjects/${ids.ECO201}/prerequisites`)).status).toBe(404);
    expect((await faculty.put(`/subjects/${ids.ECO201}/prerequisites`, { requires: [] })).status).toBe(403);
  });
});

describe('registration window', () => {
  it('opens for a period that has electives, with seats per subject', async () => {
    const none = await instA.post('/elective-windows', { batchId: ids.batch, periodSeq: 2, opensOn: day(-1), closesOn: day(5) });
    expect(none.status).toBe(422);
    expect(none.body.detail).toMatch(/no elective subjects/);
    const badSeats = await instA.post('/elective-windows', { batchId: ids.batch, periodSeq: 1, opensOn: day(-1), closesOn: day(5), seats: { [ids.subject]: 3 } });
    expect(badSeats.status).toBe(422);
    const win = await instA.post('/elective-windows', { batchId: ids.batch, periodSeq: 1, opensOn: day(-1), closesOn: day(5), seats: { [ids.HIS201]: 1 } });
    expect(win.status).toBe(201);
    expect(win.body).toMatchObject({ periodSeq: 1, choicesPerGroup: 1, incomplete: 3, groups: ['A', 'B'] });
    expect(win.body.subjects.map((s: { code: string; seats: number | null; prerequisites: string[] }) => [s.code, s.seats, s.prerequisites])).toEqual([
      ['ECO201', null, ['COM101']],
      ['HIS201', 1, []],
      ['MKT201', null, []],
    ]);
    ids.window = win.body.id;
    expect((await instB.get(`/elective-windows/${ids.window}`)).status).toBe(404);
    expect((await instB.get(`/elective-windows?batchId=${ids.batch}`)).body.data).toHaveLength(0);
  });
});

describe('students choose', () => {
  it('a student registers within the window, one per group, with prerequisites and seats enforced', async () => {
    let a = (await mine('Asha'))[0];
    expect(a.open).toBe(true);
    expect(subj(a, 'ECO201').missingPrerequisites).toEqual([]);
    const reg = (k: string, code: string) => students[k].post(`/me/enrolments/${ids[k]}/electives`, { windowId: ids.window, subjectId: ids[code] });

    const b = (await mine('Bala'))[0];
    expect(subj(b, 'ECO201').missingPrerequisites).toEqual(['COM101']);
    const blocked = await reg('Bala', 'ECO201');
    expect(blocked.status).toBe(409);
    expect(blocked.body.detail).toMatch(/Pass COM101 first/);

    expect((await reg('Asha', 'ECO201')).status).toBe(200);
    const second = await reg('Asha', 'HIS201');
    expect(second.status).toBe(409);
    expect(second.body.detail).toMatch(/choose 1 subject/);
    expect((await reg('Asha', 'MKT201')).status).toBe(200);

    expect((await reg('Bala', 'HIS201')).status).toBe(200);
    const full = await reg('Chitra', 'HIS201');
    expect(full.status).toBe(409);
    expect(full.body.detail).toMatch(/No seats/);
    expect(subj((await mine('Chitra'))[0], 'HIS201').seatsLeft).toBe(0);
    // Someone else's enrolment is not theirs to change.
    expect((await students.Chitra.post(`/me/enrolments/${ids.Asha}/electives`, { windowId: ids.window, subjectId: ids.MKT201 })).status).toBe(404);

    // Asha swaps group B by dropping and choosing again (the only subject there is MKT201).
    a = (await mine('Asha'))[0];
    expect((await students.Asha.post(`/me/enrolments/${ids.Asha}/electives/${subj(a, 'MKT201').registrationId}/drop`)).status).toBe(200);
    expect(subj((await mine('Asha'))[0], 'MKT201').registrationId).toBeNull();
    expect((await reg('Asha', 'MKT201')).status).toBe(200);
  });

  it('the office registers outside the window and may waive a prerequisite with a reason', async () => {
    await owner((c) => c.query(`update stu.elective_windows set opens_on = $2, closes_on = $2 where id = $1`, [ids.window, day(-3)]));
    expect((await students.Chitra.post(`/me/enrolments/${ids.Chitra}/electives`, { windowId: ids.window, subjectId: ids.MKT201 })).body.detail).toMatch(
      /registration is open from/,
    );
    const noWaiver = await instA.post(`/elective-windows/${ids.window}/registrations`, { enrolmentId: ids.Chitra, subjectId: ids.ECO201 });
    expect(noWaiver.status).toBe(409);
    const waived = await instA.post(`/elective-windows/${ids.window}/registrations`, {
      enrolmentId: ids.Chitra, subjectId: ids.ECO201, waiverReason: 'Cleared COM101 at her previous college',
    });
    expect(waived.status).toBe(200);
    const mk = await instA.post(`/elective-windows/${ids.window}/registrations`, { enrolmentId: ids.Chitra, subjectId: ids.MKT201 });
    expect(mk.status).toBe(200);
    const st = Object.fromEntries((mk.body.students as { name: string; complete: boolean; choices: unknown[] }[]).map((s) => [s.name, s]));
    expect(st['Chitra Rao'].complete).toBe(true);
    expect(st['Bala Rao'].complete).toBe(false); // nothing from group B yet
    expect(mk.body.incomplete).toBe(1);
    expect((await faculty.post(`/elective-windows/${ids.window}/registrations`, { enrolmentId: ids.Bala, subjectId: ids.MKT201 })).status).toBe(403);
  });
});

describe('class lists follow registrations', () => {
  it('attendance, marks and results include an elective only for its students', async () => {
    // A lecture and an approved scheme for ECO201 (Asha and Chitra take it; Bala does not).
    const lecture = await owner(async (c) => {
      const ta = (
        await c.query(
          `insert into tt.teaching_assignments (group_id, institution_id, term_id, batch_id, subject_id, faculty_user_id) values ($1, $2, $3, $4, $5, $6) returning id`,
          [w.groups.g1, w.institutions.a, ids.term, ids.batch, ids.ECO201, w.users.facultyA.id],
        )
      ).rows[0].id;
      await c.query(`insert into tt.slots (group_id, institution_id, assignment_id, weekday, start_time, end_time) values ($1, $2, $3, 3, '14:00', '15:00')`, [
        w.groups.g1, w.institutions.a, ta,
      ]);
      return (
        await c.query(
          `insert into tt.lectures (group_id, institution_id, lecture_no, assignment_id, term_id, batch_id, subject_id, kind, faculty_user_id,
                                    scheduled_faculty_user_id, lecture_date, start_time, end_time, status)
           values ($1, $2, $3, $4, $5, $6, $7, 'lecture', $8, $8, $9, '14:00', '15:00', 'scheduled') returning id`,
          [w.groups.g1, w.institutions.a, `EL${w.suffix}`, ta, ids.term, ids.batch, ids.ECO201, w.users.facultyA.id, day(-1)],
        )
      ).rows[0].id;
    });
    const reg = await faculty.get(`/lectures/${lecture}/attendance`);
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const names = (reg.body.roster ?? reg.body.students ?? reg.body.data).map((r: { name: string }) => r.name);
    expect(names).toEqual(['Asha Rao', 'Chitra Rao']);
    const refused = await owner(async (c) => {
      const code = (await c.query(`select id from att.status_codes where group_id = $1 limit 1`, [w.groups.g1])).rows[0].id;
      try {
        await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [
          w.groups.g1, w.institutions.a, lecture, ids.Bala, code,
        ]);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(refused).toMatch(/not registered for this elective/);

    // The office drops HIS201 for Bala.
    const win = (await instA.get(`/elective-windows/${ids.window}`)).body;
    const bala = (win.students as { name: string; choices: { id: string; subjectId: string }[] }[]).find((s) => s.name === 'Bala Rao')!;
    const drop = await instA.post(`/subject-registrations/${bala.choices[0].id}/withdraw`);
    expect(drop.status).toBe(200);
    expect(drop.body.students.find((s: { name: string }) => s.name === 'Bala Rao').choices).toHaveLength(0);

    // Bala's timetable and Asha's: only Asha's shows the elective.
    const tt = async (k: string) => (await students[k].get(`/me/enrolments/${ids[k]}/timetable`)).body;
    expect(JSON.stringify(await tt('Asha'))).toContain('ECO201');
    expect(JSON.stringify(await tt('Bala'))).not.toContain('ECO201');

    // The ECO201 mark sheet lists only its students, and a student with attendance in it cannot drop it.
    const sheet = await owner(async (c) => {
      const type = (await c.query(`select id from exm.exam_types where group_id = $1 limit 1`, [w.groups.g1])).rows[0].id;
      const scheme = (
        await c.query(
          `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
           values ($1, $2, $3, $4, $5, '{"internal": {"formula": "sum", "outOf": 20}}') returning id`,
          [w.groups.g1, w.institutions.a, ids.pv, ids.ECO201, ids.year],
        )
      ).rows[0].id;
      const comp = (
        await c.query(`insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, 1, 'UT1', 20) returning id`, [
          w.groups.g1, w.institutions.a, scheme, type,
        ])
      ).rows[0].id;
      await c.query(`update exm.schemes set status = 'approved' where id = $1`, [scheme]);
      const code = (await c.query(`select id from att.status_codes where group_id = $1 limit 1`, [w.groups.g1])).rows[0].id;
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [
        w.groups.g1, w.institutions.a, lecture, ids.Asha, code,
      ]);
      return (await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4) returning id`, [w.groups.g1, w.institutions.a, comp, ids.batch]))
        .rows[0].id;
    });
    const ms = await instA.get(`/mark-sheets/${sheet}`);
    expect(ms.status, JSON.stringify(ms.body)).toBe(200);
    expect(ms.body.roster.map((r: { name: string }) => r.name)).toEqual(['Asha Rao', 'Chitra Rao']);
    const asha = (win.students as { name: string; choices: { id: string; subjectId: string }[] }[]).find((s) => s.name === 'Asha Rao')!;
    const eco = asha.choices.find((c) => c.subjectId === ids.ECO201)!;
    const stuck = await instA.post(`/subject-registrations/${eco.id}/withdraw`);
    expect(stuck.status).toBe(409);
    expect(stuck.body.detail).toMatch(/already recorded/);

    // The audit trail has the registrations.
    const audit = await owner(async (c) =>
      (await c.query(`select distinct action from ops.audit_logs where entity_type = 'stu.subject_registrations' and institution_id = $1 order by 1`, [w.institutions.a])).rows.map(
        (r) => r.action,
      ),
    );
    expect(audit).toEqual(['insert', 'update']);
  });
});

describe('results', () => {
  it('count an elective only for the students who take it', async () => {
    await owner(async (c) => {
      const g = w.groups.g1;
      const i = w.institutions.a;
      const type = (await c.query(`select id from exm.exam_types where group_id = $1 limit 1`, [g])).rows[0].id;
      // MKT201's scheme and sheet; ECO201's sheet exists from the class list story.
      const scheme = (
        await c.query(
          `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
           values ($1, $2, $3, $4, $5, '{"internal": {"formula": "sum", "outOf": 20}}') returning id`,
          [g, i, ids.pv, ids.MKT201, ids.year],
        )
      ).rows[0].id;
      const comp = (
        await c.query(`insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, 1, 'UT1', 20) returning id`, [
          g, i, scheme, type,
        ])
      ).rows[0].id;
      await c.query(`update exm.schemes set status = 'approved' where id = $1`, [scheme]);
      await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4)`, [g, i, comp, ids.batch]);
      const sheets = (
        await c.query(
          `select ms.id, s.subject_id from exm.mark_sheets ms join exm.scheme_components sc on sc.id = ms.component_id join exm.schemes s on s.id = sc.scheme_id
            where ms.batch_id = $1 and s.subject_id = any ($2::uuid[])`,
          [ids.batch, [ids.ECO201, ids.MKT201]],
        )
      ).rows;
      for (const sh of sheets) {
        for (const k of ['Asha', 'Chitra']) {
          await c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks) values ($1, $2, $3, $4, 'present', 15)`, [g, i, sh.id, ids[k]]);
        }
        // Bala does not take these subjects, so the database refuses marks for her.
        await expect(
          c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks) values ($1, $2, $3, $4, 'present', 15)`, [g, i, sh.id, ids.Bala]),
        ).rejects.toThrow(/not registered for this elective/);
        for (const st of ['submitted', 'reviewed', 'approved']) await c.query(`update exm.mark_sheets set status = $2 where id = $1`, [sh.id, st]);
      }
    });
    const runs = (await instA.get(`/result-runs?batchId=${ids.batch}&status=published`)).body.data as { id: string }[];
    const r = await instA.post(`/result-runs/${runs[0].id}/revise`, { note: 'Electives registered for semester 1' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const run = (await instA.get(`/result-runs/${r.body.id}`)).body;
    const codes = (k: string) =>
      (run.results.find((x: { enrolmentId: string }) => x.enrolmentId === ids[k]).subjects as { code: string }[]).map((s) => s.code).sort();
    expect(codes('Asha')).toEqual(['COM101', 'ECO201', 'MKT201']);
    expect(codes('Bala')).toEqual(['COM101']);
    expect(codes('Chitra').filter((c) => c !== 'COM101')).toEqual(['ECO201', 'MKT201']);
  });
});
