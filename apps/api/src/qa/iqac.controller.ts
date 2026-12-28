import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './iqac.service';
import { IqacService } from './iqac.service';

const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];

@Controller('accreditation/iqac')
export class IqacController {
  constructor(private readonly s: IqacService) {}

  @Get('meetings') @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.meetingQuery, q).institutionId);
  }

  @Post('meetings') @RequirePermission('qa.data.manage')
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.meetingCreate, b));
  }

  @Get('meetings/:id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Patch('meetings/:id') @RequirePermission('qa.data.manage')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.meetingUpdate, b));
  }

  @Delete('meetings/:id') @HttpCode(204) @RequirePermission('qa.data.manage')
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post('meetings/:id/approve') @HttpCode(200) @RequirePermission('qa.data.verify')
  approve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.approve(a, parseId(id), parseIfMatch(m));
  }

  @Post('meetings/:id/actions') @RequirePermission('qa.data.manage')
  addAction(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addAction(a, parseId(id), parse(S.actionCreate, b));
  }

  @Patch('actions/:id') @RequirePermission('qa.data.manage')
  updateAction(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateAction(a, parseId(id), parseIfMatch(m), parse(S.actionUpdate, b));
  }

  @Delete('actions/:id') @RequirePermission('qa.data.manage')
  removeAction(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeAction(a, parseId(id), parseIfMatch(m));
  }

  /** The action taken report, as data or as a PDF, CSV or Excel file. */
  @Get('atr') @RequirePermission(...VIEW)
  async atr(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const query = parse(S.atrQuery, q);
    if (!query.format) return this.s.atr(a, query);
    const t = await this.s.atrTable(a, query);
    if (query.format === 'pdf') await loadIndicFonts();
    const content = query.format === 'pdf' ? toPdf(t) : query.format === 'csv' ? toCsv(t) : toXlsx(t);
    const type = { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[query.format];
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="iqac-action-taken-report.${query.format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }
}
