import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { uuid } from '../common/validation';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';

/** Scans and photos: PDF, PNG or JPEG, up to this size. */
const MAX_BYTES = 5 * 1024 * 1024;
const KINDS = ['pdf', 'png', 'jpg'];

export const typeCreate = z.strictObject({
  institutionId: uuid,
  code: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'lower-case letters, digits and _'),
  label: z.string().trim().min(2).max(100),
  required: z.boolean().default(false),
  studentUpload: z.boolean().default(true),
});
export const typePatch = z.strictObject({
  label: z.string().trim().min(2).max(100).optional(),
  required: z.boolean().optional(),
  studentUpload: z.boolean().optional(),
  active: z.boolean().optional(),
});
export const institutionQuery = z.object({ institutionId: uuid });
export const uploadQuery = z.object({ typeId: uuid });
export const rejectPost = z.strictObject({ note: z.string().trim().min(3).max(500) });

const TYPE_COLS = `id, version, institution_id as "institutionId", code, label, required, student_upload as "studentUpload", active`;

/** Documents on student records: the types each institution keeps, office uploads and verification, and the student's own uploads. */
@Injectable()
export class StudentDocumentsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ document types

  listTypes(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      access.assert('stu.student.view', t);
      return { data: (await tx.query(`select ${TYPE_COLS} from stu.document_types where institution_id = $1 order by active desc, label`, [institutionId])).rows };
    });
  }

  createType(access: AccessContext, input: z.infer<typeof typeCreate>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, input.institutionId);
      access.assert('stu.document.manage', t);
      try {
        const { rows } = await tx.query(
          `insert into stu.document_types (group_id, institution_id, code, label, required, student_upload, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $7) returning ${TYPE_COLS}`,
          [t.groupId, t.institutionId, input.code, input.label, input.required, input.studentUpload, access.user.id],
        );
        return rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw conflict(`This institution already keeps a document with the code ${input.code}`);
        throw e;
      }
    });
  }

  updateType(access: AccessContext, id: string, version: number, input: z.infer<typeof typePatch>) {
    return this.db.tx(access, async (tx) => {
      const cur = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from stu.document_types where id = $1', [id])).rows[0] as Target | undefined;
      if (!cur) throw notFound('Document type');
      access.assert('stu.document.manage', cur);
      const cols: Record<string, string> = { label: 'label', required: 'required', studentUpload: 'student_upload', active: 'active' };
      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      const sets = [...entries.map(([k], i) => `${cols[k]} = $${i + 3}`), `updated_by = app.current_user_id()`];
      const { rows } = await tx.query(`update stu.document_types set ${sets.join(', ')} where id = $1 and version = $2 returning ${TYPE_COLS}`, [
        id, version, ...entries.map(([, v]) => v),
      ]);
      if (!rows[0]) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return rows[0];
    });
  }

  // ------------------------------------------------------------ the office

  /** The student's documents at each institution where the user may see them. */
  list(access: AccessContext, studentId: string) {
    return this.db.tx(access, (tx) => this.listIn(tx, access, studentId));
  }

  async upload(access: AccessContext, studentId: string, typeId: string, content: unknown, rawName: string | undefined) {
    const f = this.check(content, rawName);
    const key = await this.store.put(f.content);
    try {
      return await this.db.tx(access, async (tx) => {
        const t = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from stu.document_types where id = $1', [typeId])).rows[0] as Target | undefined;
        if (!t || !access.has('stu.document.view', t)) throw notFound('Document type');
        access.assert('stu.document.manage', t);
        await this.assertEnrolled(tx, studentId, t.institutionId!);
        await tx.query(
          `insert into stu.student_documents (group_id, institution_id, student_id, type_id, original_name, kind, media_type, size_bytes, sha256, storage_key,
                                              uploaded_via, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'office', $11, $11)`,
          [t.groupId, t.institutionId, studentId, typeId, f.name, f.kind, f.mediaType, f.size, f.sha, key, access.user.id],
        );
        return this.listIn(tx, access, studentId);
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  file(access: AccessContext, documentId: string) {
    return this.db.tx(access, async (tx) => {
      const d = await this.document(tx, access, documentId, 'stu.document.view');
      return { name: d.original_name as string, mediaType: d.media_type as string, content: await this.store.read(d.storage_key) };
    });
  }

  decide(access: AccessContext, documentId: string, version: number, decision: 'accepted' | 'rejected', note: string | null) {
    return this.db.tx(access, async (tx) => {
      const d = await this.document(tx, access, documentId, 'stu.document.manage');
      if (d.status !== 'uploaded') throw conflict(`This document is ${d.status === 'replaced' ? 'replaced by a newer upload' : d.status === 'accepted' ? 'already verified' : 'already turned down'}`);
      const u = await tx.query('update stu.student_documents set status = $3, note = $4, updated_by = app.current_user_id() where id = $1 and version = $2', [
        documentId, version, decision, note,
      ]);
      if (!u.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return this.listIn(tx, access, d.student_id);
    });
  }

  /** Students with a live enrolment who are missing a required document, or whose file is waiting or turned down. */
  pending(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      access.assert('stu.document.view', t);
      const { rows } = await tx.query(
        `select s.id as "studentId", s.student_no as "studentNo", concat_ws(' ', s.first_name, s.middle_name, s.last_name) as name,
                (select string_agg(e.enrolment_no::text, ', ') from stu.enrolments e where e.student_id = s.id and e.institution_id = $1
                    and e.status in ('admitted', 'active', 'detained')) as "enrolmentNo",
                coalesce(jsonb_agg(jsonb_build_object('label', ty.label, 'status', coalesce(d.status::text, 'missing')) order by ty.label)
                  filter (where d.id is null and ty.required or d.status in ('uploaded', 'rejected')), '[]') as documents
           from stu.students s
           join stu.document_types ty on ty.institution_id = $1 and ty.active
           left join stu.student_documents d on d.student_id = s.id and d.type_id = ty.id and d.status <> 'replaced'
          where exists (select 1 from stu.enrolments e where e.student_id = s.id and e.institution_id = $1 and e.status in ('admitted', 'active', 'detained'))
          group by s.id
         having count(*) filter (where d.id is null and ty.required or d.status in ('uploaded', 'rejected')) > 0
          order by s.student_no`,
        [institutionId],
      );
      return { data: rows };
    });
  }

  // ------------------------------------------------------------ the student

  mine(access: AccessContext, enrolmentId: string) {
    return this.portal(access, async (tx) => ({ data: (await tx.query('select portal.my_documents($1) as x', [enrolmentId])).rows[0].x }));
  }

  async uploadMine(access: AccessContext, enrolmentId: string, typeId: string, content: unknown, rawName: string | undefined) {
    const f = this.check(content, rawName);
    const key = await this.store.put(f.content);
    try {
      return await this.portal(access, async (tx) => {
        await tx.query('select portal.add_document($1, $2, $3, $4, $5, $6, $7, $8)', [enrolmentId, typeId, f.name, f.kind, f.mediaType, f.size, f.sha, key]);
        return { data: (await tx.query('select portal.my_documents($1) as x', [enrolmentId])).rows[0].x };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  myFile(access: AccessContext, enrolmentId: string, documentId: string) {
    return this.portal(access, async (tx) => {
      const r = (await tx.query('select storage_key as key, media_type as "mediaType", original_name as name from portal.document_file($1, $2)', [enrolmentId, documentId])).rows[0];
      if (!r) throw notFound('Document');
      return { name: r.name as string, mediaType: r.mediaType as string, content: await this.store.read(r.key) };
    });
  }

  // ------------------------------------------------------------ helpers

  private async listIn(tx: Tx, access: AccessContext, studentId: string) {
    const { rows } = await tx.query(
      `select distinct e.group_id as "groupId", e.institution_id as "institutionId", i.name as "institutionName"
         from stu.enrolments e join org.institutions i on i.id = e.institution_id where e.student_id = $1 order by i.name`,
      [studentId],
    );
    const places = (rows as (Target & { institutionName: string })[]).filter((r) => access.has('stu.document.view', r));
    if (!places.length) throw notFound('Student');
    const data = [];
    for (const p of places) {
      data.push({
        institutionId: p.institutionId,
        institutionName: p.institutionName,
        canManage: access.has('stu.document.manage', p),
        documents: (await tx.query('select stu.documents_json($1, $2) as x', [studentId, p.institutionId])).rows[0].x,
      });
    }
    return { data };
  }

  private async document(tx: Tx, access: AccessContext, id: string, permission: string) {
    const d = (await tx.query('select * from stu.student_documents where id = $1', [id])).rows[0];
    const t = d && { groupId: d.group_id as string, institutionId: d.institution_id as string };
    if (!d || !access.has('stu.document.view', t)) throw notFound('Document');
    access.assert(permission, t);
    return d;
  }

  private async assertEnrolled(tx: Tx, studentId: string, institutionId: string) {
    const { rows } = await tx.query('select 1 from stu.enrolments where student_id = $1 and institution_id = $2 limit 1', [studentId, institutionId]);
    if (!rows[0]) throw notFound('Student');
  }

  private async institution(tx: Tx, id: string): Promise<Target> {
    const r = (await tx.query('select group_id as "groupId", id as "institutionId" from org.institutions where id = $1', [id])).rows[0];
    if (!r) throw notFound('Institution');
    return r as Target;
  }

  private check(content: unknown, rawName: string | undefined) {
    if (!Buffer.isBuffer(content) || content.length === 0) throw unprocessable('No file', [{ path: 'file', message: 'send the file contents as the request body' }]);
    if (content.length > MAX_BYTES) throw unprocessable('File too large', [{ path: 'file', message: 'a document can be at most 5 MB' }]);
    const found = detect(content);
    if (!found || !KINDS.includes(found.kind)) throw unprocessable('Unknown file type', [{ path: 'file', message: 'send a PDF, PNG or JPEG file' }]);
    return {
      content, kind: found.kind, mediaType: found.mediaType, name: cleanName(rawName, found.kind), size: content.length,
      sha: createHash('sha256').update(content).digest('hex'),
    };
  }

  private portal<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(msg.startsWith('enrolment') ? 'Enrolment' : 'Document type');
        throw e;
      }
    });
  }
}
