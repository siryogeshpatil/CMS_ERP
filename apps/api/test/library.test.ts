import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isbnOk } from '../src/library/library.service';
import { appUrl, Client, owner, seedWorld, startApp, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let instA: Client;
let instC: Client;
let faculty: Client;
let librarian: Client;
const students: Record<string, Client> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Student-passphrase-2026';
let today = '';

const consent = { noticeVersion: 'N-2026-1', givenBy: 'self' as const };
const emailOf = (k: string) => `${k}.lib.${w.suffix}@example.test`.toLowerCase();
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const sweep = () => owner(async (c) => (await c.query('select lib.sweep() as n')).rows[0].n as number);
const student = (k: string) => ({ kind: 'student', enrolmentId: ids[k] });
const staff = () => ({ kind: 'staff', userId: w.users.facultyA.id });
const backdate = (loanId: string, days: number) => owner((c) => c.query('update lib.loans set due_on = $2 where id = $1', [loanId, addDays(today, -days)]));
const inbox = async (c: Client, kind: string) => (await c.get('/me/notifications')).body.data.filter((n: { kind: string }) => n.kind === kind);

/** College A: two students on the portal, a faculty member (a staff borrower) and a librarian without two-step verification. */
beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  const groupAdmin = await Client.signIn(t, w.users.groupAdmin);
  instA = await Client.signIn(t, w.users.instAdminA);
  instC = await Client.signIn(t, w.users.instAdminC);
  faculty = await Client.signIn(t, w.users.facultyA);
  const lib = await owner(async (c) => {
    const email = `librarian-a.${w.suffix.toLowerCase()}@example.test`;
    const id = (
      await c.query(`insert into iam.users (email, display_name, password_hash) select $1, 'Lata Librarian', password_hash from iam.users where id = $2 returning id`, [
        email, w.users.facultyA.id,
      ])
    ).rows[0].id;
    await c.query(`insert into iam.user_role_assignments (user_id, role_id, scope_type, group_id, institution_id) values ($1, $2, 'institution', $3, $4)`, [
      id, await w.roleId('librarian'), w.groups.g1, w.institutions.a,
    ]);
    return { id, email };
  });
  librarian = await Client.signIn(t, lib);
  today = await owner(async (c) => (await c.query(`select to_char(lib.today($1), 'YYYY-MM-DD') as d`, [w.institutions.a])).rows[0].d);

  const authorityId = await owner(async (c) =>
    (await c.query(`insert into org.awarding_authorities (authority_type, code, name) values ('university', $1, 'University L') returning id`, [`UL${w.suffix}`])).rows[0].id,
  );
  const reg = await groupAdmin.post('/regulations', { groupId: w.groups.g1, authorityId, code: 'RL', name: 'Regulation L' });
  const rv = await groupAdmin.post('/regulation-versions', { regulationId: reg.body.id, effectiveFrom: '2026-01-01' });
  await groupAdmin.postIf(`/regulation-versions/${rv.body.id}/publish`, rv.body.version);
  const cat = await groupAdmin.post('/programme-categories', { groupId: w.groups.g1, code: 'UG', name: 'Undergraduate' });
  const sub = await instA.post('/subjects', { institutionId: w.institutions.a, departmentId: w.departments.a, code: 'LIB101', name: 'Reading', subjectType: 'theory', credits: 2 });
  const p = await instA.post('/programmes', { institutionId: w.institutions.a, departmentId: w.departments.a, categoryId: cat.body.id, code: 'BA', name: 'BA' });
  const pv = await instA.post('/programme-versions', {
    programmeId: p.body.id, versionLabel: '2026', regulationVersionId: rv.body.id, structureType: 'semester',
    periodCount: 2, durationValue: 1, durationUnit: 'years', appliesFromBatch: 2026, periodLabel: 'Semester',
  });
  const st = (await instA.get(`/programme-versions/${pv.body.id}/structure`)).body;
  await instA.post(`/programme-periods/${st.periods[0].id}/subjects`, { subjectId: sub.body.id });
  const cur = await instA.get(`/programme-versions/${pv.body.id}`);
  await instA.postIf(`/programme-versions/${pv.body.id}/publish`, cur.body.version);
  ids.batch = (await instA.post('/batches', { programmeVersionId: pv.body.id, code: 'BA-26', name: 'BA 2026', admissionYear: 2026 })).body.id;

  for (const [k, name] of [['s1', 'Asha'], ['s2', 'Bala']] as const) {
    const s = await instA.post('/students', {
      institutionId: w.institutions.a, firstName: name, lastName: 'Iyer', gender: 'female', dateOfBirth: '2005-03-14', email: emailOf(k), consent,
    });
    const e = await instA.post('/enrolments', { studentId: s.body.id, programmeVersionId: pv.body.id, batchId: ids.batch, admittedOn: addDays(today, -30) });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    ids[k] = e.body.id;
    const sent = t.mailer.outbox.length;
    const g = await instA.post(`/students/${s.body.id}/portal-access`);
    const token = t.mailer.outbox[sent].data.token;
    expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
    students[k] = await Client.signIn(t, { id: g.body.userId, email: emailOf(k) }, PASSWORD);
    ids[`user_${k}`] = g.body.userId;
  }
});
afterAll(() => t.close());

describe('catalogue', () => {
  it('validates ISBNs by their check digit', () => {
    expect(isbnOk('9780306406157')).toBe(true);
    expect(isbnOk('9780306406158')).toBe(false);
    expect(isbnOk('080442957X')).toBe(true);
    expect(isbnOk('0804429571')).toBe(false);
  });

  it('keeps titles, digital resources and copies per institution, behind the library permissions', async () => {
    const title = (c: Client, b: Record<string, unknown>) => c.post('/library-titles', { institutionId: w.institutions.a, ...b });
    expect((await title(faculty, { material: 'book', title: 'Not mine to add' })).status).toBe(403);
    expect((await title(librarian, { material: 'book', title: 'Bad ISBN', isbn: '978-0-306-40615-8' })).status).toBe(422);
    expect((await title(librarian, { material: 'ebook', title: 'No link' })).status).toBe(422);
    expect((await title(librarian, { material: 'ebook', title: 'Plain link', url: 'http://example.test/book' })).status).toBe(422);

    const t1 = await title(librarian, {
      material: 'book', title: 'Indian Polity', authors: ['M. Laxmikanth'], publisher: 'McGraw Hill', edition: '7th', year: 2023,
      isbn: '978-0-306-40615-7', callNumber: '320.954 LAX', subjects: ['Political science'],
    });
    expect(t1.status, JSON.stringify(t1.body)).toBe(201);
    expect(t1.body).toMatchObject({ isbn: '9780306406157', digital: false, inCirculation: 0, copies: [] });
    ids.t1 = t1.body.id;
    expect((await title(librarian, { material: 'book', title: 'Same ISBN', isbn: '9780306406157' })).status).toBe(409);
    ids.t2 = (await title(librarian, { material: 'book', title: 'Discovery of India', authors: ['Jawaharlal Nehru'] })).body.id;
    ids.t3 = (await title(librarian, { material: 'book', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] })).body.id;
    const eb = await title(librarian, { material: 'database', title: 'National Digital Library', url: 'https://ndl.example.test/', accessNote: 'On the campus network' });
    expect(eb.body).toMatchObject({ digital: true, url: 'https://ndl.example.test/' });
    ids.digital = eb.body.id;
    expect((await librarian.post(`/library-titles/${ids.digital}/copies`, {})).status).toBe(409);

    // One copy with its own accession number, then several numbered automatically.
    const one = await librarian.post(`/library-titles/${ids.t1}/copies`, { accessionNo: 'POL-0001', shelf: 'R3-S2', price: 450 });
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    expect(one.body.copies).toEqual([expect.objectContaining({ accessionNo: 'POL-0001', status: 'available', price: 450 })]);
    expect((await librarian.post(`/library-titles/${ids.t1}/copies`, { accessionNo: 'POL-0001' })).status).toBe(409);
    const two = await librarian.post(`/library-titles/${ids.t2}/copies`, { count: 2, price: 300 });
    expect(two.status, JSON.stringify(two.body)).toBe(201);
    expect(two.body.copies.map((c: { accessionNo: string }) => c.accessionNo)).toEqual(['ACC-000001', 'ACC-000002']);
    expect((await librarian.post(`/library-titles/${ids.t3}/copies`, {})).body.copies[0].accessionNo).toBe('ACC-000003');
    ids.c1 = one.body.copies[0].id;
    [ids.c2a, ids.c2b] = two.body.copies.map((c: { id: string }) => c.id);

    // Faculty can search the catalogue but not change it; another college sees nothing.
    const found = await faculty.get(`/library-titles?institutionId=${w.institutions.a}&q=laxmikanth`);
    expect(found.body.data).toEqual([expect.objectContaining({ title: 'Indian Polity', available: 1 })]);
    expect((await faculty.get(`/library-titles?q=ACC-000002`)).body.data.map((x: { title: string }) => x.title)).toEqual(['Discovery of India']);
    expect((await instC.get('/library-titles')).body.data).toEqual([]);
    expect((await instC.get(`/library-titles/${ids.t1}`)).status).toBe(404);

    // A partial update changes only what it sends.
    const fresh = (await librarian.get(`/library-titles/${ids.t1}`)).body;
    const upd = await librarian.patch(`/library-titles/${ids.t1}`, { edition: '8th' }, fresh.version);
    expect(upd.body).toMatchObject({ edition: '8th', isbn: '9780306406157', authors: ['M. Laxmikanth'], callNumber: '320.954 LAX' });
    expect((await librarian.patch(`/library-titles/${ids.t1}`, { material: 'ebook', url: 'https://x.example.test/' }, upd.body.version)).status).toBe(409);
  });
});

describe('lending rules', () => {
  it('lends nothing until the institution sets its rules, which need two-step verification', async () => {
    expect((await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s1') })).status).toBe(409);
    const rules = {
      institutionId: w.institutions.a, borrowerKind: 'student', maxLoans: 2, loanDays: 14, maxRenewals: 1, maxReservations: 2, holdDays: 3,
      finePerDay: 2, fineGraceDays: 1, fineCap: 100, blockFinesAbove: 50, blockWhenOverdue: true,
    };
    expect((await librarian.post('/library-policies', rules)).status).toBe(403);
    const sp = await instA.post('/library-policies', rules);
    expect(sp.status, JSON.stringify(sp.body)).toBe(201);
    expect((await instA.post('/library-policies', rules)).status).toBe(409);
    const staffRules = await instA.post('/library-policies', {
      ...rules, borrowerKind: 'staff', maxLoans: 5, loanDays: 30, maxRenewals: 2, maxReservations: 3, finePerDay: 0, fineGraceDays: 0, fineCap: null,
      blockFinesAbove: null, blockWhenOverdue: false,
    });
    expect(staffRules.status).toBe(201);
    const tweak = await instA.patch(`/library-policies/${sp.body.id}`, { holdDays: 2 }, sp.body.version);
    expect(tweak.body).toMatchObject({ holdDays: 2, loanDays: 14, fineCap: 100, blockWhenOverdue: true });

    // The library is closed on the weekday the first due date would fall on, so loans are due the day after.
    const closed = dow(addDays(today, 14));
    expect((await instA.put('/library/settings', { institutionId: w.institutions.a, closedWeekdays: [0, 1, 2, 3, 4, 5, 6], remindDaysBefore: 2, lostDefaultCharge: 500, lostProcessingFee: 50 })).status).toBe(422);
    const s = await instA.put('/library/settings', { institutionId: w.institutions.a, closedWeekdays: [closed], remindDaysBefore: 2, lostDefaultCharge: 500, lostProcessingFee: 50 });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.settings).toMatchObject({ closedWeekdays: [closed], remindDaysBefore: 2, lostProcessingFee: 50 });
    expect(s.body.policies).toHaveLength(2);
    expect((await instA.put('/library/settings', { institutionId: w.institutions.a, closedWeekdays: [closed], remindDaysBefore: 2, lostDefaultCharge: 500, lostProcessingFee: 50 })).status).toBe(428);
    expect((await instC.get(`/library/settings?institutionId=${w.institutions.a}`)).status).toBe(404);
  });
});

describe('circulation', () => {
  it('issues to students and staff within the rules and moves due dates off closed days', async () => {
    const found = (await librarian.get(`/library/borrowers?institutionId=${w.institutions.a}&q=asha`)).body.data;
    expect(found).toEqual([expect.objectContaining({ kind: 'student', enrolmentId: ids.s1, name: 'Asha Iyer', openLoans: 0, unpaid: 0 })]);
    const fac = (await librarian.get(`/library/borrowers?institutionId=${w.institutions.a}&q=${encodeURIComponent(w.users.facultyA.email)}`)).body.data;
    expect(fac).toEqual([expect.objectContaining({ kind: 'staff', userId: w.users.facultyA.id })]);

    const l1 = await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s1') });
    expect(l1.status, JSON.stringify(l1.body)).toBe(201);
    expect(l1.body).toMatchObject({ status: 'on_loan', accessionNo: 'POL-0001', borrowerName: 'Asha Iyer', dueOn: addDays(today, 15), renewals: 0 });
    ids.loan1 = l1.body.id;
    expect((await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') })).status).toBe(409);
    // By accession number, as a barcode scanner would send it.
    const l2 = await librarian.post('/library/issue', { institutionId: w.institutions.a, accessionNo: 'acc-000001', borrower: student('s1') });
    expect(l2.status).toBe(201);
    ids.loan2 = l2.body.id;
    const third = await librarian.post('/library/issue', { institutionId: w.institutions.a, accessionNo: 'ACC-000003', borrower: student('s1') });
    expect(third.status).toBe(409);
    expect(third.body.detail).toMatch(/already has 2 items/);

    // Staff borrow on staff rules; a student account is not staff.
    const ls = await librarian.post('/library/issue', { institutionId: w.institutions.a, accessionNo: 'ACC-000003', borrower: staff() });
    expect(ls.body).toMatchObject({ borrowerKind: 'staff', dueOn: expect.any(String) });
    ids.loanStaff = ls.body.id;
    expect((await librarian.post('/library/issue', { copyId: ids.c2b, borrower: { kind: 'staff', userId: ids.user_s2 } })).status).toBe(409);
    expect((await librarian.post('/library/issue', { copyId: ids.c2b, borrower: { kind: 'student', userId: ids.user_s2 } })).status).toBe(422);
    expect((await instC.post('/library/issue', { copyId: ids.c2b, borrower: student('s2') })).status).toBe(404);
    expect((await faculty.post('/library/issue', { copyId: ids.c2b, borrower: student('s2') })).status).toBe(403);

    // Return on time: no fine, and the copy is back on the shelf.
    expect((await librarian.post('/library/issue', { copyId: ids.c2b, borrower: student('s2') })).status).toBe(201);
    const back = await librarian.post('/library/return', { copyId: ids.c2b });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({ fine: 0, daysLate: 0, heldForReservation: null, copy: { status: 'available' }, loan: { status: 'returned' } });
    expect((await librarian.post('/library/return', { copyId: ids.c2b })).status).toBe(409);
  });

  it('queues reservations, holds the returned copy for the next reader and lets only them borrow it', async () => {
    expect((await students.s2.post(`/me/enrolments/${ids.s2}/library/reservations`, { titleId: ids.t2 })).status).toBe(409); // a copy is on the shelf
    const r = await students.s2.post(`/me/enrolments/${ids.s2}/library/reservations`, { titleId: ids.t1 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.reservations).toEqual([expect.objectContaining({ title: 'Indian Polity', status: 'waiting', position: 1 })]);
    expect((await students.s2.post(`/me/enrolments/${ids.s2}/library/reservations`, { titleId: ids.t1 })).status).toBe(409);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/library/reservations`, { titleId: ids.t1 })).status).toBe(409); // has it already
    expect((await students.s1.post(`/me/enrolments/${ids.s2}/library/reservations`, { titleId: ids.t1 })).status).toBe(404);
    const staffRes = await librarian.post('/library-reservations', { titleId: ids.t1, borrower: staff() });
    expect(staffRes.body).toMatchObject({ status: 'waiting', position: 2 });
    ids.resStaff = staffRes.body.id;

    // Someone is waiting, so Asha cannot renew.
    const renew = await students.s1.post(`/me/enrolments/${ids.s1}/library/loans/${ids.loan1}/renew`);
    expect(renew.status).toBe(409);
    expect(renew.body.detail).toMatch(/reserved/);

    const back = await librarian.post('/library/return', { institutionId: w.institutions.a, accessionNo: 'POL-0001' });
    expect(back.body.copy).toMatchObject({ status: 'on_hold', heldFor: 'Bala Iyer' });
    expect(back.body.heldForReservation).toBeTruthy();
    const ready = await inbox(students.s2, 'library.ready');
    expect(ready).toEqual([expect.objectContaining({ title: 'Ready to collect: Indian Polity', link: '/portal/library' })]);
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/library`)).body.reservations[0]).toMatchObject({ status: 'ready', holdUntil: expect.any(String) });

    expect((await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s1') })).status).toBe(409);
    const l = await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') });
    expect(l.status).toBe(201);
    ids.loanBala = l.body.id;
    expect((await students.s2.get(`/me/enrolments/${ids.s2}/library`)).body.reservations).toEqual([]);
    const queue = (await librarian.get(`/library-titles/${ids.t1}`)).body.queue;
    expect(queue).toEqual([expect.objectContaining({ id: ids.resStaff, position: 1 })]);
    const cancelled = await librarian.post(`/library-reservations/${ids.resStaff}/cancel`, { reason: 'No longer needed' });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', closeReason: 'No longer needed' });
  });

  it('renews within the limit for students and staff', async () => {
    const mine = await students.s1.post(`/me/enrolments/${ids.s1}/library/loans/${ids.loan2}/renew`);
    expect(mine.status, JSON.stringify(mine.body)).toBe(409); // not yet: the new due date would not be later
    await backdate(ids.loan2, -3);
    const ok = await students.s1.post(`/me/enrolments/${ids.s1}/library/loans/${ids.loan2}/renew`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.loans.find((x: { id: string }) => x.id === ids.loan2)).toMatchObject({ renewals: 1, maxRenewals: 1 });
    await backdate(ids.loan2, -3);
    const again = await librarian.post(`/library-loans/${ids.loan2}/renew`);
    expect(again.status).toBe(409);
    expect(again.body.detail).toMatch(/most times allowed/);

    await owner((c) => c.query('update lib.loans set due_on = due_on - 20 where id = $1', [ids.loanStaff]));
    const mineStaff = await faculty.get('/me/library');
    expect(mineStaff.body.data).toEqual([expect.objectContaining({ institutionId: w.institutions.a, loans: [expect.objectContaining({ id: ids.loanStaff, title: 'Wings of Fire' })] })]);
    const sr = await faculty.post(`/me/library/loans/${ids.loanStaff}/renew`);
    expect(sr.status, JSON.stringify(sr.body)).toBe(200);
    expect((await students.s1.post(`/me/library/loans/${ids.loanStaff}/renew`)).status).toBe(404);
  });
});

describe('fines', () => {
  it('charges overdue days beyond the grace period, up to the cap, and blocks issues while owed', async () => {
    await backdate(ids.loanBala, 10);
    const blocked = await librarian.post('/library/issue', { copyId: ids.c2b, borrower: student('s2') });
    expect(blocked.status).toBe(409);
    expect(blocked.body.detail).toMatch(/overdue/);
    expect((await students.s2.post(`/me/enrolments/${ids.s2}/library/loans/${ids.loanBala}/renew`)).status).toBe(409);

    const back = await librarian.post('/library/return', { copyId: ids.c1 });
    expect(back.body).toMatchObject({ daysLate: 10, fine: 20 });
    ids.fine1 = back.body.fineId;

    // Back to the shelf: one day late is within grace.
    const l = await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') });
    await backdate(l.body.id, 1);
    expect((await librarian.post('/library/return', { copyId: ids.c1 })).body).toMatchObject({ daysLate: 1, fine: 0, fineId: null });
    // Eighty days late is capped at 100.
    const l2 = await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') });
    await backdate(l2.body.id, 80);
    const capped = await librarian.post('/library/return', { copyId: ids.c1 });
    expect(capped.body).toMatchObject({ daysLate: 80, fine: 100 });
    ids.fine2 = capped.body.fineId;

    const unpaid = await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.detail).toMatch(/unpaid library fines of 120/);
    const view = (await students.s2.get(`/me/enrolments/${ids.s2}/library`)).body;
    expect(view.fines.map((f: { amount: number; status: string }) => [f.amount, f.status])).toEqual([[100, 'due'], [20, 'due']]);
    expect(view.rules).toMatchObject({ maxLoans: 2, finePerDay: 2 });
  });

  it('collects fines with a numbered receipt and waives them with a reason, both with two-step verification', async () => {
    const f1 = (await instA.get(`/library-fines?institutionId=${w.institutions.a}&status=due`)).body.data.find((f: { id: string }) => f.id === ids.fine1);
    expect(f1).toMatchObject({ kind: 'overdue', amount: 20, daysLate: 10, borrowerName: 'Bala Iyer', title: 'Indian Polity' });
    expect((await librarian.postIf(`/library-fines/${ids.fine1}/pay`, f1.version, { mode: 'cash' })).status).toBe(403);
    expect((await instA.postIf(`/library-fines/${ids.fine1}/pay`, f1.version, { mode: 'upi' })).status).toBe(422);
    expect((await instA.postIf(`/library-fines/${ids.fine1}/pay`, f1.version + 1, { mode: 'cash' })).status).toBe(412);
    const paid = await instA.postIf(`/library-fines/${ids.fine1}/pay`, f1.version, { mode: 'upi', reference: 'UPI-778899' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body).toMatchObject({ amount: 20, mode: 'upi', borrowerName: 'Bala Iyer', title: 'Indian Polity', accessionNo: 'POL-0001' });
    expect(paid.body.receiptNo).toMatch(new RegExp(`^A${w.suffix}/LIB/\\d{4}/00001$`));
    expect((await instA.postIf(`/library-fines/${ids.fine1}/pay`, f1.version + 1, { mode: 'cash' })).status).toBe(409);

    const f2 = (await instA.get(`/library-fines?status=due`)).body.data.find((f: { id: string }) => f.id === ids.fine2);
    expect((await instA.postIf(`/library-fines/${ids.fine2}/waive`, f2.version, { reason: 'no' })).status).toBe(422);
    const waived = await instA.postIf(`/library-fines/${ids.fine2}/waive`, f2.version, { reason: 'Student was in hospital' });
    expect(waived.body).toMatchObject({ status: 'waived', waiveReason: 'Student was in hospital' });

    expect((await students.s2.get(`/me/enrolments/${ids.s2}/library/receipts/${ids.fine1}`)).body.receiptNo).toBe(paid.body.receiptNo);
    expect((await students.s1.get(`/me/enrolments/${ids.s1}/library/receipts/${ids.fine1}`)).status).toBe(404);
    expect((await instC.get(`/library-fines/${ids.fine1}/receipt`)).status).toBe(404);
    expect((await librarian.post('/library/issue', { copyId: ids.c1, borrower: student('s2') })).status).toBe(201);
  });

  it('charges lost items at their price plus the processing fee, and damage on return', async () => {
    const lost = await librarian.post(`/library-loans/${ids.loan2}/lost`, { note: 'Lost on a bus' });
    expect(lost.status, JSON.stringify(lost.body)).toBe(200);
    expect(lost.body).toMatchObject({ lostCharge: 350, overdueFine: 0, loan: { status: 'lost' } }); // 300 + 50
    expect((await librarian.get(`/library-copies/lookup?institutionId=${w.institutions.a}&accessionNo=ACC-000001`)).body.status).toBe('lost');

    const dmg = await librarian.post('/library/return', { copyId: ids.c1, damageCharge: 120, note: 'Water damage' });
    expect(dmg.body).toMatchObject({ fine: 0, damageFineId: expect.any(String), copy: { status: 'damaged', note: 'Water damage' } });
    const c = (await librarian.get(`/library-copies/lookup?institutionId=${w.institutions.a}&accessionNo=POL-0001`)).body;
    const fixed = await librarian.postIf(`/library-copies/${ids.c1}/status`, c.version, { status: 'available', note: 'Rebound' });
    expect(fixed.body).toMatchObject({ status: 'available', note: 'Rebound' });
    expect((await librarian.postIf(`/library-copies/${ids.c1}/status`, fixed.body.version, { status: 'on_loan' })).status).toBe(422);
  });
});

describe('the daily sweep', () => {
  it('expires uncollected holds, passing the copy on, and reminds borrowers once per due date', async () => {
    // The faculty member has the only shelf copy of Discovery of India out; Bala, then Asha, queue for it.
    const copy = (await librarian.get(`/library-titles/${ids.t2}`)).body.copies.find((c: { status: string }) => c.status === 'available');
    const loan = await librarian.post('/library/issue', { copyId: copy.id, borrower: staff() });
    expect(loan.status, JSON.stringify(loan.body)).toBe(201);
    expect((await students.s2.post(`/me/enrolments/${ids.s2}/library/reservations`, { titleId: ids.t2 })).status).toBe(201);
    expect((await students.s1.post(`/me/enrolments/${ids.s1}/library/reservations`, { titleId: ids.t2 })).status).toBe(201);
    expect((await librarian.post('/library/return', { copyId: copy.id })).body.copy.heldFor).toBe('Bala Iyer');
    await owner((c) => c.query(`update lib.reservations set hold_until = $2 where title_id = $1 and status = 'ready'`, [ids.t2, addDays(today, -1)]));
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    const queue = (await librarian.get(`/library-titles/${ids.t2}`)).body.queue;
    expect(queue).toEqual([expect.objectContaining({ borrowerName: 'Asha Iyer', status: 'ready' })]);
    expect((await inbox(students.s1, 'library.ready'))[0]).toMatchObject({ title: 'Ready to collect: Discovery of India' });
    const bala = (await librarian.get(`/library-reservations?institutionId=${w.institutions.a}&status=expired`)).body.data;
    expect(bala).toEqual([expect.objectContaining({ borrowerName: 'Bala Iyer', closeReason: expect.stringMatching(/^Not collected by /) })]);

    const extra = await librarian.post(`/library-titles/${ids.t3}/copies`, {});
    const newCopy = extra.body.copies.find((c: { accessionNo: string }) => c.accessionNo === 'ACC-000004');
    const due = await librarian.post('/library/issue', { copyId: newCopy.id, borrower: staff() });
    expect(due.status, JSON.stringify(due.body)).toBe(201);
    await owner((c) => c.query('update lib.loans set due_on = $2 where id = $1', [due.body.id, addDays(today, 1)]));
    await sweep();
    await sweep();
    expect(await inbox(faculty, 'library.due')).toEqual([expect.objectContaining({ link: '/my-library' })]);
    await backdate(due.body.id, 2);
    await sweep();
    await sweep();
    expect(await inbox(faculty, 'library.overdue')).toEqual([expect.objectContaining({ title: 'Overdue: Wings of Fire' })]);
  });
});

describe('portal and reports', () => {
  it('lets students search the catalogue, including digital resources, from their own institution only', async () => {
    const all = (await students.s1.get(`/me/enrolments/${ids.s1}/library/search?q=india`)).body.data;
    expect(all.map((x: { title: string }) => x.title)).toEqual(['Discovery of India', 'Indian Polity']);
    const db = (await students.s1.get(`/me/enrolments/${ids.s1}/library/search?material=database`)).body.data;
    expect(db).toEqual([expect.objectContaining({ title: 'National Digital Library', url: 'https://ndl.example.test/', accessNote: 'On the campus network' })]);
    expect((await students.s1.get(`/me/enrolments/${ids.s2}/library/search?q=india`)).status).toBe(404);
    expect((await faculty.get(`/me/enrolments/${ids.s1}/library`)).status).toBe(403);
  });

  it('reports circulation, overdue items and fines by kind', async () => {
    expect((await librarian.get(`/library/report?institutionId=${w.institutions.a}&from=${addDays(today, -1)}&to=${today}`)).status).toBe(200);
    expect((await faculty.get(`/library/report?institutionId=${w.institutions.a}&from=${today}&to=${today}`)).status).toBe(403);
    expect((await instC.get(`/library/report?institutionId=${w.institutions.a}&from=${today}&to=${today}`)).status).toBe(404);
    const r = (await instA.get(`/library/report?institutionId=${w.institutions.a}&from=${addDays(today, -1)}&to=${today}`)).body;
    expect(r.catalogue).toMatchObject({ printTitles: 3, digitalResources: 1 });
    expect(r.catalogue.copies.lost).toBe(1);
    expect(r.circulation.overdueNow).toBeGreaterThanOrEqual(1);
    const byKind = Object.fromEntries(r.fines.map((f: { kind: string }) => [f.kind, f]));
    expect(byKind.overdue).toMatchObject({ raised: 120, collected: 20, waived: 100 });
    expect(byKind.lost).toMatchObject({ raised: 350, outstanding: 350 });
    expect(byKind.damaged).toMatchObject({ raised: 120, outstanding: 120 });
    expect(r.overdue.length).toBeGreaterThanOrEqual(1);
  });

  it('lets no one change loans, fines or a copy status by going around the API', async () => {
    const c = new pg.Client({ connectionString: appUrl() });
    await c.connect();
    try {
      await expect(c.query('update lib.loans set due_on = current_date + 100')).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update lib.fines set status = 'waived'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query(`update lib.copies set status = 'available'`)).rejects.toMatchObject({ code: '42501' });
      await expect(c.query('delete from lib.fines')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
    const audited = await owner(async (o) =>
      (await o.query(`select distinct entity_type from ops.audit_logs where entity_type like 'lib.%' and group_id = $1 order by 1`, [w.groups.g1])).rows.map((r) => r.entity_type),
    );
    expect(audited).toEqual(expect.arrayContaining(['lib.copies', 'lib.fines', 'lib.loans', 'lib.policies', 'lib.reservations', 'lib.settings', 'lib.titles']));
  });
});
