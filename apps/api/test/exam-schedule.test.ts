import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, owner, PASSWORD, seedWorld, startApp, type TestApp, type World } from './helpers';
import { makePng } from './png';
import { day, seedClass } from './seed-class';

let t: TestApp;
let w: World;
let instA: Client;
let instB: Client;
let hod: Client;
let faculty: Client;
let asha: Client;
let ids: Record<string, string>;
let session: { id: string; version: number; status: string; papers: { id: string; subjectCode: string; candidates: number; seated: number }[]; sittings: unknown[] };

const binary = (c: Client, url: string) =>
  c.agent
    .get(`/api/v1${url}`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
type Ticket = { id: string; version: number; number: string; status: string; withheldReason: string | null; decidedReason: string | null; enrolmentId: string; name: string };
const tickets = async () => ((await instA.get(`/exam-sessions/${session.id}/hall-tickets`)).body.data as Ticket[]);
const ticketOf = async (enrolmentId: string) => (await tickets()).find((x) => x.enrolmentId === enrolmentId)!;

beforeAll(async () => {
  t = await startApp();
  w = await seedWorld();
  instA = await Client.signIn(t, w.users.instAdminA);
  instB = await Client.signIn(t, w.users.instAdminB);
  hod = await Client.signIn(t, w.users.hodA);
  faculty = await Client.signIn(t, w.users.facultyA);
  ids = await seedClass(t, w, { extraSubjects: ['COM102'] });
  const email = `asha.${w.suffix.toLowerCase()}@student.test`;
  const studentId = await owner(async (c) => {
    const id = (await c.query('select student_id from stu.enrolments where id = $1', [ids.Asha])).rows[0].student_id;
    await c.query('update stu.students set email = $2 where id = $1', [id, email]);
    // A subject outside the curriculum.
    ids.COM999 = (
      await c.query(
        `insert into acad.subjects (group_id, institution_id, department_id, code, name, subject_type, credits) values ($1, $2, $3, 'COM999', 'Not taught', 'theory', 4) returning id`,
        [w.groups.g1, w.institutions.a, w.departments.a],
      )
    ).rows[0].id;
    return id;
  });
  const sent = t.mailer.outbox.length;
  const g = await instA.post(`/students/${studentId}/portal-access`);
  const token = t.mailer.outbox[sent].data.token;
  expect((await request(t.http).post('/api/v1/auth/password/reset').send({ token, newPassword: PASSWORD })).status).toBe(204);
  asha = await Client.signIn(t, { id: g.body.userId, email }, PASSWORD);
  ids.e1 = (await instA.post('/rooms', { institutionId: w.institutions.a, code: 'EX1', name: 'Exam hall 1', capacity: 40 })).body.id;
  ids.e2 = (await instA.post('/rooms', { institutionId: w.institutions.a, code: 'EX2', name: 'Exam hall 2' })).body.id;
});

afterAll(() => t?.close());

describe('exam sessions and papers (EXM-07)', () => {
  it('lets the examination office schedule a session, but not teachers, HODs or another institution', async () => {
    const body = { institutionId: w.institutions.a, termId: ids.term, code: 'DEC26', name: 'December 2026 end-semester', instructions: 'Report 30 minutes early.\nNo phones.', withholdForDues: true };
    expect((await faculty.post('/exam-sessions', body)).status).toBe(403);
    expect((await hod.post('/exam-sessions', body)).status).toBe(403);
    expect((await instB.post('/exam-sessions', body)).status).toBe(404);
    const r = await instA.post('/exam-sessions', body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'draft', withholdForAttendance: true, withholdForDues: true, papers: [], termLabel: 'Semester 1' });
    session = r.body;
    expect((await instA.post('/exam-sessions', body)).status).toBe(409);
    expect((await instB.get(`/exam-sessions/${session.id}`)).status).toBe(404);
  });

  it('adds papers for batches whose curriculum has the subject, never two at once for a batch', async () => {
    const paper = (subjectId: string, examDate: string, startsAt: string, endsAt: string) => ({ subjectId, batchIds: [ids.batch], examDate, startsAt, endsAt });
    let r = await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.subject, day(10), '10:00', '13:00'));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    r = await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.COM102, day(10), '12:00', '14:00'));
    expect(r.status).toBe(422);
    expect(r.body.detail).toBe('The batch already writes COM101 at that time');
    r = await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.COM999, day(11), '10:00', '13:00'));
    expect(r.body.detail).toBe('The subject is not in the curriculum of batch BCW-26 for this term');
    expect((await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.COM102, day(400), '10:00', '13:00'))).status).toBe(422);
    expect((await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.COM102, day(11), '13:00', '10:00'))).status).toBe(422);
    r = await instA.post(`/exam-sessions/${session.id}/papers`, paper(ids.COM102, day(11), '10:00', '13:00'));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    session = r.body;
    expect(session.papers.map((p) => p.subjectCode)).toEqual(['COM101', 'COM102']);
    expect(session.sittings).toHaveLength(2);
    // Moving COM102 onto COM101's morning is refused too.
    const p2 = (session as unknown as { papers: { id: string; version: number }[] }).papers[1];
    const mv = await instA.agent
      .patch(`/api/v1/exam-sessions/${session.id}/papers/${p2.id}`)
      .set('X-CSRF-Token', instA.csrf)
      .set('If-Match', `"${p2.version}"`)
      .send(paper(ids.COM102, day(10), '11:00', '12:00'));
    expect(mv.status).toBe(422);
  });
});

describe('hall tickets (EXM-07)', () => {
  it('cannot publish before hall tickets exist', async () => {
    const r = await instA.postIf(`/exam-sessions/${session.id}/publish`, session.version);
    expect(r.status).toBe(409);
    expect(r.body.detail).toBe('Make the hall tickets before publishing');
  });

  it('withholds tickets for short attendance and overdue fees, by the student\'s own regulation', async () => {
    const r = await instA.post(`/exam-sessions/${session.id}/hall-tickets`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ created: 3, changed: 0, removed: 0 });
    const a = await ticketOf(ids.Asha);
    const b = await ticketOf(ids.Bala);
    const c = await ticketOf(ids.Chitra);
    expect(a).toMatchObject({ status: 'issued', withheldReason: null });
    expect(a.number).toMatch(/^DEC26-000\d$/);
    expect(b.status).toBe('withheld');
    expect(b.withheldReason).toMatch(/^Attendance (in a subject )?is 25%, below the \d+% minimum/);
    expect(c).toMatchObject({ status: 'withheld', withheldReason: expect.stringMatching(/^Fees of ₹5,000 overdue since \d{4}-\d{2}-\d{2}$/) });
    expect((await instA.post(`/exam-sessions/${session.id}/hall-tickets`)).body).toMatchObject({ created: 0, changed: 0, removed: 0 });
  });

  it('lets the office release a withheld ticket with a reason, which regenerating then respects', async () => {
    const b = await ticketOf(ids.Bala);
    expect((await faculty.postIf(`/hall-tickets/${b.id}/release`, b.version, { reason: 'Condoned' })).status).toBe(403);
    expect((await instA.postIf(`/hall-tickets/${b.id}/release`, b.version, { reason: 'x' })).status).toBe(422);
    expect((await instB.postIf(`/hall-tickets/${b.id}/release`, b.version, { reason: 'Medical certificate accepted' })).status).toBe(404);
    const r = await instA.postIf(`/hall-tickets/${b.id}/release`, b.version, { reason: 'Medical certificate accepted by the principal' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'issued', withheldReason: null, decidedReason: 'Medical certificate accepted by the principal' });
    expect((await instA.postIf(`/hall-tickets/${b.id}/release`, r.body.version, { reason: 'Again please' })).status).toBe(409);
    await instA.post(`/exam-sessions/${session.id}/hall-tickets`);
    expect((await ticketOf(ids.Bala)).status).toBe('issued');
    const c = await ticketOf(ids.Chitra);
    expect((await binary(instA, `/hall-tickets/${c.id}/pdf`)).status).toBe(409);
  });
});

describe('seating and invigilation (EXM-07)', () => {
  it('seats each sitting\'s candidates in the session\'s rooms, refusing when they do not fit', async () => {
    expect((await instA.post(`/exam-sessions/${session.id}/seating`)).status).toBe(409);
    expect((await instA.put(`/exam-sessions/${session.id}/rooms`, { rooms: [{ roomId: ids.e2, seats: null }] })).status).toBe(422);
    let r = await instA.put(`/exam-sessions/${session.id}/rooms`, { rooms: [{ roomId: ids.e1, seats: 1 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    r = await instA.post(`/exam-sessions/${session.id}/seating`);
    expect(r.status).toBe(409);
    expect(r.body.detail).toMatch(/has 2 candidates but the rooms hold 1; add rooms or seats$/);
    await instA.put(`/exam-sessions/${session.id}/rooms`, { rooms: [{ roomId: ids.e1, seats: 1 }, { roomId: ids.e2, seats: 5 }] });
    r = await instA.post(`/exam-sessions/${session.id}/seating`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sittings).toEqual([
      { examDate: day(10), startsAt: '10:00', candidates: 2, rooms: 2 },
      { examDate: day(11), startsAt: '10:00', candidates: 2, rooms: 2 },
    ]);
    const seats = (await instA.get(`/exam-sessions/${session.id}/seating`)).body.data as { room: string; seat: number; enrolmentNo: string }[];
    expect(seats.map((s) => `${s.room}/${s.seat}`)).toEqual(['EX1/1', 'EX2/1', 'EX1/1', 'EX2/1']);
    // A room with candidates in it cannot be dropped until the seating is planned again.
    expect((await instA.put(`/exam-sessions/${session.id}/rooms`, { rooms: [{ roomId: ids.e1, seats: 1 }] })).status).toBe(409);
    const plan = await binary(instA, `/exam-sessions/${session.id}/seating.pdf`);
    expect(plan.status).toBe(200);
    expect((plan.body as Buffer).toString('latin1')).toContain('EX2');
  });

  it('puts staff on invigilation duty, never in two rooms at once', async () => {
    const duty = (roomId: string, staffUserId: string, startsAt = '10:00') => ({ examDate: day(10), startsAt, roomId, staffUserId });
    const staff = (await instA.get(`/exam-sessions/${session.id}/staff`)).body.data as { id: string; name: string }[];
    expect(staff.map((s) => s.id)).toContain(w.users.facultyA.id);
    let r = await instA.post(`/exam-sessions/${session.id}/duties`, duty(ids.e1, w.users.facultyA.id));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    r = await instA.post(`/exam-sessions/${session.id}/duties`, duty(ids.e2, w.users.facultyA.id));
    expect(r.status).toBe(422);
    expect(r.body.detail).toBe('That invigilator is already on duty in EX1 at that time');
    expect((await instA.post(`/exam-sessions/${session.id}/duties`, duty(ids.e2, w.users.hodA.id, '15:00'))).body.detail).toBe(
      'No paper of this session starts at that date and time',
    );
    expect((await instA.post(`/exam-sessions/${session.id}/duties`, duty(ids.e2, w.users.instAdminB.id))).body.detail).toBe(
      'The invigilator must be a member of staff of this institution',
    );
    r = await instA.post(`/exam-sessions/${session.id}/duties`, duty(ids.e2, w.users.hodA.id));
    expect(r.status).toBe(201);
    expect(r.body.data.map((d: { room: string; staffName: string; candidates: number }) => [d.room, d.candidates])).toEqual([
      ['EX1', 1],
      ['EX2', 1],
    ]);
    expect((await binary(instA, `/exam-sessions/${session.id}/duties.pdf`)).status).toBe(200);
    // Duties show to the teacher only once the session is published.
    expect((await faculty.get('/me/exam-duties')).body.data).toEqual([]);
  });
});

describe('publishing and the student portal (EXM-07)', () => {
  it('publishes the session, fixing its papers and telling students', async () => {
    const cur = (await instA.get(`/exam-sessions/${session.id}`)).body;
    const r = await instA.postIf(`/exam-sessions/${session.id}/publish`, cur.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'published', issued: 2, withheld: 1 });
    expect((await instA.del(`/exam-sessions/${session.id}/papers/${cur.papers[0].id}`)).status).toBe(409);
    const inbox = (await asha.get('/me/notifications')).body.data as { kind: string; title: string; link: string }[];
    expect(inbox.find((n) => n.kind === 'exam.hall_ticket')).toMatchObject({ title: 'Hall ticket ready: December 2026 end-semester', link: '/portal/hall-tickets' });
    const duties = (await faculty.get('/me/exam-duties')).body.data;
    expect(duties).toHaveLength(1);
    expect(duties[0]).toMatchObject({ room: 'EX1', startsAt: '10:00', endsAt: '13:00', sessionName: 'December 2026 end-semester' });
  });

  it('shows the student her timetable with seats and lets her download her hall ticket', async () => {
    const r = await asha.get(`/me/enrolments/${ids.Asha}/exams`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = r.body.data[0];
    expect(s).toMatchObject({ sessionName: 'December 2026 end-semester', ticketStatus: 'issued', withheldReason: null });
    expect(s.papers.map((p: { subjectCode: string; room: string; seat: number }) => p.subjectCode)).toEqual(['COM101', 'COM102']);
    expect(s.papers[0].room).toMatch(/^EX[12]$/);
    const f = await binary(asha, `/me/enrolments/${ids.Asha}/exams/${s.ticketId}/hall-ticket`);
    expect(f.status).toBe(200);
    expect(f.headers['content-type']).toBe('application/pdf');
    const text = (f.body as Buffer).toString('latin1');
    expect(text).toContain(s.ticketNumber);
    expect(text).toContain('No phones.');
    // An invigilator checks it online from the code printed on it; a withheld ticket says so.
    const codes = (await owner((c) => c.query('select number, status, verify_code as code from exm.hall_tickets where session_id = $1', [session.id]))).rows;
    const mine = codes.find((x) => x.number === s.ticketNumber)!;
    expect(text).toContain(`check code ${mine.code}`);
    const check = (number: string, code: string) => request(t.http).get('/api/v1/public/verify').query({ number, code });
    expect((await check(mine.number, mine.code)).body).toMatchObject({
      kind: 'hall ticket', title: 'Hall ticket, December 2026 end-semester', issuedTo: expect.stringContaining('Asha'), cancelled: false, details: { Status: 'Issued' },
    });
    const held = codes.find((x) => x.status === 'withheld')!;
    expect((await check(held.number, held.code)).body).toMatchObject({ cancelled: true, details: { Status: 'Withheld' } });
    expect((await check(mine.number, held.code)).status).toBe(404);

    // Once the college marks a document type as the student's photo and verifies hers, it is printed.
    expect(text).not.toContain('/Im1 Do');
    const ty = await instA.post('/document-types', { institutionId: w.institutions.a, code: 'photo', label: 'Photograph', photo: true });
    expect(ty.status, JSON.stringify(ty.body)).toBe(201);
    expect(ty.body.photo).toBe(true);
    expect((await instA.post('/document-types', { institutionId: w.institutions.a, code: 'photo2', label: 'Another photo', photo: true })).status).toBe(409);
    const studentId = (await owner((c) => c.query('select student_id from stu.enrolments where id = $1', [ids.Asha]))).rows[0].student_id;
    const up = await instA.agent
      .post(`/api/v1/students/${studentId}/documents?typeId=${ty.body.id}`)
      .set('X-CSRF-Token', instA.csrf).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'asha.png')
      .send(makePng(6, 8, 2, [0, 2]));
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const photoDoc = up.body.data[0].documents.find((d: { typeCode: string }) => d.typeCode === 'photo').file;
    const pending = (await binary(asha, `/me/enrolments/${ids.Asha}/exams/${s.ticketId}/hall-ticket`)).body as Buffer;
    expect(pending.toString('latin1')).not.toContain('/Im1 Do');
    expect((await instA.postIf(`/student-documents/${photoDoc.id}/accept`, photoDoc.version, {})).status).toBe(200);
    const withPhoto = ((await binary(asha, `/me/enrolments/${ids.Asha}/exams/${s.ticketId}/hall-ticket`)).body as Buffer).toString('latin1');
    expect(withPhoto).toContain('/Im1 Do');
    expect(withPhoto).toContain('/Subtype /Image /Width 6 /Height 8');
    // Not someone else's.
    expect((await asha.get(`/me/enrolments/${ids.Bala}/exams`)).status).toBe(404);
    const bala = await ticketOf(ids.Bala);
    expect((await binary(asha, `/me/enrolments/${ids.Asha}/exams/${bala.id}/hall-ticket`)).status).toBe(404);
  });

  it('keeps everything audited and other institutions out', async () => {
    expect((await instB.get(`/exam-sessions?institutionId=${w.institutions.a}`)).status).toBe(404);
    await owner(async (c) => {
      const n = (await c.query(`select entity_type, count(*)::int as n from ops.audit_logs where entity_type like 'exm.%' and institution_id = $1 group by 1`, [w.institutions.a])).rows;
      const by = Object.fromEntries(n.map((r) => [r.entity_type, r.n]));
      for (const k of ['exm.exam_sessions', 'exm.exam_papers', 'exm.hall_tickets', 'exm.seats', 'exm.invigilations']) expect(by[k], k).toBeGreaterThan(0);
    });
  });
});
