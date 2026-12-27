import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './accreditation.schemas';
import { AccreditationService } from './accreditation.service';
import { SOURCES } from './sources';
import { toCsv, toPdf, toXlsx } from '../rpt/export';
import { loadIndicFonts } from '../rpt/pdf-text';

const ALL = ['qa.framework.manage', 'qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const DATA = ['qa.data.view', 'qa.data.manage', 'qa.data.verify'];
const FW = 'qa.framework.manage';

@Controller('accreditation')
export class AccreditationController {
  constructor(private readonly s: AccreditationService) {}

  // ------------------------------------------------------------ frameworks

  @Get('frameworks') @RequirePermission(...ALL)
  frameworks(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listFrameworks(a, parse(S.frameworkQuery, q));
  }

  @Post('frameworks') @RequirePermission(FW)
  createFramework(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createFramework(a, parse(S.frameworkCreate, b));
  }

  @Get('frameworks/:id') @RequirePermission(...ALL)
  framework(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.framework(a, parseId(id));
  }

  @Patch('frameworks/:id') @RequirePermission(FW)
  updateFramework(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateFramework(a, parseId(id), parseIfMatch(m), parse(S.frameworkUpdate, b));
  }

  @Post('frameworks/:id/versions') @RequirePermission(FW)
  createVersion(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.createVersion(a, parseId(id), parse(S.versionCreate, b));
  }

  // ------------------------------------------------------------ versions

  @Get('versions/:id') @RequirePermission(...ALL)
  version(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.version(a, parseId(id));
  }

  @Patch('versions/:id') @RequirePermission(FW)
  updateVersion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateVersion(a, parseId(id), parseIfMatch(m), parse(S.versionUpdate, b).label);
  }

  @Post('versions/:id/publish') @HttpCode(200) @RequirePermission(FW)
  publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.publishVersion(a, parseId(id), parseIfMatch(m));
  }

  @Post('versions/:id/retire') @HttpCode(200) @RequirePermission(FW)
  retire(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.retireVersion(a, parseId(id), parseIfMatch(m));
  }

  @Delete('versions/:id') @HttpCode(204) @RequirePermission(FW)
  async removeVersion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeVersion(a, parseId(id), parseIfMatch(m));
  }

  @Post('versions/:id/criteria') @RequirePermission(FW)
  addCriterion(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addCriterion(a, parseId(id), parse(S.criterionCreate, b));
  }

  // ------------------------------------------------------------ criteria and metrics

  @Patch('criteria/:id') @RequirePermission(FW)
  updateCriterion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateCriterion(a, parseId(id), parseIfMatch(m), parse(S.criterionUpdate, b));
  }

  @Delete('criteria/:id') @HttpCode(204) @RequirePermission(FW)
  async removeCriterion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeCriterion(a, parseId(id), parseIfMatch(m));
  }

  @Post('criteria/:id/metrics') @RequirePermission(FW)
  addMetric(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addMetric(a, parseId(id), parse(S.metricCreate, b));
  }

  @Patch('metrics/:id') @RequirePermission(FW)
  updateMetric(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateMetric(a, parseId(id), parseIfMatch(m), parse(S.metricUpdate, b));
  }

  /** Links a metric to a data source ({ source: null } unlinks it); allowed on a published version. */
  @Put('metrics/:id/source') @RequirePermission(FW)
  setSource(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.setSource(a, parseId(id), parseIfMatch(m), parse(S.sourceSet, b).source);
  }

  /** The figures that can be worked out from the other modules. */
  @Get('sources') @RequirePermission(...ALL)
  sources() {
    return SOURCES;
  }

  @Delete('metrics/:id') @HttpCode(204) @RequirePermission(FW)
  async removeMetric(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeMetric(a, parseId(id), parseIfMatch(m));
  }

  // ------------------------------------------------------------ data entry

  @Get('workspace') @RequirePermission(...DATA)
  workspace(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.workspace(a, parse(S.workspaceQuery, q));
  }

  /** Works out the linked metrics from the data and records them as drafts; final values are left alone. */
  @Post('fill') @HttpCode(200) @RequirePermission('qa.data.manage')
  fill(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.fill(a, parse(S.workspaceQuery, b));
  }

  /** The data for the year as a spreadsheet or PDF, to attach to an SSR, SAR or AQAR. */
  @Get('export') @RequirePermission(...DATA)
  async export(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { format, ...rest } = parse(S.exportQuery, q);
    const t = await this.s.exportTable(a, rest);
    if (format === 'pdf') await loadIndicFonts();
    const content = format === 'pdf' ? toPdf(t) : format === 'csv' ? toCsv(t) : toXlsx(t);
    const type = { pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format];
    const name = t.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100).toLowerCase();
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${name}.${format}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(content);
  }

  /** Records a value; send If-Match to change one that exists. */
  @Put('values') @RequirePermission('qa.data.manage')
  putValue(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putValue(a, m ? parseIfMatch(m) : null, parse(S.valuePut, b));
  }

  @Post('values/:id/finalise') @HttpCode(200) @RequirePermission('qa.data.verify')
  finalise(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.finaliseValue(a, parseId(id), parseIfMatch(m));
  }

  @Post('values/:id/reopen') @HttpCode(200) @RequirePermission('qa.data.verify')
  reopen(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.reopenValue(a, parseId(id), parseIfMatch(m));
  }

  // ------------------------------------------------------------ evidence

  @Get('evidence') @RequirePermission(...DATA)
  evidence(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listEvidence(a, parse(S.evidenceQuery, q));
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post('files') @RequirePermission('qa.data.manage')
  upload(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.upload(a, parse(S.uploadQuery, q).institutionId, req.body, name);
  }

  @Post('evidence') @RequirePermission('qa.data.manage')
  createEvidence(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createEvidence(a, parse(S.evidenceCreate, b));
  }

  @Put('evidence/:id/metrics') @RequirePermission('qa.data.manage')
  setMetrics(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.setEvidenceMetrics(a, parseId(id), parse(S.evidenceMetricsPut, b).metricIds);
  }

  @Delete('evidence/:id') @HttpCode(204) @RequirePermission('qa.data.manage')
  async removeEvidence(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeEvidence(a, parseId(id), parseIfMatch(m));
  }

  /** Sends the stored file as a download (never shown inline, so it cannot run in our origin). */
  @Get('evidence/:id/file') @RequirePermission(...DATA)
  async file(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.evidenceFile(a, parseId(id));
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }
}
