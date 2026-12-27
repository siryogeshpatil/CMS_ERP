import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import type * as S from './assignments.schemas';

type Row = Record<string, unknown> & { id: string; version: number };

/** How often the server looks for assignment reminders that are due. */
const REMIND_EVERY_MS = 10 * 60_000;
const CLEAR_EVERY_MS = 60 * 60_000;

const VIEW = `
  select x.id, x.version, x.title, x.instructions, x.max_marks::text as "maxMarks", x.opens_at as "opensAt", x.due_at as "dueAt",
         x.late_until as "lateUntil", x.late_penalty_percent::text as "latePenaltyPercent", x.allow_text as "allowText",
         x.max_files as "maxFiles", x.max_file_mb as "maxFileMb", x.file_kinds as "fileKinds", x.status, x.published_at as "publishedAt",
         x.remind_hours as "remindHours",
         (select coalesce(jsonb_agg(jsonb_build_object('sentAt', r.created_at, 'dueAt', r.due_at, 'students', r.students) order by r.created_at), '[]')
            from asg.reminders r where r.assignment_id = x.id) as "reminders",
         (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes) order by af.created_at), '[]')
            from asg.assignment_files af join files.objects f on f.id = af.file_id where af.assignment_id = x.id) as "attachments",
         x.teaching_assignment_id as "teachingAssignmentId", ta.term_id as "termId", t.label as "termLabel", ta.batch_id as "batchId",
         b.code as "batchCode", ta.division_id as "divisionId", d.code as "divisionCode", ta.subject_id as "subjectId",
         s.code as "subjectCode", s.name as "subjectName", ta.faculty_user_id as "facultyUserId", u.display_name as "facultyName",
         x.group_id as "groupId", x.institution_id as "institutionId", p.department_id as "departmentId",
         (select count(*)::int from stu.enrolments e where e.batch_id = ta.batch_id and (ta.division_id is null or e.division_id = ta.division_id)
             and e.status in ('admitted', 'active') and acad.takes(e.id, ta.subject_id)) as "onRoll",
         (select count(*)::int from asg.submissions z where z.assignment_id = x.id) as "submitted",
         (select count(*)::int from asg.submissions z where z.assignment_id = x.id and z.status <> 'submitted') as "marked",
         (select count(*)::int from asg.submissions z where z.assignment_id = x.id and z.status = 'returned') as "returned"
    from asg.assignments x
    join tt.teaching_assignments ta on ta.id = x.teaching_assignment_id
    join acad.academic_terms t on t.id = ta.term_id
    join acad.batches b on b.id = ta.batch_id
    join acad.programme_versions v on v.id = b.programme_version_id
    join acad.programmes p on p.id = v.programme_id
    left join acad.divisions d on d.id = ta.division_id
    join acad.subjects s on s.id = ta.subject_id
    join iam.users u on u.id = ta.faculty_user_id`;

const COLUMNS: Record<string, string> = {
  title: 'title', instructions: 'instructions', maxMarks: 'max_marks', opensAt: 'opens_at', dueAt: 'due_at', lateUntil: 'late_until',
  latePenaltyPercent: 'late_penalty_percent', allowText: 'allow_text', maxFiles: 'max_files', maxFileMb: 'max_file_mb', fileKinds: 'file_kinds',
  remindHours: 'remind_hours',
};

/**
 * ASG-01 to ASG-04 (first part). Teachers set assignments for the classes they teach, students
 * hand work in through the portal, teachers mark it and return the marks with feedback.
 */
@Injectable()
export class AssignmentsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Assignments');
  private timer?: NodeJS.Timeout;
  private clearTimer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.remindDue().catch((e) => this.log.error(`Assignment reminders failed: ${(e as Error).message}`)), REMIND_EVERY_MS);
    this.timer.unref();
    this.clearTimer = setInterval(
      () => void this.clearUnsubmitted().catch((e) => this.log.error(`Clearing uploads never handed in failed: ${(e as Error).message}`)),
      CLEAR_EVERY_MS,
    );
    this.clearTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    clearInterval(this.clearTimer);
  }

  /**
   * Deletes student uploads that were never handed in, once their assignment can no longer take work:
   * the database record first, then the stored file. Returns how many were cleared.
   */
  async clearUnsubmitted(): Promise<number> {
    const keys = await this.db.authTx(async (tx) => (await tx.query('select storage_key as key from asg.clear_unsubmitted_uploads()')).rows.map((r) => r.key as string));
    for (const key of keys) {
      await this.store.discard(key).catch((e) => this.log.warn(`Could not remove a stored upload: ${(e as Error).message}`));
    }
    if (keys.length) this.log.log(`Cleared ${keys.length} upload(s) never handed in`);
    return keys.length;
  }

  /** Reminds students who have not handed in, for every assignment whose reminder time has come. */
  remindDue(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select asg.send_reminders(null) as n')).rows[0].n as number);
  }

  // ------------------------------------------------------------ staff side

  list(access: AccessContext, q: { teachingAssignmentId?: string; batchId?: string; status?: string; mine?: string; limit: number; cursor?: string }) {
    return this.db.tx(access, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        if (v === undefined) return;
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      add('x.teaching_assignment_id = ?', q.teachingAssignmentId);
      add('ta.batch_id = ?', q.batchId);
      add('x.status = ?::asg.assignment_status', q.status);
      add('ta.faculty_user_id = ?', q.mine === 'true' ? access.user.id : undefined);
      add('x.id > ?', q.cursor);
      params.push(q.limit + 1);
      const { rows } = await tx.query(`${VIEW} ${where.length ? `where ${where.join(' and ')}` : ''} order by x.id limit $${params.length}`, params);
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit) as Row[];
      return {
        data: page.filter((r) => this.canView(access, r)),
        nextCursor: more ? Buffer.from(page[page.length - 1].id).toString('base64url') : null,
      };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.viewIn(tx, id);
      if (!this.canView(access, a)) throw notFound('Assignment');
      return { ...a, canManage: this.canManage(access, a) };
    });
  }

  create(access: AccessContext, input: S.AssignmentCreate) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select a.id, a.group_id as "groupId", a.institution_id as "institutionId", p.department_id as "departmentId",
                a.faculty_user_id as "facultyUserId", a.status
           from tt.teaching_assignments a join acad.batches b on b.id = a.batch_id
           join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
          where a.id = $1`,
        [input.teachingAssignmentId],
      );
      const ta = rows[0];
      if (!ta || !this.canView(access, ta)) throw notFound('Class');
      if (!this.canManage(access, ta)) throw forbidden('You can set assignments only for classes you teach');
      if (ta.status !== 'active') throw unprocessable('Class not active', [{ path: 'teachingAssignmentId', message: 'this class is no longer active' }]);
      this.checkFiles(input);
      const id = (
        await tx.query(
          `insert into asg.assignments (group_id, institution_id, teaching_assignment_id, title, instructions, max_marks, opens_at, due_at,
                                        late_until, late_penalty_percent, allow_text, max_files, max_file_mb, file_kinds, remind_hours, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10::numeric, $11, $12, $13, $14, $16, $15, $15) returning id`,
          [ta.groupId, ta.institutionId, ta.id, input.title, input.instructions, input.maxMarks, input.opensAt, input.dueAt, input.lateUntil,
           input.latePenaltyPercent, input.allowText, input.maxFiles, input.maxFileMb, input.fileKinds, access.user.id, input.remindHours],
        )
      ).rows[0].id as string;
      return this.viewIn(tx, id);
    });
  }

  update(access: AccessContext, id: string, version: number, input: S.AssignmentUpdate) {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      const merged = { ...a, ...input } as Row;
      if (!merged.allowText && Number(merged.maxFiles) === 0) throw unprocessable('Nothing to hand in', [{ path: 'maxFiles', message: 'allow a text answer, files, or both' }]);
      if (Number(merged.maxFiles) > 0 && !(merged.fileKinds as string[]).length) throw unprocessable('No file types', [{ path: 'fileKinds', message: 'choose at least one file type' }]);
      const due = Date.parse(String(merged.dueAt));
      if (due <= Date.parse(String(merged.opensAt))) throw unprocessable('Bad times', [{ path: 'dueAt', message: 'must be after the opening time' }]);
      if (merged.lateUntil && Date.parse(String(merged.lateUntil)) <= due) throw unprocessable('Bad times', [{ path: 'lateUntil', message: 'must be after the due time' }]);
      await this.setIn(tx, id, version, input);
      return this.viewIn(tx, id);
    });
  }

  publish(access: AccessContext, id: string, version: number) {
    return this.transition(access, id, version, 'draft', 'published');
  }

  close(access: AccessContext, id: string, version: number) {
    return this.transition(access, id, version, 'published', 'closed');
  }

  /** Everyone on the class roll, with their work (if any). */
  submissions(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.viewIn(tx, id);
      if (!this.canView(access, a)) throw notFound('Assignment');
      const { rows } = await tx.query(
        `select e.id as "enrolmentId", e.enrolment_no as "enrolmentNo",
                concat_ws(' ', st.first_name, st.middle_name, st.last_name) as "studentName",
                z.id as "submissionId", z.version, z.body, z.attempt, z.submitted_at as "submittedAt", z.is_late as "isLate", z.status,
                z.marks::text as marks, z.penalty_percent::text as "penaltyPercent", z.final_marks::text as "finalMarks", z.feedback,
                gu.display_name as "gradedBy", z.graded_at as "gradedAt", z.returned_at as "returnedAt",
                coalesce((select json_agg(json_build_object('id', f.id, 'name', f.original_name, 'kind', f.kind, 'sizeBytes', f.size_bytes) order by sf.position)
                            from asg.submission_files sf join files.objects f on f.id = sf.file_id where sf.submission_id = z.id), '[]') as files
           from asg.assignments x
           join tt.teaching_assignments ta on ta.id = x.teaching_assignment_id
           join stu.enrolments e on e.batch_id = ta.batch_id and (ta.division_id is null or e.division_id = ta.division_id)
           join stu.students st on st.id = e.student_id
           left join asg.submissions z on z.assignment_id = x.id and z.enrolment_id = e.id
           left join iam.users gu on gu.id = z.graded_by
          where x.id = $1 and ((e.status in ('admitted', 'active') and acad.takes(e.id, ta.subject_id)) or z.id is not null)
          order by e.enrolment_no`,
        [id],
      );
      return { data: rows };
    });
  }

  grade(access: AccessContext, id: string, submissionId: string, version: number, input: { marks: string; feedback: string | null }) {
    return this.db.tx(access, async (tx) => {
      await this.managed(tx, access, id);
      const { rows } = await tx.query(
        `update asg.submissions set marks = $4::numeric, feedback = $5, status = case when status = 'submitted' then 'graded' else status end
          where id = $1 and assignment_id = $2 and version = $3
          returning id, version, status, marks::text as marks, penalty_percent::text as "penaltyPercent", final_marks::text as "finalMarks", feedback`,
        [submissionId, id, version, input.marks, input.feedback],
      );
      if (rows[0]) return rows[0];
      const exists = await tx.query('select 1 from asg.submissions where id = $1 and assignment_id = $2', [submissionId, id]);
      if (!exists.rows[0]) throw notFound('Submission');
      throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
    });
  }

  /** Makes marked work visible to the students: all marked work, or the listed submissions. */
  returnMarked(access: AccessContext, id: string, submissionIds: string[] | undefined) {
    return this.db.tx(access, async (tx) => {
      await this.managed(tx, access, id);
      const { rows } = await tx.query(
        `update asg.submissions set status = 'returned'
          where assignment_id = $1 and status = 'graded' and ($2::uuid[] is null or id = any ($2::uuid[])) returning id`,
        [id, submissionIds ?? null],
      );
      return { returned: rows.length };
    });
  }

  file(access: AccessContext, id: string, submissionId: string, fileId: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.viewIn(tx, id);
      if (!this.canView(access, a)) throw notFound('Assignment');
      const { rows } = await tx.query(
        `select f.storage_key as "key", f.media_type as "mediaType", f.original_name as "name", f.size_bytes as "sizeBytes"
           from asg.submission_files sf join asg.submissions z on z.id = sf.submission_id join files.objects f on f.id = sf.file_id
          where sf.file_id = $1 and z.id = $2 and z.assignment_id = $3`,
        [fileId, submissionId, id],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  // ------------------------------------------------------------ files from the teacher

  /** Attaches a file (a question sheet, a data set) to the assignment; checked by its contents. */
  async attach(access: AccessContext, id: string, content: unknown, rawName: string | undefined) {
    const f = this.checked(content, rawName);
    const key = await this.store.put(f.content);
    try {
      return await this.db.tx(access, async (tx) => {
        await this.managed(tx, access, id);
        const fileId = (
          await tx.query('select asg.attach($1, $2, $3, $4, $5, $6, $7) as id', [id, f.name, f.kind, f.mediaType, f.content.length, f.sha, key])
        ).rows[0].id as string;
        return { id: fileId, name: f.name, kind: f.kind, sizeBytes: f.content.length, sha256: f.sha };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  detach(access: AccessContext, id: string, fileId: string) {
    return this.db.tx(access, async (tx) => {
      await this.managed(tx, access, id);
      await tx.query('select asg.detach($1, $2)', [id, fileId]);
      return this.viewIn(tx, id);
    });
  }

  attachment(access: AccessContext, id: string, fileId: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.viewIn(tx, id);
      if (!this.canView(access, a)) throw notFound('Assignment');
      const { rows } = await tx.query(
        `select f.storage_key as "key", f.media_type as "mediaType", f.original_name as "name", f.size_bytes as "sizeBytes"
           from asg.assignment_files af join files.objects f on f.id = af.file_id where af.assignment_id = $1 and af.file_id = $2`,
        [id, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  myAttachment(access: AccessContext, enrolmentId: string, assignmentId: string, fileId: string) {
    return this.mine(access, 'Assignment', async (tx) => {
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name", size_bytes as "sizeBytes" from portal.my_assignment_file($1, $2, $3)`,
        [enrolmentId, assignmentId, fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  private checked(content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found) throw unprocessable('Unknown file type', [{ path: 'file', message: 'this is not a PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip file' }]);
    return { content, kind: found.kind, mediaType: found.mediaType, name: cleanName(rawName, found.kind), sha: createHash('sha256').update(content).digest('hex') };
  }

  // ------------------------------------------------------------ the student's own work

  myList(access: AccessContext, enrolmentId: string) {
    return this.mine(access, 'Enrolment', async (tx) => {
      const { rows } = await tx.query(
        `select assignment_id as id, title, subject_code as "subjectCode", subject_name as "subjectName", teacher_name as "teacherName",
                opens_at as "opensAt", due_at as "dueAt", late_until as "lateUntil", max_marks as "maxMarks", status,
                submission_status as "submissionStatus", submitted_at as "submittedAt", is_late as "isLate", final_marks as "finalMarks"
           from portal.my_assignments($1)`,
        [enrolmentId],
      );
      return { data: rows };
    });
  }

  myOne(access: AccessContext, enrolmentId: string, assignmentId: string) {
    return this.mine(access, 'Assignment', async (tx) => {
      const a = (await tx.query('select portal.my_assignment($1, $2) as a', [enrolmentId, assignmentId])).rows[0].a;
      const attachments = (await tx.query('select portal.my_assignment_files($1, $2) as f', [enrolmentId, assignmentId])).rows[0].f;
      return { ...a, attachments };
    });
  }

  async upload(access: AccessContext, enrolmentId: string, assignmentId: string, content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    const found = detect(content);
    if (!found) throw unprocessable('Unknown file type', [{ path: 'file', message: 'this is not a PDF, Word, Excel, PowerPoint, OpenDocument text, PNG, JPEG, plain text or zip file' }]);
    const name = cleanName(rawName, found.kind);
    const sha = createHash('sha256').update(content).digest('hex');
    const key = await this.store.put(content);
    try {
      return await this.mine(access, 'Assignment', async (tx) => {
        const id = (
          await tx.query('select portal.add_file($1, $2, $3, $4, $5, $6, $7, $8) as id', [
            enrolmentId, assignmentId, name, found.kind, found.mediaType, content.length, sha, key,
          ])
        ).rows[0].id as string;
        return { id, name, kind: found.kind, sizeBytes: content.length, sha256: sha };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  handIn(access: AccessContext, enrolmentId: string, assignmentId: string, input: { body: string; fileIds: string[] }) {
    return this.mine(access, 'Assignment', async (tx) => {
      await tx.query('select portal.hand_in($1, $2, $3, $4::uuid[])', [enrolmentId, assignmentId, input.body, input.fileIds]);
      return (await tx.query('select portal.my_assignment($1, $2) as a', [enrolmentId, assignmentId])).rows[0].a;
    });
  }

  myFile(access: AccessContext, fileId: string) {
    return this.db.tx(access, async (tx) => {
      const { rows } = await tx.query(
        `select storage_key as "key", media_type as "mediaType", original_name as "name", size_bytes as "sizeBytes" from portal.my_file($1)`,
        [fileId],
      );
      if (!rows[0]) throw notFound('File');
      return { ...rows[0], content: await this.store.read(rows[0].key) };
    });
  }

  // ------------------------------------------------------------ helpers

  private canView(access: AccessContext, r: Record<string, unknown>) {
    const t = targetOf(r as Row);
    return access.has('asg.assignment.view', t) || this.canManage(access, r);
  }

  /** manage_any in scope, or manage_own as the class's teacher. */
  private canManage(access: AccessContext, r: Record<string, unknown>) {
    const t = targetOf(r as Row);
    return access.has('asg.assignment.manage_any', t) || (access.has('asg.assignment.manage_own', t) && r.facultyUserId === access.user.id);
  }

  private async managed(tx: Tx, access: AccessContext, id: string) {
    const a = await this.viewIn(tx, id);
    if (!this.canView(access, a)) throw notFound('Assignment');
    if (!this.canManage(access, a)) throw forbidden('Only the class teacher or an administrator can change this assignment');
    access.assert(access.has('asg.assignment.manage_any', targetOf(a)) ? 'asg.assignment.manage_any' : 'asg.assignment.manage_own', targetOf(a));
    return a;
  }

  private async transition(access: AccessContext, id: string, version: number, from: string, to: string) {
    return this.db.tx(access, async (tx) => {
      const a = await this.managed(tx, access, id);
      if (a.status !== from) throw new Problem(409, 'conflict', 'Conflict', `the assignment is ${a.status}`);
      await this.setIn(tx, id, version, {}, to);
      return this.viewIn(tx, id);
    });
  }

  private async setIn(tx: Tx, id: string, version: number, input: S.AssignmentUpdate, status?: string) {
    const entries = Object.entries(input).filter(([, v]) => v !== undefined);
    const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 3}${k === 'maxMarks' || k === 'latePenaltyPercent' ? '::numeric' : ''}`);
    const params: unknown[] = [id, version, ...entries.map(([, v]) => v)];
    if (status) {
      params.push(status);
      sets.push(`status = $${params.length}::asg.assignment_status`);
    }
    if (!sets.length) return;
    const { rowCount } = await tx.query(`update asg.assignments set ${sets.join(', ')} where id = $1 and version = $2`, params);
    if (!rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
  }

  private checkFiles(input: { maxFiles: number; fileKinds: string[]; allowText: boolean }) {
    if (input.maxFiles === 0 && input.fileKinds.length) input.fileKinds = [];
  }

  private async viewIn(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${VIEW} where x.id = $1`, [id]);
    if (!rows[0]) throw notFound('Assignment');
    return rows[0] as Row;
  }

  /** Runs a portal call; a record that is not the caller's reads as not found. */
  private mine<T>(access: AccessContext, what: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('file') ? 'File' : what);
        throw e;
      }
    });
  }
}
