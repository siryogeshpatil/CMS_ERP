import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gradeCardsPdf } from '../src/exm/grade-card';
import { Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';
import { seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let asha: Client;
let ids: Record<string, string>;
const PASSWORD = 'Student-passphrase-2026';
const pdf = (c: Client, path: string) =>
  c.agent
    .get(`/api/v1${path}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (x: Buffer) => chunks.push(x));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const pages = (b: Buffer) => (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  ids = await seedClass(t, w);
  ids.run = await owner(async (c) => (await c.query('select run_id from exm.results where enrolment_id = $1', [ids.Asha])).rows[0].run_id);
  await owner(async (c) => {
    await c.query('alter table exm.results disable trigger user');
    await c.query(
      `update exm.results set sgpa = 8.25, cgpa = 8.25, subjects = $2::jsonb where enrolment_id = $1`,
      [ids.Asha, JSON.stringify([
        { subjectId: ids.subject, code: 'COM101', name: 'Financial Accounting', credits: 4, taken: true, total: 72, max: 100, grace: 0, grade: 'A', points: 8, passed: true },
        { code: 'ECO201', name: 'Elective not taken', credits: 4, taken: false },
      ])],
    );
    await c.query('alter table exm.results enable trigger user');
  });
  const sid = await owner(async (c) => (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id);
  const email = `asha.card.${w.suffix}@example.test`.toLowerCase();
  await owner((c) => c.query('update stu.students set email = $2 where id = $1', [sid, email]));
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${sid}/portal-access`);
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token: t.mailer.outbox[sent].data.token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
});
afterAll(() => t.close());

describe('grade cards', () => {
  it('draws one page per student with the subjects taken, grades, SGPA and CGPA', () => {
    const b = gradeCardsPdf([
      {
        resultId: '0190-x', institution: 'College A', programme: 'BCOM BCom', versionLabel: '2026', batch: 'B1', periodSeq: 1, periodLabel: 'Semester 1',
        revision: 2, publishedAt: '2026-11-30T10:00:00Z', enrolmentNo: 'E1', name: 'Asha Patil', status: 'pass', sgpa: 8.25, cgpa: 8.1,
        creditsAttempted: 20, creditsEarned: 20, backlogs: 0,
        subjects: [{ code: 'COM101', name: 'Financial Accounting', credits: 4, total: 70, max: 100, grace: 2, grade: 'A', points: 8, passed: true }],
      },
      {
        resultId: '0190-y', institution: 'College A', programme: 'BCOM BCom', versionLabel: '2026', batch: 'B1', periodSeq: 1, periodLabel: 'Semester 1',
        revision: 1, publishedAt: '2026-11-30T10:00:00Z', enrolmentNo: 'E2', name: 'Chitra Rao', status: 'withheld', sgpa: null, cgpa: null,
        creditsAttempted: 20, creditsEarned: 0, backlogs: 0,
        subjects: [{ code: 'COM101', name: 'Financial Accounting', credits: 4, total: 30, max: 100, grade: 'F', points: 0, passed: false }],
      },
    ]);
    const s = b.toString('latin1');
    expect(pages(b)).toBe(2);
    expect(s).toContain('(Grade card \\(revised, revision 2\\)) Tj');
    expect(s).toContain('(70 \\(+2\\) / 100) Tj');
    expect(s).toContain('(8.25) Tj');
    expect(s).toContain('(30 Nov 2026) Tj');
    expect(s).not.toContain('(F) Tj'); // a withheld result shows no grades
    expect(s).toContain('(Withheld) Tj');
  });

  it('lets the office print a student or the whole batch from a published result, within its own college', async () => {
    const one = await pdf(instA, `/result-runs/${ids.run}/grade-cards?enrolmentId=${ids.Asha}`);
    expect(one.status).toBe(200);
    expect(one.headers['content-type']).toBe('application/pdf');
    expect(one.headers['content-disposition']).toMatch(/grade-card-.+-period-1\.pdf/);
    const s = Buffer.from(one.body).toString('latin1');
    expect(pages(one.body)).toBe(1);
    expect(s).toContain('(COM101) Tj');
    expect(s).not.toContain('(ECO201) Tj'); // an elective she did not take
    expect(s).toContain('(8.25) Tj');
    const all = await pdf(instA, `/result-runs/${ids.run}/grade-cards`);
    expect(pages(all.body)).toBe(2); // Asha and Chitra

    expect((await instB.get(`/result-runs/${ids.run}/grade-cards`)).status).toBe(404);
    expect((await instA.get(`/result-runs/${ids.run}/grade-cards?enrolmentId=${ids.Bala}`)).status).toBe(404); // no result
    const draft = await owner(async (c) =>
      (await c.query(`insert into exm.result_runs (group_id, institution_id, batch_id, period_seq, academic_year_id) select group_id, institution_id, batch_id, 2, academic_year_id from exm.result_runs where id = $1 returning id`, [ids.run])).rows[0].id,
    );
    expect((await instA.get(`/result-runs/${draft}/grade-cards`)).status).toBe(409);
    const audit = await owner(async (c) => (await c.query(`select count(*)::int as n from ops.audit_logs where action = 'exm.grade_cards_printed' and entity_id = $1`, [ids.run])).rows[0].n);
    expect(audit).toBe(2);
  });

  it('lets the student download only their own', async () => {
    const mine = await pdf(asha, `/me/enrolments/${ids.Asha}/grade-cards/1`);
    expect(mine.status).toBe(200);
    expect(Buffer.from(mine.body).toString('latin1')).toContain('(COM101) Tj');
    expect((await asha.get(`/me/enrolments/${ids.Asha}/grade-cards/2`)).status).toBe(404);
    expect((await asha.get(`/me/enrolments/${ids.Chitra}/grade-cards/1`)).status).toBe(404);
    expect((await asha.get(`/result-runs/${ids.run}/grade-cards`)).status).toBe(403);
  });

  it('prints a check code and QR code that anyone can check online', async () => {
    const r = (await owner((c) => c.query('select id, verify_code as code from exm.results where run_id = $1 and enrolment_id = $2', [ids.run, ids.Asha]))).rows[0];
    expect(r.code).toMatch(/^[0-9A-F]{12}$/);
    const text = Buffer.from((await pdf(asha, `/me/enrolments/${ids.Asha}/grade-cards/1`)).body).toString('latin1');
    expect(text).toContain(`check code ${r.code}`);
    expect(text).toContain(' re\n');
    const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });
    const ok = await check(r.id.toUpperCase(), r.code);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({
      kind: 'grade card', number: r.id, issuedTo: expect.stringContaining('Asha'), superseded: false, cancelled: false,
      details: { Result: expect.any(String), SGPA: expect.any(String), CGPA: expect.any(String) },
    });
    expect(ok.body.title).toMatch(/^Grade card, /);
    expect((await check(r.id, 'ABCDEF123456')).status).toBe(404);

    // A card from a revision since replaced says so.
    const later = await owner(async (c) => {
      await c.query('begin');
      await c.query('alter table exm.result_runs disable trigger check_run');
      await c.query('alter table exm.result_runs disable trigger notify');
      await c.query(`update exm.result_runs set status = 'superseded' where id = $1`, [ids.run]);
      await c.query('alter table exm.result_runs enable trigger check_run');
      await c.query('alter table exm.result_runs enable trigger notify');
      const v = (await c.query('select ops.verify_document($1, $2) as v', [r.id, r.code])).rows[0].v;
      await c.query('rollback');
      return v;
    });
    expect(later).toMatchObject({ kind: 'grade card', superseded: true });
  });
});
