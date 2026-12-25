import { Client, owner, type TestApp, type World } from './helpers';

export const day = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/**
 * BCom 2026 at college A (department a) with three active students. Over the last week Bala
 * attended 1 of 4 lectures and scored 5 of 20 in an approved unit test; Asha attended 4 of 4 and
 * scored 18. Chitra owes ₹5,000 due 30 days ago and has 2 backlogs in her latest published result.
 */
/** `extraSubjects` adds more semester 1 subjects (by code) to the curriculum before it is published. */
export async function seedClass(t: TestApp, w: World, opts: { extraSubjects?: string[]; electives?: { code: string; group: string; period?: number }[] } = {}) {
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  const instA = await Client.signIn(t, w.users.instAdminA);
  const ids: Record<string, string> = {};

  const authorityId = await owner(
    async (c) =>
      (
        await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University W') returning id`, [
          `UW${w.suffix}`,
        ])
      ).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', {
    groupId: w.groups.g1,
    authorityId,
    code: 'RW',
    name: 'Regulation W',
  });
  const rv = await groupAdmin.post('/regulation-versions', {
    regulationId: reg.body.id,
    effectiveFrom: '2025-01-01',
  });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', {
    groupId: w.groups.g1,
    code: 'UGW',
    name: 'Undergraduate',
  });
  ids.subject = (
    await instA.post('/subjects', {
      institutionId: w.institutions.a,
      departmentId: w.departments.a,
      code: 'COM101',
      name: 'Accounts',
      subjectType: 'theory',
      credits: 4,
    })
  ).body.id;
  const p = await instA.post('/programmes', {
    institutionId: w.institutions.a,
    departmentId: w.departments.a,
    categoryId: cat.body.id,
    code: 'BCW',
    name: 'BCom',
  });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id,
    versionLabel: '2026',
    regulationVersionId: rv.body.id,
    structureType: 'semester',
    periodCount: 6,
    durationValue: 3,
    durationUnit: 'years',
    appliesFromBatch: 2026,
    periodLabel: 'Semester',
  });
  ids.pv = pv.body.id;
  const st = (await instA.get(`/programme-versions/${ids.pv}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, {
    subjectId: ids.subject,
  });
  for (const code of opts.extraSubjects ?? []) {
    ids[code] = (
      await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code, name: `Subject ${code}`, subjectType: 'theory', credits: 4 })
    ).body.id;
    await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: ids[code] });
  }
  for (const e of opts.electives ?? []) {
    ids[e.code] = (
      await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: e.code, name: `Elective ${e.code}`, subjectType: 'theory', credits: 3 })
    ).body.id;
    await instA.post(`/programme-periods/${st.periods[(e.period ?? 1) - 1].id}/subjects`, { subjectId: ids[e.code], isElective: true, electiveGroup: e.group });
  }
  const cur = await instA.get(`/programme-versions/${ids.pv}`);
  await instA.postIf(`/programme-versions/${ids.pv}/publish`, cur.body.version);
  ids.batch = (
    await instA.post('/batches', {
      programmeVersionId: ids.pv,
      code: 'BCW-26',
      name: 'BCom 2026',
      admissionYear: 2026,
    })
  ).body.id;
  ids.year = (
    await instA.post('/academic-years', {
      institutionId: w.institutions.a,
      label: 'AY-W',
      startDate: day(-200),
      endDate: day(150),
    })
  ).body.id;
  ids.term = (
    await instA.post('/academic-terms', {
      academicYearId: ids.year,
      programmeVersionId: ids.pv,
      periodSeq: 1,
      label: 'Semester 1',
      startDate: day(-100),
      endDate: day(100),
    })
  ).body.id;
  for (const name of ['Asha', 'Bala', 'Chitra']) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a,
      firstName: name,
      lastName: 'Rao',
      gender: 'female',
      dateOfBirth: '2006-01-10',
      consent: { noticeVersion: 'N1', givenBy: 'self' },
    });
    ids[name] = (
      await instA.post('/enrolments', {
        studentId: s.body.id,
        programmeVersionId: ids.pv,
        batchId: ids.batch,
        admittedOn: '2026-07-01',
      })
    ).body.id;
  }

  await owner(async (c) => {
    const g = w.groups.g1;
    const i = w.institutions.a;
    await c.query(`update stu.enrolments set status = 'active' where id = any ($1::uuid[])`, [[ids.Asha, ids.Bala, ids.Chitra]]);
    // Attendance: four lectures in the last week.
    const code = async (k: string, kind: string) =>
      (
        await c.query(`insert into att.status_codes (group_id, code, label, kind) values ($1, $2, $3, $4) returning id`, [
          g,
          `${k}${w.suffix}`.slice(0, 8),
          `Status ${k}`,
          kind,
        ])
      ).rows[0].id;
    const present = await code('P', 'present');
    const absent = await code('A', 'absent');
    const ta = (
      await c.query(
        `insert into tt.teaching_assignments (group_id, institution_id, term_id, batch_id, subject_id, faculty_user_id) values ($1, $2, $3, $4, $5, $6) returning id`,
        [g, i, ids.term, ids.batch, ids.subject, w.users.facultyA.id],
      )
    ).rows[0].id;
    await c.query(`insert into att.settings (group_id, institution_id, marking_window_hours, warning_margin_percent) values ($1, $2, 720, 5)`, [g, i]);
    for (const n of [1, 2, 3, 4]) {
      const l = (
        await c.query(
          `insert into tt.lectures (group_id, institution_id, lecture_no, assignment_id, term_id, batch_id, subject_id, kind, faculty_user_id,
                                    scheduled_faculty_user_id, lecture_date, start_time, end_time, status, topic_covered)
           values ($1, $2, $3, $4, $5, $6, $7, 'lecture', $8, $8, $9, '09:00', '10:00', 'completed', 'Journal entries') returning id`,
          [g, i, `EW${w.suffix}-${n}`, ta, ids.term, ids.batch, ids.subject, w.users.facultyA.id, day(-n)],
        )
      ).rows[0].id;
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [
        g,
        i,
        l,
        ids.Asha,
        present,
      ]);
      await c.query(`insert into att.marks (group_id, institution_id, lecture_id, enrolment_id, status_code_id) values ($1, $2, $3, $4, $5)`, [
        g,
        i,
        l,
        ids.Bala,
        n === 1 ? present : absent,
      ]);
    }
    // Marks: an approved unit test.
    const type = (
      await c.query(`insert into exm.exam_types (group_id, code, name, head) values ($1, $2, 'Internal', 'internal') returning id`, [g, `IW${w.suffix}`])
    ).rows[0].id;
    const scheme = (
      await c.query(
        `insert into exm.schemes (group_id, institution_id, programme_version_id, subject_id, academic_year_id, heads)
         values ($1, $2, $3, $4, $5, '{"internal": {"formula": "sum", "outOf": 20}}') returning id`,
        [g, i, ids.pv, ids.subject, ids.year],
      )
    ).rows[0].id;
    const comp = (
      await c.query(
        `insert into exm.scheme_components (group_id, institution_id, scheme_id, exam_type_id, seq, name, max_marks) values ($1, $2, $3, $4, 1, 'UT1', 20) returning id`,
        [g, i, scheme, type],
      )
    ).rows[0].id;
    await c.query(`update exm.schemes set status = 'approved' where id = $1`, [scheme]);
    const sheet = (
      await c.query(`insert into exm.mark_sheets (group_id, institution_id, component_id, batch_id) values ($1, $2, $3, $4) returning id`, [
        g,
        i,
        comp,
        ids.batch,
      ])
    ).rows[0].id;
    for (const [e, m] of [
      [ids.Asha, 18],
      [ids.Bala, 5],
      [ids.Chitra, null],
    ] as const) {
      await c.query(`insert into exm.marks (group_id, institution_id, sheet_id, enrolment_id, attendance, marks) values ($1, $2, $3, $4, $5, $6)`, [
        g,
        i,
        sheet,
        e,
        m === null ? 'exempt' : 'present',
        m,
      ]);
    }
    for (const s of ['submitted', 'reviewed', 'approved']) await c.query(`update exm.mark_sheets set status = $2 where id = $1`, [sheet, s]);
    // Fees: ₹5,000 due 30 days ago.
    const fs = (
      await c.query(
        `insert into fin.fee_structures (group_id, institution_id, code, name, batch_id, academic_year_id, due_date) values ($1, $2, 'EW', 'Tuition', $3, $4, $5) returning id`,
        [g, i, ids.batch, ids.year, day(-30)],
      )
    ).rows[0].id;
    const inv = (
      await c.query(
        `insert into fin.invoices (group_id, institution_id, number, enrolment_id, structure_id, due_date, total) values ($1, $2, $3, $4, $5, $6, 5000) returning id`,
        [g, i, `INV-EW-${w.suffix}`, ids.Chitra, fs, day(-30)],
      )
    ).rows[0].id;
    const head = (
      await c.query(`insert into fin.fee_heads (group_id, institution_id, code, name) values ($1, $2, 'TUI-EW', 'Tuition fee') returning id`, [g, i])
    ).rows[0].id;
    await c.query(`insert into fin.invoice_lines (invoice_id, head_id, head_name, refundable, amount) values ($1, $2, 'Tuition fee', true, 5000)`, [inv, head]);
    // Results: Chitra has 2 backlogs.
    const run = (
      await c.query(`insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id) values ($1, $2, $3, 1, $4) returning id`, [
        g,
        i,
        ids.batch,
        ids.year,
      ])
    ).rows[0].id;
    for (const [e, backlogs] of [
      [ids.Asha, 0],
      [ids.Chitra, 2],
    ] as const) {
      await c.query(
        `insert into exm.results (group_id, institution_id, run_id, enrolment_id, status, credits_attempted, credits_earned, backlogs, subjects)
         values ($1, $2, $3, $4, $5, 20, $6, $7, '[]')`,
        [g, i, run, e, backlogs ? 'atkt' : 'pass', 20 - backlogs * 4, backlogs],
      );
    }
    await c.query(`update exm.result_runs set status = 'published' where id = $1`, [run]);
  });
  return ids;
}
