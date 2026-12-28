import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';
import * as S from './audits.service';
import { AuditsService } from './audits.service';

const VIEW = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];

@Controller('accreditation/audits')
export class AuditsController {
  constructor(private readonly s: AuditsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.auditQuery, q));
  }

  @Post() @RequirePermission('qa.data.manage')
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.auditCreate, b));
  }

  /** The compliance report of a year, as data or as a PDF, CSV or Excel file. */
  @Get('compliance') @RequirePermission(...VIEW)
  async compliance(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const query = parse(S.complianceQuery, q);
    if (!query.format) return this.s.compliance(a, query);
    const t = await this.s.complianceTable(a, query);
    if (query.format === 'pdf') await loadIndicFonts();
    const content = query.format === 'pdf' ? toPdf(t) : query.format === 'csv' ? toCsv(t) : toXlsx(t);
    const type = { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[query.format];
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="academic-audit-compliance.${query.format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  @Patch('recommendations/:id') @RequirePermission('qa.data.manage')
  updateRecommendation(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateRecommendation(a, parseId(id), parseIfMatch(m), parse(S.recommendationUpdate, b));
  }

  @Delete('recommendations/:id') @RequirePermission('qa.data.manage')
  removeRecommendation(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeRecommendation(a, parseId(id), parseIfMatch(m));
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Patch(':id') @RequirePermission('qa.data.manage')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.auditUpdate, b));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission('qa.data.manage')
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/approve') @HttpCode(200) @RequirePermission('qa.data.verify')
  approve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.approve(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/recommendations') @RequirePermission('qa.data.manage')
  addRecommendation(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addRecommendation(a, parseId(id), parse(S.recommendationCreate, b));
  }
}
