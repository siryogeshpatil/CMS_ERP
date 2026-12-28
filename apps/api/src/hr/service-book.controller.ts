import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx, type Table } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './service-book.service';
import { ServiceBookService } from './service-book.service';

const VIEW = ['hrm.staff.view', 'hrm.staff.manage'];
const MANAGE = 'hrm.staff.manage';

async function file(res: Response, format: 'pdf' | 'csv' | 'xlsx', t: Table) {
  if (format === 'pdf') await loadIndicFonts();
  const content = format === 'pdf' ? toPdf(t) : format === 'csv' ? toCsv(t) : toXlsx(t);
  res.setHeader('Content-Type', { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format]);
  res.setHeader('Content-Disposition', `attachment; filename="service-book.${format}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(content);
}

/** Registered before StaffController, whose POST staff/:id/:kind would take staff/:id/service-book. */
@Controller('staff/:staffId/service-book')
export class ServiceBookController {
  constructor(private readonly s: ServiceBookService) {}

  /** The service book as data, or as a PDF, CSV or Excel file. */
  @Get() @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('staffId') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { format } = parse(S.bookQuery, q);
    if (!format) return this.s.get(a, parseId(id));
    return file(res, format, await this.s.table(a, parseId(id), false));
  }

  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Param('staffId') id: string, @Body() b: unknown) {
    return this.s.create(a, parseId(id), parse(S.entryCreate, b));
  }
}

@Controller('service-entries')
export class ServiceEntriesController {
  constructor(private readonly s: ServiceBookService) {}

  @Patch(':id') @RequirePermission(MANAGE)
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.entryUpdate, b));
  }

  @Delete(':id') @RequirePermission(MANAGE)
  remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/attest') @HttpCode(200) @RequirePermission(MANAGE)
  attest(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.attest(a, parseId(id), parseIfMatch(m));
  }
}

/** A staff member's own service book, to read and download. */
@Controller('me/service-book')
export class MyServiceBookController {
  constructor(private readonly s: ServiceBookService) {}

  @Get(':staffId')
  async get(@Access() a: AccessContext, @Param('staffId') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { format } = parse(S.bookQuery, q);
    if (!format) return this.s.mine(a, parseId(id));
    return file(res, format, await this.s.table(a, parseId(id), true));
  }
}
