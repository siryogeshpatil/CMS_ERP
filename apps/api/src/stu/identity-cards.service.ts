import { Inject, Injectable } from '@nestjs/common';
import type { AccessContext, Target } from '../auth/access';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService, type Tx } from '../common/db.service';
import { notFound } from '../common/problem';
import { FileStore } from '../files/file-store';
import { pdfImage } from '../rpt/image';
import { identityCardsPdf, type IdentityCard, studentCard } from './identity-card-pdf';

interface CardRow {
  institution: string;
  name: string;
  enrolmentNo: string;
  programme: string;
  batch: string;
  dateOfBirth: string;
  verifyCode: string;
  photoKey: string | null;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-');

/** Student identity cards: the office prints one student's or a whole batch's; the student downloads their own. */
@Injectable()
export class IdentityCardsService {
  constructor(
    private readonly db: DbService,
    private readonly store: FileStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  forEnrolment(access: AccessContext, enrolmentId: string) {
    return this.db.tx(access, async (tx) => {
      const t = (await tx.query('select group_id as "groupId", institution_id as "institutionId" from stu.enrolments where id = $1', [enrolmentId])).rows[0] as Target | undefined;
      if (!t || !access.has('stu.student.view', t)) throw notFound('Enrolment');
      const rows = (await tx.query('select x from stu.identity_cards(null, $1) x', [enrolmentId])).rows.map((r) => r.x as CardRow & { enrolled: boolean });
      if (!rows[0]?.enrolled) throw notFound('Enrolled student');
      return this.render(tx, rows, enrolmentId, 'stu.enrolments', `identity-card-${safe(rows[0].enrolmentNo)}.pdf`);
    });
  }

  forBatch(access: AccessContext, batchId: string) {
    return this.db.tx(access, async (tx) => {
      const b = (
        await tx.query(
          `select b.code, b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
             from acad.batches b join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
            where b.id = $1`,
          [batchId],
        )
      ).rows[0];
      if (!b || !access.has('stu.student.view', { groupId: b.groupId, institutionId: b.institutionId, departmentId: b.departmentId })) throw notFound('Batch');
      const rows = (await tx.query('select x from stu.identity_cards($1, null) x', [batchId])).rows.map((r) => r.x as CardRow);
      if (!rows.length) throw notFound('Enrolled student');
      return this.render(tx, rows, batchId, 'acad.batches', `identity-cards-${safe(b.code)}.pdf`);
    });
  }

  mine(access: AccessContext, enrolmentId: string) {
    return this.db.tx(access, async (tx) => {
      let row: CardRow;
      try {
        row = (await tx.query('select portal.my_identity_card($1) as x', [enrolmentId])).rows[0].x;
      } catch (e) {
        if ((e as { code?: string }).code === 'P0002') throw notFound('Identity card');
        throw e;
      }
      return this.render(tx, [row], enrolmentId, 'stu.enrolments', `identity-card-${safe(row.enrolmentNo)}.pdf`);
    });
  }

  private async render(tx: Tx, rows: CardRow[], subject: string, table: string, filename: string) {
    const cards: IdentityCard[] = [];
    for (const { photoKey, ...c } of rows) cards.push(studentCard(c, photoKey ? pdfImage(await this.store.read(photoKey)) : null));
    await tx.query(`select ops.log_event('stu.identity_cards_printed', $1, $2, $3::jsonb)`, [table, subject, JSON.stringify({ count: cards.length })]);
    return { filename, content: identityCardsPdf(cards, this.config.WEB_BASE_URL) };
  }
}
