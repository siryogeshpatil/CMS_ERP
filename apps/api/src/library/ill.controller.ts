import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './ill.service';
import { IllService } from './ill.service';

const VIEW = ['lib.circulation.manage', 'lib.report.view'];
const MANAGE = 'lib.circulation.manage';

@Controller('library-ill')
export class LibraryIllController {
  constructor(private readonly s: IllService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.illQuery, q));
  }

  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.illCreate, b));
  }

  /** The register of a period as a PDF, CSV or Excel file. */
  @Get('register') @RequirePermission(...VIEW)
  async register(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const query = parse(S.registerQuery, q);
    const format = query.format ?? 'pdf';
    const t = await this.s.registerTable(a, query);
    if (format === 'pdf') await loadIndicFonts();
    const content = format === 'pdf' ? toPdf(t) : format === 'csv' ? toCsv(t) : toXlsx(t);
    res.setHeader('Content-Type', { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format]);
    res.setHeader('Content-Disposition', `attachment; filename="inter-library-loans.${format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.illUpdate, b));
  }

  @Post(':id/in-hand') @HttpCode(200) @RequirePermission(MANAGE)
  inHand(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.inHand(a, parseId(id), parseIfMatch(m), parse(S.inHandPost, b));
  }

  @Post(':id/return') @HttpCode(200) @RequirePermission(MANAGE)
  returned(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.returned(a, parseId(id), parseIfMatch(m), parse(S.returnPost, b ?? {}));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancel(a, parseId(id), parseIfMatch(m), parse(S.cancelPost, b));
  }
}
