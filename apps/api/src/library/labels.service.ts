import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { copyLabelsPdf, type CopyLabel } from './label-pdf';

export const MAX_LABELS = 480;

/** Which copies to label: the given ones, a title's, or those added on a day; all from one institution. */
export const labelQuery = z
  .object({
    institutionId: uuid,
    ids: z
      .string()
      .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
      .pipe(z.array(uuid).min(1).max(MAX_LABELS))
      .optional(),
    titleId: uuid.optional(),
    addedOn: z.iso.date().optional(),
    skip: z.coerce.number().int().min(0).max(23).default(0),
  })
  .refine((q) => [q.ids, q.titleId, q.addedOn].filter((v) => v !== undefined).length === 1, 'give exactly one of ids, titleId or addedOn');

/** Printable barcode labels for library copies. */
@Injectable()
export class LibraryLabelsService {
  constructor(private readonly db: DbService) {}

  labels(access: AccessContext, q: z.infer<typeof labelQuery>) {
    return this.db.tx(access, async (tx) => {
      const inst = (await tx.query('select group_id as "groupId", id as "institutionId", name from org.institutions where id = $1', [q.institutionId])).rows[0];
      if (!inst || !access.has('lib.catalogue.manage', { groupId: inst.groupId, institutionId: inst.institutionId })) throw notFound('Institution');
      // Lost and withdrawn copies are off the shelf and get no new label, unless asked for by id.
      const where = q.ids
        ? 'c.id = any($2::uuid[])'
        : q.titleId
          ? "c.title_id = $2 and c.status not in ('lost', 'withdrawn')"
          : "(c.created_at at time zone coalesce(i.timezone, 'Asia/Kolkata'))::date = $2::date and c.status not in ('lost', 'withdrawn')";
      const rows = (
        await tx.query(
          `select c.accession_no as "accessionNo", t.title, t.call_number as "callNumber", i.name as institution
             from lib.copies c join lib.titles t on t.id = c.title_id join org.institutions i on i.id = c.institution_id
            where c.institution_id = $1 and ${where}
            order by c.accession_no limit ${MAX_LABELS + 1}`,
          [q.institutionId, q.ids ?? q.titleId ?? q.addedOn],
        )
      ).rows as CopyLabel[];
      if (q.ids && rows.length !== new Set(q.ids).size) throw notFound('Copy');
      if (!rows.length) throw notFound('Copy');
      if (rows.length > MAX_LABELS) throw new Problem(422, 'validation', 'Validation failed', `at most ${MAX_LABELS} labels at a time`);
      await tx.query(`select ops.log_event('lib.labels_printed', 'org.institutions', $1, $2::jsonb)`, [
        q.institutionId,
        JSON.stringify({ count: rows.length, titleId: q.titleId ?? null, addedOn: q.addedOn ?? null }),
      ]);
      return { filename: `library-labels${q.addedOn ? `-${q.addedOn}` : ''}.pdf`, content: copyLabelsPdf(rows, q.skip) };
    });
  }
}
