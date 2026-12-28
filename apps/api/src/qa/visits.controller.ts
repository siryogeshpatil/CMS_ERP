import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './visits.service';
import { VisitsService } from './visits.service';

const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];

@Controller('accreditation/visits')
export class VisitsController {
  constructor(private readonly s: VisitsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.visitQuery, q));
  }

  @Post() @RequirePermission('qa.data.manage')
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.visitCreate, b));
  }

  @Patch('members/:id') @RequirePermission('qa.data.manage')
  updateMember(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updatePart(a, 'members', parseId(id), parseIfMatch(m), parse(S.memberUpdate, b));
  }

  @Delete('members/:id') @RequirePermission('qa.data.manage')
  removeMember(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removePart(a, 'members', parseId(id), parseIfMatch(m));
  }

  @Patch('sessions/:id') @RequirePermission('qa.data.manage')
  updateSession(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updatePart(a, 'sessions', parseId(id), parseIfMatch(m), parse(S.sessionUpdate, b));
  }

  @Delete('sessions/:id') @RequirePermission('qa.data.manage')
  removeSession(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removePart(a, 'sessions', parseId(id), parseIfMatch(m));
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  /** The day-wise visit schedule with the team, as a PDF, CSV or Excel file. */
  @Get(':id/schedule') @RequirePermission(...VIEW)
  async schedule(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const format = parse(S.scheduleQuery, q).format ?? 'pdf';
    const t = await this.s.scheduleTable(a, parseId(id));
    if (format === 'pdf') await loadIndicFonts();
    const content = format === 'pdf' ? toPdf(t) : format === 'csv' ? toCsv(t) : toXlsx(t);
    const type = { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format];
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="visit-schedule.${format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  @Patch(':id') @RequirePermission('qa.data.manage')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.visitUpdate, b));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission('qa.data.manage')
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/members') @RequirePermission('qa.data.manage')
  addMember(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addMember(a, parseId(id), parse(S.memberCreate, b));
  }

  @Post(':id/sessions') @RequirePermission('qa.data.manage')
  addSession(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addSession(a, parseId(id), parse(S.sessionCreate, b));
  }
}
