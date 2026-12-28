import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './serials.service';
import { SerialsService } from './serials.service';

const VIEW = ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.report.view'];
const MANAGE = 'lib.catalogue.manage';

@Controller('library-serials')
export class LibrarySerialsController {
  constructor(private readonly s: SerialsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.listQuery, q));
  }

  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.subscriptionCreate, b));
  }

  /** Issues to claim from vendors, as data or as a PDF, CSV or Excel file. */
  @Get('claims') @RequirePermission(...VIEW)
  async claims(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const query = parse(S.claimsQuery, q);
    if (!query.format) return this.s.claims(a, query);
    const t = await this.s.claimsTable(a, query);
    if (query.format === 'pdf') await loadIndicFonts();
    const content = query.format === 'pdf' ? toPdf(t) : query.format === 'csv' ? toCsv(t) : toXlsx(t);
    res.setHeader('Content-Type', { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[query.format]);
    res.setHeader('Content-Disposition', `attachment; filename="journal-claims.${query.format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  @Post('issues/:id/receive') @HttpCode(200) @RequirePermission(MANAGE)
  receive(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.receive(a, parseId(id), parseIfMatch(m), parse(S.receivePost, b ?? {}));
  }

  @Post('issues/:id/claim') @HttpCode(200) @RequirePermission(MANAGE)
  claim(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.claim(a, parseId(id), parseIfMatch(m));
  }

  @Post('issues/:id/undo') @HttpCode(200) @RequirePermission(MANAGE)
  undo(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.undoReceive(a, parseId(id), parseIfMatch(m));
  }

  @Delete('issues/:id') @RequirePermission(MANAGE)
  removeIssue(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeIssue(a, parseId(id), parseIfMatch(m));
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.subscriptionUpdate, b));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancel(a, parseId(id), parseIfMatch(m), parse(S.cancelPost, b));
  }

  @Post(':id/issues') @RequirePermission(MANAGE)
  addIssue(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addIssue(a, parseId(id), parse(S.issueCreate, b));
  }
}
