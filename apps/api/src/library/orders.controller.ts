import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './orders.service';
import { OrdersService } from './orders.service';

const VIEW = ['lib.catalogue.view', 'lib.catalogue.manage', 'lib.report.view'];
const MANAGE = 'lib.catalogue.manage';

@Controller('library-orders')
export class LibraryOrdersController {
  constructor(private readonly s: OrdersService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.orderQuery, q));
  }

  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.orderCreate, b));
  }

  @Patch('lines/:id') @RequirePermission(MANAGE)
  updateLine(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateLine(a, parseId(id), parseIfMatch(m), parse(S.lineUpdate, b));
  }

  @Delete('lines/:id') @RequirePermission(MANAGE)
  removeLine(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeLine(a, parseId(id), parseIfMatch(m));
  }

  @Post('lines/:id/receive') @HttpCode(200) @RequirePermission(MANAGE)
  receive(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.receive(a, parseId(id), parseIfMatch(m), parse(S.receivePost, b));
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  /** The order for the vendor, as a PDF, CSV or Excel file. */
  @Get(':id/document') @RequirePermission(...VIEW)
  async document(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const format = parse(S.documentQuery, q).format ?? 'pdf';
    const t = await this.s.documentTable(a, parseId(id));
    if (format === 'pdf') await loadIndicFonts();
    const content = format === 'pdf' ? toPdf(t) : format === 'csv' ? toCsv(t) : toXlsx(t);
    res.setHeader('Content-Type', { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format]);
    res.setHeader('Content-Disposition', `attachment; filename="purchase-order.${format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  @Patch(':id') @RequirePermission(MANAGE)
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.orderUpdate, b));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/lines') @RequirePermission(MANAGE)
  addLine(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addLine(a, parseId(id), parse(S.lineCreate, b));
  }

  @Post(':id/place') @HttpCode(200) @RequirePermission(MANAGE)
  place(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.place(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/close') @HttpCode(200) @RequirePermission(MANAGE)
  close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.close(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancel(a, parseId(id), parseIfMatch(m), parse(S.cancelPost, b));
  }
}
