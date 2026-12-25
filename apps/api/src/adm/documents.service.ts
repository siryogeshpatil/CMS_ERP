import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { sha256 } from '../auth/crypto';
import { DbService, type Tx } from '../common/db.service';
import { conflict, notFound, Problem, unprocessable } from '../common/problem';
import { cleanName, detect } from '../files/detect';
import { FileStore } from '../files/file-store';
import { targetOf } from '../acad/acad.service';

export const rejectPost = z.strictObject({ note: z.string().trim().min(3).max(500) });
export const codeParam = z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'a document code');
/** Applicants send scans and photos: PDF, PNG or JPEG, up to this size. */
const MAX_BYTES = 5 * 1024 * 1024;
const KINDS = ['pdf', 'png', 'jpg'];

/** Applicants' documents (ADM): uploaded with the tracking link or by the office, accepted or turned down by the office. */
@Injectable()
export class AdmissionDocumentsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
  ) {}

  // ------------------------------------------------------------ the applicant (number and tracking token)

  async publicList(no: string, token: string) {
    return this.db.authTx(async (tx) => this.publicCall(() => tx.query('select adm.public_documents($1, $2) as x', [no, sha256(token)])).then((r) => r.rows[0].x));
  }

  async publicUpload(no: string, token: string, code: string, content: unknown, rawName: string | undefined) {
    const f = this.check(content, rawName);
    const key = await this.store.put(f.content);
    try {
      return await this.db.authTx(async (tx) => {
        await this.publicCall(() =>
          tx.query('select adm.public_add_document($1, $2, $3, $4, $5, $6, $7, $8, $9)', [no, sha256(token), code, f.name, f.kind, f.mediaType, f.size, f.sha, key]),
        );
        return (await tx.query('select adm.public_documents($1, $2) as x', [no, sha256(token)])).rows[0].x;
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  async publicFile(no: string, token: string, id: string) {
    const { rows } = await this.db.authTx((tx) =>
      tx.query('select storage_key as key, media_type as "mediaType", original_name as name from adm.public_document_file($1, $2, $3)', [no, sha256(token), id]),
    );
    if (!rows[0]) throw notFound('Document');
    return { ...rows[0], content: await this.store.read(rows[0].key) };
  }

  // ------------------------------------------------------------ the admissions office

  list(access: AccessContext, applicationId: string) {
    return this.db.tx(access, async (tx) => {
      await this.application(tx, access, applicationId, 'adm.application.view');
      return { data: (await tx.query('select adm.documents_json($1) as x', [applicationId])).rows[0].x, versions: await this.versions(tx, applicationId) };
    });
  }

  async upload(access: AccessContext, applicationId: string, code: string, content: unknown, rawName: string | undefined) {
    const f = this.check(content, rawName);
    const key = await this.store.put(f.content);
    try {
      return await this.db.tx(access, async (tx) => {
        const a = await this.application(tx, access, applicationId, 'adm.application.manage');
        await tx.query(
          `insert into adm.application_documents (group_id, institution_id, application_id, code, original_name, kind, media_type, size_bytes, sha256, storage_key,
                                                  uploaded_via, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'office', $11, $11)`,
          [a.groupId, a.institutionId, applicationId, code, f.name, f.kind, f.mediaType, f.size, f.sha, key, access.user.id],
        );
        return { data: (await tx.query('select adm.documents_json($1) as x', [applicationId])).rows[0].x, versions: await this.versions(tx, applicationId) };
      });
    } catch (e) {
      await this.store.discard(key);
      throw e;
    }
  }

  file(access: AccessContext, documentId: string) {
    return this.db.tx(access, async (tx) => {
      const d = await this.document(tx, documentId);
      await this.application(tx, access, d.application_id, 'adm.application.view');
      return { name: d.original_name as string, mediaType: d.media_type as string, content: await this.store.read(d.storage_key) };
    });
  }

  decide(access: AccessContext, documentId: string, version: number, decision: 'accepted' | 'rejected', note: string | null) {
    return this.db.tx(access, async (tx) => {
      const d = await this.document(tx, documentId);
      await this.application(tx, access, d.application_id, 'adm.application.manage');
      if (d.status !== 'uploaded') throw conflict(`This document is ${d.status === 'replaced' ? 'replaced by a newer upload' : `already ${d.status}`}`);
      const u = await tx.query('update adm.application_documents set status = $3, note = $4, updated_by = app.current_user_id() where id = $1 and version = $2', [
        documentId, version, decision, note,
      ]);
      if (!u.rowCount) throw new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
      return { data: (await tx.query('select adm.documents_json($1) as x', [d.application_id])).rows[0].x, versions: await this.versions(tx, d.application_id) };
    });
  }

  // ------------------------------------------------------------ helpers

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

  private async publicCall<T>(fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      if ((e as { code?: string }).code === 'P0002') throw notFound('Application');
      throw e;
    }
  }

  /** Each live document's id and version, for accepting or turning it down. */
  private async versions(tx: Tx, applicationId: string) {
    const { rows } = await tx.query(`select id, version from adm.application_documents where application_id = $1 and status <> 'replaced'`, [applicationId]);
    return Object.fromEntries(rows.map((r) => [r.id, r.version]));
  }

  private async document(tx: Tx, id: string) {
    const d = (await tx.query('select * from adm.application_documents where id = $1', [id])).rows[0];
    if (!d) throw notFound('Document');
    return d;
  }

  private async application(tx: Tx, access: AccessContext, id: string, permission: string) {
    const a = (
      await tx.query(
        `select a.id, a.group_id as "groupId", a.institution_id as "institutionId", p.department_id as "departmentId"
           from adm.applications a join adm.cycles c on c.id = a.cycle_id join acad.programme_versions v on v.id = c.programme_version_id
           join acad.programmes p on p.id = v.programme_id where a.id = $1`,
        [id],
      )
    ).rows[0];
    if (!a || !access.has('adm.application.view', targetOf(a))) throw notFound('Application');
    access.assert(permission, targetOf(a));
    return a as { groupId: string; institutionId: string };
  }
}
