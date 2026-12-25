import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { filter, getRow, insertRow, listRows, type TableDef, updateRow } from '../common/crud';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, unprocessable } from '../common/problem';
import type * as S from './timetable.schemas';

export const ROOMS: TableDef = {
  table: 'tt.rooms',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', campusId: 'campus_id', code: 'code', name: 'name', capacity: 'capacity', status: 'status',
  },
};
export const ASSIGNMENTS: TableDef = {
  table: 'tt.teaching_assignments',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', termId: 'term_id', batchId: 'batch_id', divisionId: 'division_id',
    subjectId: 'subject_id', kind: 'kind', facultyUserId: 'faculty_user_id', status: 'status',
  },
};
const SLOTS: TableDef = {
  table: 'tt.slots',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', assignmentId: 'assignment_id', weekday: 'weekday',
    startTime: "to_char(start_time, 'HH24:MI')", endTime: "to_char(end_time, 'HH24:MI')", roomId: 'room_id',
  },
};
export const LECTURES: TableDef = {
  table: 'tt.lectures',
  fields: {
    groupId: 'group_id', institutionId: 'institution_id', lectureNo: 'lecture_no', assignmentId: 'assignment_id', termId: 'term_id',
    batchId: 'batch_id', divisionId: 'division_id', subjectId: 'subject_id', kind: 'kind', facultyUserId: 'faculty_user_id',
    scheduledFacultyUserId: 'scheduled_faculty_user_id', roomId: 'room_id', slotId: 'slot_id', lectureDate: 'lecture_date',
    startTime: "to_char(start_time, 'HH24:MI')", endTime: "to_char(end_time, 'HH24:MI')", status: 'status',
    topicCovered: 'topic_covered', topicId: 'topic_id', planItemId: 'plan_item_id', note: 'note', completedAt: 'completed_at',
  },
};
const SLOTS_W: TableDef = { ...SLOTS, fields: { ...SLOTS.fields, startTime: 'start_time', endTime: 'end_time' } };
export const LECTURES_W: TableDef = { ...LECTURES, fields: { ...LECTURES.fields, startTime: 'start_time', endTime: 'end_time' } };

type Row = { id: string; version: number; [k: string]: unknown };
type ListQuery = { limit: number; cursor?: string };

/** Lecture rows with the names a timetable or a register needs. */
const LECTURE_VIEW = `
  select l.id, l.version, l.lecture_no as "lectureNo", l.assignment_id as "assignmentId", l.term_id as "termId",
         l.batch_id as "batchId", b.code as "batchCode", l.division_id as "divisionId", d.code as "divisionCode",
         l.subject_id as "subjectId", s.code as "subjectCode", s.name as "subjectName", l.kind,
         l.faculty_user_id as "facultyUserId", fu.display_name as "facultyName",
         l.scheduled_faculty_user_id as "scheduledFacultyUserId", l.room_id as "roomId", r.code as "roomCode",
         l.lecture_date as "lectureDate", to_char(l.start_time, 'HH24:MI') as "startTime", to_char(l.end_time, 'HH24:MI') as "endTime",
         l.status, l.topic_covered as "topicCovered", l.topic_id as "topicId", l.plan_item_id as "planItemId", pi.title as "planItemTitle", l.note, l.completed_at as "completedAt",
         l.group_id as "groupId", l.institution_id as "institutionId", p.department_id as "departmentId",
         (select count(*)::int from att.marks m where m.lecture_id = l.id) as "marked"
    from tt.lectures l
    join acad.batches b on b.id = l.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id
    left join acad.divisions d on d.id = l.division_id
    join acad.subjects s on s.id = l.subject_id
    join iam.users fu on fu.id = l.faculty_user_id
    left join tt.rooms r on r.id = l.room_id
    left join tt.plan_items pi on pi.id = l.plan_item_id`;

const ASSIGNMENT_VIEW = `
  select a.id, a.version, a.term_id as "termId", t.label as "termLabel", a.batch_id as "batchId", b.code as "batchCode",
         a.division_id as "divisionId", d.code as "divisionCode", a.subject_id as "subjectId", s.code as "subjectCode",
         s.name as "subjectName", a.kind, a.faculty_user_id as "facultyUserId", u.display_name as "facultyName", a.status,
         a.group_id as "groupId", a.institution_id as "institutionId", p.department_id as "departmentId"
    from tt.teaching_assignments a
    join acad.academic_terms t on t.id = a.term_id
    join acad.batches b on b.id = a.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id
    left join acad.divisions d on d.id = a.division_id
    join acad.subjects s on s.id = a.subject_id
    join iam.users u on u.id = a.faculty_user_id`;

/** Every day from `from` to `to`, inclusive, as YYYY-MM-DD with its ISO weekday. */
function days(from: string, to: string): { date: string; weekday: number }[] {
  const out: { date: string; weekday: number }[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push({ date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() === 0 ? 7 : d.getUTCDay() });
  }
  return out;
}

@Injectable()
export class TimetableService {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ rooms

  listRooms(access: AccessContext, q: { institutionId?: string; status?: string } & ListQuery) {
    return this.db.tx(access, (tx) => {
      const f = filter();
      f.add((p) => `institution_id = ${p}`, q.institutionId);
      f.add((p) => `status = ${p}::org.record_status`, q.status);
      return listRows<Row>(tx, ROOMS, f, q);
    });
  }

  createRoom(access: AccessContext, input: S.RoomCreate) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institution(tx, input.institutionId);
      access.assert('tt.room.manage', { groupId: inst.groupId, institutionId: input.institutionId, campusId: input.campusId ?? null });
      return insertRow<Row>(tx, ROOMS, { ...input, groupId: inst.groupId }, access.user.id);
    });
  }

  updateRoom(access: AccessContext, id: string, version: number, input: S.RoomUpdate) {
    return this.db.tx(access, async (tx) => {
      const r = await getRow<Row>(tx, ROOMS, id, 'Room');
      access.assert('tt.room.manage', targetOf(r, { campusId: (r.campusId as string) ?? null }));
      return updateRow<Row>(tx, ROOMS, id, version, input, 'Room');
    });
  }

  // ------------------------------------------------------------ teaching staff

  /** People who can teach at an institution: anyone holding att.mark.own or att.mark.any there. */
  teachingStaff(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const inst = await this.institution(tx, institutionId);
      access.assert('tt.timetable.manage', { groupId: inst.groupId, institutionId });
      return { data: await this.staffIn(tx, institutionId) };
    });
  }

  // ------------------------------------------------------------ teaching assignments

  listAssignments(
    access: AccessContext,
    q: { termId?: string; batchId?: string; facultyUserId?: string; mine?: string; status?: string } & ListQuery,
  ) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `a.term_id = ${p}`, q.termId);
      f.add((p) => `a.batch_id = ${p}`, q.batchId);
      f.add((p) => `a.faculty_user_id = ${p}`, q.mine === 'true' ? access.user.id : q.facultyUserId);
      f.add((p) => `a.status = ${p}::org.record_status`, q.status);
      if (q.cursor) f.add((p) => `a.id > ${p}`, q.cursor);
      f.params.push(q.limit + 1);
      const { rows } = await tx.query(
        `${ASSIGNMENT_VIEW} ${f.where.length ? `where ${f.where.join(' and ')}` : ''} order by a.id limit $${f.params.length}`,
        f.params,
      );
      const visible = rows.filter((r) => access.has('tt.timetable.view', targetOf(r)) || r.facultyUserId === access.user.id);
      const more = rows.length > q.limit;
      const data = visible.slice(0, q.limit);
      return { data, nextCursor: more ? rows[q.limit - 1].id : null };
    });
  }

  getAssignment(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.assignmentView(tx, id);
      if (!access.has('tt.timetable.view', targetOf(a)) && a.facultyUserId !== access.user.id) throw notFound('Teaching assignment');
      const slots = (
        await tx.query(
          `select s.id, s.version, s.weekday, to_char(s.start_time, 'HH24:MI') as "startTime", to_char(s.end_time, 'HH24:MI') as "endTime",
                  s.room_id as "roomId", r.code as "roomCode"
             from tt.slots s left join tt.rooms r on r.id = s.room_id where s.assignment_id = $1 order by s.weekday, s.start_time`,
          [id],
        )
      ).rows;
      return { ...a, slots };
    });
  }

  createAssignment(access: AccessContext, input: S.AssignmentCreate) {
    return this.db.tx(access, async (tx) => {
      const t = await this.classTarget(tx, input.batchId);
      access.assert('tt.timetable.manage', t);
      await this.checkFaculty(tx, t.institutionId as string, input.facultyUserId);
      const row = await insertRow<Row>(tx, ASSIGNMENTS, { ...input, groupId: t.groupId, institutionId: t.institutionId }, access.user.id);
      return this.assignmentView(tx, row.id);
    });
  }

  updateAssignment(access: AccessContext, id: string, version: number, input: S.AssignmentUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const a = await this.assignmentView(tx, id);
        access.assert('tt.timetable.manage', targetOf(a));
        if (input.facultyUserId) await this.checkFaculty(tx, a.institutionId as string, input.facultyUserId);
        await updateRow(tx, ASSIGNMENTS, id, version, input, 'Teaching assignment');
        if (input.facultyUserId && input.facultyUserId !== a.facultyUserId) {
          // Future lectures that nobody has substituted move to the new faculty member.
          await tx.query(
            `update tt.lectures set faculty_user_id = $2
              where assignment_id = $1 and status = 'scheduled' and faculty_user_id = scheduled_faculty_user_id and lecture_date >= app.today(institution_id)`,
            [id, input.facultyUserId],
          );
        }
        return this.assignmentView(tx, id);
      },
      { reason },
    );
  }

  addSlot(access: AccessContext, assignmentId: string, input: S.SlotCreate) {
    return this.db.tx(access, async (tx) => {
      const a = await this.assignmentView(tx, assignmentId);
      access.assert('tt.timetable.manage', targetOf(a));
      if (a.status !== 'active') throw conflict('The teaching assignment is not active');
      await this.checkRoom(tx, a.institutionId as string, input.roomId);
      return insertRow<Row>(
        tx,
        SLOTS_W,
        { ...input, assignmentId, groupId: a.groupId, institutionId: a.institutionId },
        access.user.id,
      ).then((r) => getRow<Row>(tx, SLOTS, r.id, 'Slot'));
    });
  }

  removeSlot(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const s = await getRow<Row>(tx, SLOTS, id, 'Slot');
      const a = await this.assignmentView(tx, s.assignmentId as string);
      access.assert('tt.timetable.manage', targetOf(a));
      await tx.query('delete from tt.slots where id = $1', [id]);
    });
  }

  /** The weekly grid for a term, filtered to a class, a faculty member or a room. */
  timetable(access: AccessContext, q: { termId: string; batchId?: string; divisionId?: string; facultyUserId?: string; roomId?: string }) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `a.term_id = ${p}`, q.termId);
      f.add((p) => `a.batch_id = ${p}`, q.batchId);
      f.add((p) => `(a.division_id is null or a.division_id = ${p})`, q.divisionId);
      f.add((p) => `a.faculty_user_id = ${p}`, q.facultyUserId);
      f.add((p) => `sl.room_id = ${p}`, q.roomId);
      const { rows } = await tx.query(
        `select sl.id, sl.weekday, to_char(sl.start_time, 'HH24:MI') as "startTime", to_char(sl.end_time, 'HH24:MI') as "endTime",
                sl.room_id as "roomId", r.code as "roomCode", x.*
           from tt.slots sl join (${ASSIGNMENT_VIEW}) x on x.id = sl.assignment_id
           join tt.teaching_assignments a on a.id = sl.assignment_id
           left join tt.rooms r on r.id = sl.room_id
          where a.status = 'active' and ${f.where.join(' and ')}
          order by sl.weekday, sl.start_time`,
        f.params,
      );
      return {
        data: rows
          .filter((r) => access.has('tt.timetable.view', targetOf(r)) || r.facultyUserId === access.user.id)
          .map(({ version: _v, ...r }) => ({ ...r, assignmentId: r.id })),
      };
    });
  }

  /**
   * TTL-01: creates dated lectures from the weekly slots for the term (or part of it), skipping
   * holidays and vacations on the calendar and dates that already have the slot's lecture.
   */
  generate(access: AccessContext, termId: string, input: { from?: string; to?: string; batchId?: string }) {
    return this.db.tx(access, async (tx) => {
      const term = (
        await tx.query(
          `select id, group_id as "groupId", institution_id as "institutionId", academic_year_id as "yearId", programme_version_id as "pvId",
                  start_date as "startDate", end_date as "endDate" from acad.academic_terms where id = $1`,
          [termId],
        )
      ).rows[0];
      if (!term) throw notFound('Academic term');
      const assignments = (
        await tx.query(`${ASSIGNMENT_VIEW} where a.term_id = $1 and a.status = 'active' ${input.batchId ? 'and a.batch_id = $2' : ''}`, [
          termId,
          ...(input.batchId ? [input.batchId] : []),
        ])
      ).rows;
      if (!assignments.length) throw conflict('There are no active teaching assignments in this term to generate lectures for');
      for (const a of assignments) access.assert('tt.timetable.manage', targetOf(a));

      const from = input.from && input.from > term.startDate ? input.from : term.startDate;
      const to = input.to && input.to < term.endDate ? input.to : term.endDate;
      if (to < from) throw unprocessable('Nothing to generate', [{ path: 'from', message: 'the range is outside the term' }]);

      const breaks = (
        await tx.query(
          `select start_date as "start", end_date as "end", programme_version_id as "pvId" from acad.calendar_events
            where academic_year_id = $1 and status = 'active' and event_type in ('holiday', 'vacation')
              and start_date <= $3 and end_date >= $2`,
          [term.yearId, from, to],
        )
      ).rows as { start: string; end: string; pvId: string | null }[];
      const pvOf = new Map(
        (
          await tx.query('select id, programme_version_id as pv from acad.batches where id = any ($1::uuid[])', [
            [...new Set(assignments.map((a) => a.batchId))],
          ])
        ).rows.map((r) => [r.id, r.pv]),
      );
      const slots = (
        await tx.query(
          `select id, assignment_id as "assignmentId", weekday, start_time as "startTime", end_time as "endTime", room_id as "roomId"
             from tt.slots where assignment_id = any ($1::uuid[])`,
          [assignments.map((a) => a.id)],
        )
      ).rows;
      const byAssignment = new Map(assignments.map((a) => [a.id, a]));
      const existing = new Set(
        (
          await tx.query('select slot_id, lecture_date from tt.lectures where slot_id = any ($1::uuid[]) and lecture_date between $2 and $3', [
            slots.map((s) => s.id),
            from,
            to,
          ])
        ).rows.map((r) => `${r.slot_id}:${r.lecture_date}`),
      );

      let created = 0;
      let skippedHolidays = 0;
      let alreadyThere = 0;
      for (const day of days(from, to)) {
        for (const s of slots.filter((x) => x.weekday === day.weekday)) {
          const a = byAssignment.get(s.assignmentId)!;
          const pv = pvOf.get(a.batchId);
          if (breaks.some((b) => b.start <= day.date && day.date <= b.end && (!b.pvId || b.pvId === pv))) {
            skippedHolidays++;
            continue;
          }
          if (existing.has(`${s.id}:${day.date}`)) {
            alreadyThere++;
            continue;
          }
          const no = (await tx.query('select stu.next_number($1, $2, $3) as n', [a.groupId, a.institutionId, 'lecture'])).rows[0].n;
          await insertRow(
            tx,
            LECTURES_W,
            {
              groupId: a.groupId, institutionId: a.institutionId, lectureNo: no, assignmentId: a.id, termId: a.termId, batchId: a.batchId,
              divisionId: a.divisionId, subjectId: a.subjectId, kind: a.kind, facultyUserId: a.facultyUserId,
              scheduledFacultyUserId: a.facultyUserId, roomId: s.roomId, slotId: s.id, lectureDate: day.date,
              startTime: s.startTime, endTime: s.endTime,
            },
            access.user.id,
          );
          created++;
        }
      }
      return { created, skippedHolidays, alreadyThere, from, to };
    });
  }

  // ------------------------------------------------------------ lectures

  listLectures(
    access: AccessContext,
    q: {
      from?: string; to?: string; termId?: string; batchId?: string; assignmentId?: string; facultyUserId?: string; mine?: string; status?: string;
    } & ListQuery,
  ) {
    return this.db.tx(access, async (tx) => {
      const f = filter();
      f.add((p) => `l.lecture_date >= ${p}::date`, q.from);
      f.add((p) => `l.lecture_date <= ${p}::date`, q.to);
      f.add((p) => `l.term_id = ${p}`, q.termId);
      f.add((p) => `l.batch_id = ${p}`, q.batchId);
      f.add((p) => `l.assignment_id = ${p}`, q.assignmentId);
      f.add((p) => `l.faculty_user_id = ${p}`, q.mine === 'true' ? access.user.id : q.facultyUserId);
      f.add((p) => `l.status = ${p}::tt.lecture_status`, q.status);
      // Keyset on (date, start, id) so a day's lectures stay in time order across pages.
      if (q.cursor) f.add((p) => `(l.lecture_date, l.start_time, l.id) > (select lecture_date, start_time, id from tt.lectures where id = ${p})`, q.cursor);
      f.params.push(q.limit + 1);
      const { rows } = await tx.query(
        `${LECTURE_VIEW} ${f.where.length ? `where ${f.where.join(' and ')}` : ''}
          order by l.lecture_date, l.start_time, l.id limit $${f.params.length}`,
        f.params,
      );
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      return {
        data: page.filter((r) => access.has('tt.timetable.view', targetOf(r)) || r.facultyUserId === access.user.id),
        nextCursor: more ? page[page.length - 1].id : null,
      };
    });
  }

  getLecture(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const l = await this.lectureView(tx, id);
      if (!access.has('tt.timetable.view', targetOf(l)) && l.facultyUserId !== access.user.id) throw notFound('Lecture');
      return l;
    });
  }

  /** An extra lecture outside the weekly template (a make-up class, for example). */
  createLecture(access: AccessContext, input: S.LectureCreate) {
    return this.db.tx(access, async (tx) => {
      const a = await this.assignmentView(tx, input.assignmentId);
      access.assert('tt.timetable.manage', targetOf(a));
      await this.checkRoom(tx, a.institutionId as string, input.roomId);
      const no = (await tx.query('select stu.next_number($1, $2, $3) as n', [a.groupId, a.institutionId, 'lecture'])).rows[0].n;
      const row = await insertRow<Row>(
        tx,
        LECTURES_W,
        {
          ...input, groupId: a.groupId, institutionId: a.institutionId, lectureNo: no, termId: a.termId, batchId: a.batchId,
          divisionId: a.divisionId, subjectId: a.subjectId, kind: a.kind, facultyUserId: a.facultyUserId, scheduledFacultyUserId: a.facultyUserId,
        },
        access.user.id,
      );
      return this.lectureView(tx, row.id);
    });
  }

  /**
   * TTL-04: reschedule (date, time, room) or substitute (faculty) while scheduled, needing
   * tt.timetable.manage; the teaching faculty member may correct the topic covered.
   */
  updateLecture(access: AccessContext, id: string, version: number, input: S.LectureUpdate, reason?: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const l = await this.lectureView(tx, id);
        const { topicCovered, topicId, planItemId, note, ...schedule } = input;
        const scheduling = Object.values(schedule).some((v) => v !== undefined);
        if (scheduling || note !== undefined) access.assert('tt.timetable.manage', targetOf(l));
        if (topicCovered !== undefined || topicId !== undefined || planItemId !== undefined) this.assertTeaches(access, l);
        if (planItemId) {
          const item = await this.planItem(tx, l.assignmentId as string, planItemId);
          if (topicId === undefined && item.topicId) input = { ...input, topicId: item.topicId };
        }
        if (schedule.facultyUserId) await this.checkFaculty(tx, l.institutionId as string, schedule.facultyUserId);
        await this.checkRoom(tx, l.institutionId as string, schedule.roomId);
        if (topicId) await this.checkTopic(tx, l.subjectId as string, topicId);
        const start = schedule.startTime ?? (l.startTime as string);
        const end = schedule.endTime ?? (l.endTime as string);
        if (end <= start) throw unprocessable('Invalid times', [{ path: 'endTime', message: 'must be after the start time' }]);
        await updateRow(tx, LECTURES_W, id, version, input, 'Lecture');
        return this.lectureView(tx, id);
      },
      { reason },
    );
  }

  cancelLecture(access: AccessContext, id: string, version: number, reason: string) {
    return this.db.tx(
      access,
      async (tx) => {
        const l = await this.lectureView(tx, id);
        access.assert('tt.timetable.manage', targetOf(l));
        await updateRow(tx, LECTURES_W, id, version, { status: 'cancelled', note: reason }, 'Lecture');
        return this.lectureView(tx, id);
      },
      { reason },
    );
  }

  // ------------------------------------------------------------ helpers shared with attendance

  async lectureView(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${LECTURE_VIEW} where l.id = $1`, [id]);
    if (!rows[0]) throw notFound('Lecture');
    return rows[0];
  }

  /** The lecture's own faculty member (att.mark.own), or anyone with att.mark.any in scope. */
  assertTeaches(access: AccessContext, l: Row) {
    if (access.has('att.mark.any', targetOf(l))) return access.assert('att.mark.any', targetOf(l));
    if (l.facultyUserId === access.user.id) return access.assert('att.mark.own', targetOf(l));
    access.assert('att.mark.any', targetOf(l));
  }

  /** An entry of the class's teaching plan, to mark a lecture against. */
  async planItem(tx: Tx, assignmentId: string, id: string): Promise<{ title: string; topicId: string | null }> {
    const { rows } = await tx.query(
      `select i.title, i.topic_id as "topicId" from tt.plan_items i join tt.teaching_plans p on p.id = i.plan_id where i.id = $1 and p.assignment_id = $2`,
      [id, assignmentId],
    );
    if (!rows[0]) throw unprocessable('Unknown plan entry', [{ path: 'planItemId', message: 'not an entry of this class\'s teaching plan' }]);
    return rows[0];
  }

  async checkTopic(tx: Tx, subjectId: string, topicId: string) {
    const { rows } = await tx.query(
      'select 1 from acad.topics t join acad.syllabus_units u on u.id = t.unit_id where t.id = $1 and u.subject_id = $2',
      [topicId, subjectId],
    );
    if (!rows[0]) throw unprocessable('Unknown topic', [{ path: 'topicId', message: 'not a topic of this subject' }]);
  }

  async assignmentView(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${ASSIGNMENT_VIEW} where a.id = $1`, [id]);
    if (!rows[0]) throw notFound('Teaching assignment');
    return rows[0];
  }

  private async classTarget(tx: Tx, batchId: string): Promise<Target> {
    const { rows } = await tx.query(
      `select b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
         from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
        where b.id = $1`,
      [batchId],
    );
    if (!rows[0]) throw notFound('Batch');
    return targetOf(rows[0]);
  }

  private async institution(tx: Tx, id: string): Promise<{ groupId: string }> {
    const { rows } = await tx.query('select group_id as "groupId" from org.institutions where id = $1', [id]);
    if (!rows[0]) throw notFound('Institution');
    return rows[0];
  }

  private async staffIn(tx: Tx, institutionId: string) {
    const { rows } = await tx.query(
      `select distinct u.id, u.display_name as "displayName", u.email
         from iam.user_role_assignments ura
         join iam.role_permissions rp on rp.role_id = ura.role_id and rp.permission_code in ('att.mark.own', 'att.mark.any')
         join iam.users u on u.id = ura.user_id and u.status = 'active'
         join org.institutions i on i.id = $1
        where ura.revoked_at is null and ura.valid_from <= now() and (ura.valid_to is null or ura.valid_to > now())
          and (ura.institution_id = i.id or (ura.scope_type = 'group' and ura.group_id = i.group_id))
        order by 2`,
      [institutionId],
    );
    return rows as { id: string; displayName: string; email: string }[];
  }

  private async checkFaculty(tx: Tx, institutionId: string, userId: string) {
    if (!(await this.staffIn(tx, institutionId)).some((s) => s.id === userId)) {
      throw unprocessable('Not a teacher here', [{ path: 'facultyUserId', message: 'this person has no teaching role at the institution' }]);
    }
  }

  private async checkRoom(tx: Tx, institutionId: string, roomId: string | null | undefined) {
    if (!roomId) return;
    const { rows } = await tx.query('select status from tt.rooms where id = $1 and institution_id = $2', [roomId, institutionId]);
    if (!rows[0] || rows[0].status !== 'active') throw unprocessable('Unknown room', [{ path: 'roomId', message: 'not an active room of this institution' }]);
  }
}

