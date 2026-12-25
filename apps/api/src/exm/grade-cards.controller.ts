import { Controller, Get, Param, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, uuid } from '../common/validation';
import { GradeCardsService, type PdfOut } from './grade-cards.service';

function send(res: Response, f: PdfOut) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(f.content);
}

@Controller()
export class GradeCardsController {
  constructor(private readonly s: GradeCardsService) {}

  /** The office: the batch's grade cards for a published result, or one student's with enrolmentId. */
  @Get('result-runs/:id/grade-cards') @RequirePermission('exm.result.view')
  async forRun(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { enrolmentId } = parse(z.object({ enrolmentId: uuid.optional() }), q);
    return send(res, await this.s.forRun(a, parseId(id), enrolmentId));
  }

  /** The student's own grade card for a period. */
  @Get('me/enrolments/:id/grade-cards/:period') @RequirePermission('portal.self.view')
  async mine(@Access() a: AccessContext, @Param('id') id: string, @Param('period') period: string, @Res({ passthrough: true }) res: Response) {
    const p = parse(z.coerce.number().int().min(1).max(40), period);
    return send(res, await this.s.mine(a, parseId(id), p));
  }
}
