import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { forbidden, notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import type * as S from './questions.schemas';
import { mostSimilar } from './similarity';

type Row = Record<string, unknown> & { id: string; version: number };

const VIEW = `
  select q.id, q.version, q.subject_id as "subjectId", s.code as "subjectCode", s.name as "subjectName", q.unit_id as "unitId",
         u.seq_no as "unitNo", u.title as "unitTitle", q.topic_id as "topicId", q.type, q.body, q.options, q.answer,
         q.marks::float8 as marks, q.negative_marks::float8 as "negativeMarks", q.difficulty, q.bloom_level as "bloomLevel",
         q.co_ids as "coIds", coalesce((select array_agg(o.code order by o.code) from acad.course_outcomes o where o.id = any (q.co_ids)), '{}') as "coCodes",
         q.explanation, q.image_file_id as "imageId", q.image_alt as "imageAlt", q.status, q.approved_at as "approvedAt", au.display_name as "approvedBy", q.root_id as "rootId",
         q.version_no as "versionNo", q.supersedes_id as "supersedesId", q.created_at as "createdAt", cu.display_name as "createdBy",
         exists (select 1 from onl.attempt_questions aq where aq.question_id = q.id) as used,
         q.group_id as "groupId", q.institution_id as "institutionId", s.department_id as "departmentId"
    from qbk.questions q
    join acad.subjects s on s.id = q.subject_id
    left join acad.syllabus_units u on u.id = q.unit_id
    left join iam.users au on au.id = q.approved_by
    left join iam.users cu on cu.id = q.created_by`;

const COLUMNS: Record<string, string> = {
  unitId: 'unit_id', topicId: 'topic_id', type: 'type', body: 'body', options: 'options', answer: 'answer', marks: 'marks',
  negativeMarks: 'negative_marks', difficulty: 'difficulty', bloomLevel: 'bloom_level', coIds: 'co_ids', explanation: 'explanation',
  imageAlt: 'image_alt',
};
const CASTS: Record<string, string> = {
  options: '::jsonb', answer: '::jsonb', marks: '::numeric', negativeMarks: '::numeric', type: '::qbk.question_type',
  difficulty: '::qbk.difficulty', bloomLevel: '::acad.bloom_level', coIds: '::uuid[]',
};
const encode = (k: string, v: unknown) => (k === 'options' || k === 'answer' ? (v === null ? null : JSON.stringify(v)) : k === 'marks' || k === 'negativeMarks' ? String(v) : v);

const targetOf = (r: Record<string, unknown>): Target => ({
  groupId: r.groupId as string, institutionId: r.institutionId as string, departmentId: (r.departmentId as string) ?? null,
});

/** QBK-01 to QBK-03: the question bank, by subject, with approval and versions. */
@Injectable()
export class QuestionsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  list(access: AccessContext, q: { subjectId?: string; status?: string; type?: string; difficulty?: string; unitId?: string; marks?: number; q?: string; limit: number; cursor?: string }) {
    return this.db.tx(access, async (tx) => {
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        if (v === undefined || v === '') return;
        params.push(v);
        where.push(sql.replaceAll('?', `$${params.length}`));
      };
      add('q.subject_id = ?', q.subjectId);
      add('q.status = ?::qbk.question_status', q.status);
      add('q.type = ?::qbk.question_type', q.type);
      add('q.difficulty = ?::qbk.difficulty', q.difficulty);
      add('q.unit_id = ?', q.unitId);
      add('q.marks = ?::numeric', q.marks === undefined ? undefined : String(q.marks));
      add(`q.body ilike '%' || ? || '%'`, q.q?.replace(/[\\%_]/g, (c) => `\\${c}`));
      add('q.id > ?', q.cursor);
      params.push(q.limit + 1);
      const { rows } = await tx.query(`${VIEW} ${where.length ? `where ${where.join(' and ')}` : ''} order by q.id limit $${params.length}`, params);
      const page = rows.slice(0, q.limit) as Row[];
      return {
        data: page.filter((r) => this.canView(access, r)),
        nextCursor: rows.length > q.limit ? Buffer.from(page[page.length - 1].id).toString('base64url') : null,
      };
    });
  }

  /**
   * Questions in the subject's bank (not retired) whose text is nearly the same as the given one, so a
   * teacher sees a likely duplicate before saving. Exact duplicates are refused when saving anyway.
   */
  similar(access: AccessContext, q: S.SimilarQuery) {
    return this.db.tx(access, async (tx) => {
      const subject = await this.subject(tx, q.subjectId);
      if (!this.canView(access, subject) && !(await this.canManage(tx, access, subject))) throw notFound('Subject');
      const root = q.excludeId ? (await tx.query('select root_id from qbk.questions where id = $1 and subject_id = $2', [q.excludeId, q.subjectId])).rows[0]?.root_id : null;
      const { rows } = await tx.query(
        `select q.id, q.body, q.type::text as type, q.status::text as status, q.version_no as "versionNo"
           from qbk.questions q where q.subject_id = $1 and q.status <> 'retired' and ($2::uuid is null or q.root_id <> $2) and ($3::uuid is null or q.id <> $3)`,
        [q.subjectId, root ?? null, q.excludeId ?? null],
      );
      return { data: mostSimilar(q.body, rows as { id: string; body: string; type: string; status: string; versionNo: number }[]) };
    });
  }

  get(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const q = await this.viewIn(tx, id);
      if (!this.canView(access, q) && !(await this.canManage(tx, access, q))) throw notFound('Question');
      const versions = (
        await tx.query(
          `select id, version_no as "versionNo", status, created_at as "createdAt" from qbk.questions where root_id = $1 order by version_no`,
          [q.rootId],
        )
      ).rows;
      return { ...q, versions, canManage: await this.canManage(tx, access, q), canApprove: access.has('qbk.question.approve', targetOf(q)) };
    });
  }

  create(access: AccessContext, input: S.QuestionCreate) {
    return this.db.tx(access, async (tx) => {
      const subject = await this.subject(tx, input.subjectId);
      if (!(await this.canManage(tx, access, subject))) {
        if (!this.canView(access, subject) && !access.has('qbk.question.manage_own', targetOf(subject))) throw notFound('Subject');
        throw forbidden('You can write questions only for subjects you teach');
      }
      const id = await this.insert(tx, access, { ...input, groupId: String(subject.groupId), institutionId: String(subject.institutionId) });
      return this.viewIn(tx, id);
    });
  }

  /** Adds many questions to one subject at once (an import); `after` runs in the same transaction. */
  createMany(access: AccessContext, subjectId: string, items: S.QuestionContent[], after?: (tx: Tx, ids: string[]) => Promise<void>) {
    return this.db.tx(access, async (tx) => {
      const subject = await this.subject(tx, subjectId);
      if (!(await this.canManage(tx, access, subject))) throw forbidden('You can write questions only for subjects you teach');
      const ids: string[] = [];
      for (const item of items) {
        ids.push(await this.insert(tx, access, { ...item, subjectId, groupId: String(subject.groupId), institutionId: String(subject.institutionId) }));
      }
      if (after) await after(tx, ids);
      return ids;
    });
  }

  update(access: AccessContext, id: string, version: number, input: S.QuestionContent) {
    return this.db.tx(access, async (tx) => {
      const q = await this.managed(tx, access, id);
      if (q.status === 'retired') throw new Problem(409, 'conflict', 'Conflict', 'A retired question cannot change');
      const entries = Object.entries(input).filter(([k]) => k in COLUMNS);
      const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 3}${CASTS[k] ?? ''}`);
      const { rowCount } = await tx.query(`update qbk.questions set ${sets.join(', ')} where id = $1 and version = $2`, [
        id, version, ...entries.map(([k, v]) => encode(k, v)),
      ]);
      if (!rowCount) throw precondition();
      return this.viewIn(tx, id);
    });
  }

  /** QBK-03: a used question is never edited; this saves the change as a new version and retires the old one. */
  newVersion(access: AccessContext, id: string, version: number, input: S.QuestionContent) {
    return this.db.tx(access, async (tx) => {
      const q = await this.managed(tx, access, id);
      if (q.status === 'retired') throw new Problem(409, 'conflict', 'Conflict', 'Only the current version can be revised');
      const { rowCount } = await tx.query(`update qbk.questions set status = 'retired' where id = $1 and version = $2`, [id, version]);
      if (!rowCount) throw precondition();
      const newId = await this.insert(tx, access, {
        ...input, subjectId: q.subjectId as string, groupId: q.groupId as string, institutionId: q.institutionId as string,
        rootId: String(q.rootId), versionNo: Number(q.versionNo) + 1, supersedesId: id,
        imageId: (q.imageId as string | null) ?? null, imageAlt: input.imageAlt === undefined ? ((q.imageAlt as string | null) ?? null) : input.imageAlt,
      });
      return this.viewIn(tx, newId);
    });
  }

  /** Puts a picture (PNG or JPEG, checked by its bytes) in the question, replacing any before. */
  async setImage(access: AccessContext, id: string, version: number, content: unknown, rawName: string | undefined, alt: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the picture as the request body' }]);
    const found = detect(content);
    if (!found || (found.kind !== 'png' && found.kind !== 'jpg')) throw unprocessable('Not a picture', [{ path: 'file', message: 'a question\'s image must be a PNG or JPEG picture' }]);
    if (content.length > IMAGE_MAX_BYTES) throw unprocessable('Picture too large', [{ path: 'file', message: 'a question\'s image can be at most 2 MB' }]);
    const description = alt === undefined ? undefined : decodeAlt(alt);
    const key = await this.store.put(content);
    try {
      return await this.db.tx(access, async (tx) => {
        const q = await this.managed(tx, access, id);
        if (q.status === 'retired') throw new Problem(409, 'conflict', 'Conflict', 'A retired question cannot change');
        const fileId = (
          await tx.query('select qbk.store_image($1, $2, $3, $4, $5, $6, $7) as id', [
            id, cleanName(rawName, found.kind), found.kind, found.mediaType, content.length, createHash('sha256').update(content).digest('hex'), key,
          ])
        ).rows[0].id as string;
        const { rowCount } = await tx.query(
          `update qbk.questions set image_file_id = $3, image_alt = case when $5 then $4 else image_alt end where id = $1 and version = $2`,
          [id, version, fileId, description ?? null, description !== undefined],
        );
        if (!rowCount) throw precondition();
        return this.viewIn(tx, id);
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  removeImage(access: AccessContext, id: string, version: number) {
    return this.db.tx(access, async (tx) => {
      const q = await this.managed(tx, access, id);
      if (!q.imageId) throw notFound('Image');
      if (q.status === 'retired') throw new Problem(409, 'conflict', 'Conflict', 'A retired question cannot change');
      const { rowCount } = await tx.query('update qbk.questions set image_file_id = null where id = $1 and version = $2', [id, version]);
      if (!rowCount) throw precondition();
      return this.viewIn(tx, id);
    });
  }

  /** The question's picture, for anyone who can see the question (its teachers, markers and approvers). */
  image(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const q = await this.viewIn(tx, id);
      if (!this.canView(access, q) && !(await this.canManage(tx, access, q))) throw notFound('Question');
      const f = (await tx.query('select storage_key as "key", media_type as "mediaType" from qbk.image_of($1)', [id])).rows[0];
      if (!f) throw notFound('Image');
      return { mediaType: f.mediaType as string, content: await this.store.read(f.key) };
    });
  }

  setStatus(access: AccessContext, id: string, version: number, status: 'approved' | 'retired') {
    return this.db.tx(access, async (tx) => {
      const q = await this.viewIn(tx, id);
      if (!this.canView(access, q)) throw notFound('Question');
      access.assert('qbk.question.approve', targetOf(q));
      if (status === 'approved' && q.status !== 'draft') throw new Problem(409, 'conflict', 'Conflict', `The question is ${q.status}`);
      if (status === 'retired' && q.status === 'retired') throw new Problem(409, 'conflict', 'Conflict', 'The question is already retired');
      const { rowCount } = await tx.query(`update qbk.questions set status = $3::qbk.question_status where id = $1 and version = $2`, [id, version, status]);
      if (!rowCount) throw precondition();
      return this.viewIn(tx, id);
    });
  }

  /** What a question of this subject can point to: syllabus units and topics, and course outcomes. */
  formOptions(access: AccessContext, subjectId: string) {
    return this.db.tx(access, async (tx) => {
      const subject = await this.subject(tx, subjectId);
      if (!this.canView(access, subject) && !(await this.canManage(tx, access, subject))) throw notFound('Subject');
      const units = (
        await tx.query(
          `select u.id, u.seq_no as "seqNo", u.title,
                  coalesce((select json_agg(json_build_object('id', t.id, 'seqNo', t.seq_no, 'title', t.title) order by t.seq_no)
                              from acad.topics t where t.unit_id = u.id), '[]') as topics
             from acad.syllabus_units u where u.subject_id = $1 order by u.seq_no`,
          [subjectId],
        )
      ).rows;
      const outcomes = (
        await tx.query(
          `select o.id, o.code, o.statement, pr.code || ' ' || v.version_label as "programmeLabel"
             from acad.course_outcomes o join acad.programme_versions v on v.id = o.programme_version_id join acad.programmes pr on pr.id = v.programme_id
            where o.subject_id = $1 order by pr.code, v.version_label, o.code`,
          [subjectId],
        )
      ).rows;
      return { units, outcomes, canManage: await this.canManage(tx, access, subject) };
    });
  }

  // ------------------------------------------------------------ helpers

  private async insert(
    tx: Tx,
    access: AccessContext,
    v: S.QuestionCreate & { groupId: string; institutionId: string; rootId?: string; versionNo?: number; supersedesId?: string; imageId?: string | null },
  ) {
    const { rows } = await tx.query(
      `insert into qbk.questions (group_id, institution_id, subject_id, unit_id, topic_id, type, body, options, answer, marks, negative_marks, difficulty,
                                  bloom_level, co_ids, explanation, root_id, version_no, supersedes_id, created_by, updated_by, image_file_id, image_alt)
       values ($1, $2, $3, $4, $5, $6::qbk.question_type, $7, $8::jsonb, $9::jsonb, $10::numeric, $11::numeric, $12::qbk.difficulty,
               $13::acad.bloom_level, $14::uuid[], $15, $16, coalesce($17, 1), $18, $19, $19, $20, $21) returning id`,
      [v.groupId, v.institutionId, v.subjectId, v.unitId, v.topicId, v.type, v.body, JSON.stringify(v.options), v.answer === null ? null : JSON.stringify(v.answer),
       String(v.marks), String(v.negativeMarks), v.difficulty, v.bloomLevel, v.coIds, v.explanation, v.rootId ?? null, v.versionNo ?? null, v.supersedesId ?? null,
       access.user.id, v.imageId ?? null, v.imageAlt ?? null],
    );
    return rows[0].id as string;
  }

  private canView(access: AccessContext, r: Record<string, unknown>) {
    const t = targetOf(r);
    return access.has('qbk.question.view', t) || access.has('qbk.question.manage_any', t);
  }

  /** manage_any in scope, or manage_own for a subject the user teaches (an active class in any term). */
  async canManage(tx: Tx, access: AccessContext, r: Record<string, unknown>) {
    const t = targetOf(r);
    if (access.has('qbk.question.manage_any', t)) return true;
    if (!access.has('qbk.question.manage_own', t)) return false;
    const subjectId = (r.subjectId ?? r.id) as string;
    const { rows } = await tx.query(
      `select 1 from tt.teaching_assignments where subject_id = $1 and faculty_user_id = $2 and status = 'active' limit 1`,
      [subjectId, access.user.id],
    );
    return !!rows[0];
  }

  private async managed(tx: Tx, access: AccessContext, id: string) {
    const q = await this.viewIn(tx, id);
    if (!(await this.canManage(tx, access, q))) {
      if (!this.canView(access, q)) throw notFound('Question');
      throw forbidden('You can change questions only for subjects you teach');
    }
    return q;
  }

  private async subject(tx: Tx, id: string) {
    const { rows } = await tx.query(
      `select id, id as "subjectId", group_id as "groupId", institution_id as "institutionId", department_id as "departmentId" from acad.subjects where id = $1`,
      [id],
    );
    if (!rows[0]) throw notFound('Subject');
    return rows[0] as Row;
  }

  private async viewIn(tx: Tx, id: string): Promise<Row> {
    const { rows } = await tx.query(`${VIEW} where q.id = $1`, [id]);
    if (!rows[0]) throw notFound('Question');
    return rows[0] as Row;
  }
}

const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/** The description arrives in a header, so it is URI-encoded; at most 500 characters. */
function decodeAlt(raw: string): string | null {
  let t = raw;
  try {
    t = decodeURIComponent(raw);
  } catch {
    // kept as sent
  }
  t = t.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (t.length > 500) throw unprocessable('Description too long', [{ path: 'imageAlt', message: 'at most 500 characters' }]);
  return t || null;
}

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
