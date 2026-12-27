import { Inject, Injectable } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { targetOf } from '../acad/acad.service';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService } from '../common/db.service';
import { conflict, notFound } from '../common/problem';
import { type GradeCard, gradeCardsPdf } from './grade-card';

export interface PdfOut {
  content: Buffer;
  filename: string;
}
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-|-$/g, '');

/** Grade cards (marksheets) as PDF, from published results only. Every download is audited. */
@Injectable()
export class GradeCardsService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The office: one student's grade card, or the whole batch (one page each). */
  forRun(access: AccessContext, runId: string, enrolmentId?: string): Promise<PdfOut> {
    return this.db.tx(access, async (tx) => {
      const run = (
        await tx.query(
          `select rr.status, rr.batch_id, rr.period_seq, b.code, b.group_id as "groupId", b.institution_id as "institutionId", p.department_id as "departmentId"
             from exm.result_runs rr join acad.batches b on b.id = rr.batch_id
             join acad.programme_versions v on v.id = b.programme_version_id join acad.programmes p on p.id = v.programme_id
            where rr.id = $1`,
          [runId],
        )
      ).rows[0];
      if (!run || !access.has('exm.result.view', targetOf(run))) throw notFound('Result');
      if (run.status !== 'published') throw conflict(run.status === 'draft' ? 'Grade cards are printed from published results only' : 'A newer revision of this result is published; print from that one');
      const cards = (await tx.query('select x from exm.grade_cards($1, $2) x', [runId, enrolmentId ?? null])).rows.map((r) => r.x as GradeCard);
      if (!cards.length) throw notFound(enrolmentId ? 'Student result' : 'Result');
      await tx.query(`select ops.log_event('exm.grade_cards_printed', 'exm.result_runs', $1, $2::jsonb)`, [
        runId,
        JSON.stringify({ count: cards.length, enrolmentId: enrolmentId ?? null }),
      ]);
      const who = enrolmentId ? safe(cards[0].enrolmentNo) : safe(run.code);
      return { content: gradeCardsPdf(cards, this.config.WEB_BASE_URL), filename: `grade-card-${who}-period-${run.period_seq}.pdf` };
    });
  }

  /** The student: their own grade card for a period, from the latest published revision. */
  mine(access: AccessContext, enrolmentId: string, periodSeq: number): Promise<PdfOut> {
    return this.db.tx(access, async (tx) => {
      let card: GradeCard;
      try {
        card = (await tx.query('select portal.my_grade_card($1, $2) as x', [enrolmentId, periodSeq])).rows[0].x;
      } catch (e) {
        if ((e as { code?: string }).code === 'P0002') throw notFound((e as Error).message.startsWith('enrolment') ? 'Enrolment' : 'Published result');
        throw e;
      }
      await tx.query(`select ops.log_event('exm.grade_card_downloaded', 'exm.results', $1, $2::jsonb)`, [card.resultId, JSON.stringify({ periodSeq })]);
      return { content: gradeCardsPdf([card], this.config.WEB_BASE_URL), filename: `grade-card-${safe(card.enrolmentNo)}-period-${periodSeq}.pdf` };
    });
  }
}
