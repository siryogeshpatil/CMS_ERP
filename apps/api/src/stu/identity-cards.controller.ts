import { Controller, Get, Param, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parseId } from '../common/validation';
import { IdentityCardsService } from './identity-cards.service';

function pdf(res: Response, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(f.content);
}

@Controller()
export class IdentityCardsController {
  constructor(private readonly s: IdentityCardsService) {}

  /** The office: one enrolled student's identity card. */
  @Get('enrolments/:id/identity-card') @RequirePermission('stu.student.view')
  async one(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.forEnrolment(a, parseId(id)));
  }

  /** The office: a card for every enrolled student of a batch, one per page. */
  @Get('batches/:id/identity-cards') @RequirePermission('stu.student.view')
  async batch(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.forBatch(a, parseId(id)));
  }

  /** The student's own card, while enrolled. */
  @Get('me/enrolments/:id/identity-card') @RequirePermission('portal.self.view')
  async mine(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.mine(a, parseId(id)));
  }
}
