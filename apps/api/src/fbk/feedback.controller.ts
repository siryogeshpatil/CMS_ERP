import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './feedback.schemas';
import { FeedbackService } from './feedback.service';

const FORMS = ['fbk.form.view', 'fbk.form.manage'];
const ANY = ['fbk.form.view', 'fbk.form.manage', 'fbk.report.view', 'fbk.report.own'];
const REPORT = ['fbk.report.view', 'fbk.report.own'];

@Controller('feedback')
export class FeedbackController {
  constructor(private readonly s: FeedbackService) {}

  @Get('forms') @RequirePermission(...FORMS)
  forms(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listForms(a, parse(S.formListQuery, q));
  }

  @Get('forms/:id') @RequirePermission(...FORMS)
  async form(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, (await this.s.getForm(a, parseId(id))) as unknown as { version: number });
  }

  @Post('forms') @RequirePermission('fbk.form.manage')
  async createForm(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, (await this.s.createForm(a, parse(S.formCreate, b))) as unknown as { version: number });
  }

  @Patch('forms/:id') @RequirePermission('fbk.form.manage')
  async updateForm(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, (await this.s.updateForm(a, parseId(id), parseIfMatch(m), parse(S.formUpdate, b))) as unknown as { version: number });
  }

  @Post('forms/:id/versions') @RequirePermission('fbk.form.manage')
  newVersion(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.newVersion(a, parseId(id));
  }

  @Patch('versions/:id') @RequirePermission('fbk.form.manage')
  updateVersion(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateVersion(a, parseId(id), parseIfMatch(m), parse(S.versionUpdate, b).questions);
  }

  @Post('versions/:id/publish') @HttpCode(200) @RequirePermission('fbk.form.manage')
  publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.publishVersion(a, parseId(id), parseIfMatch(m));
  }

  @Get('settings/:institutionId') @RequirePermission(...FORMS)
  settings(@Access() a: AccessContext, @Param('institutionId') id: string) {
    return this.s.getSettings(a, parseId(id));
  }

  @Put('settings/:institutionId') @RequirePermission('fbk.form.manage')
  putSettings(@Access() a: AccessContext, @Param('institutionId') id: string, @Body() b: unknown) {
    return this.s.putSettings(a, parseId(id), parse(S.settingsPut, b));
  }

  @Get('instances') @RequirePermission(...ANY)
  instances(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listInstances(a, parse(S.instanceListQuery, q));
  }

  @Get('instances/:id') @RequirePermission(...ANY)
  async instance(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, (await this.s.getInstance(a, parseId(id))) as unknown as { version: number });
  }

  @Post('instances') @RequirePermission('fbk.form.manage')
  createInstance(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createInstance(a, parse(S.instanceCreate, b));
  }

  @Patch('instances/:id') @RequirePermission('fbk.form.manage')
  setWindow(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.setWindow(a, parseId(id), parseIfMatch(m), parse(z.strictObject({ closesAt: z.iso.datetime({ offset: true }) }), b));
  }

  @Post('instances/:id/remind') @HttpCode(200) @RequirePermission('fbk.form.manage')
  remind(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.remind(a, parseId(id));
  }

  /** The results as a download: format=xlsx, pdf or csv, with the report's filters or one instanceId. */
  @Get('report/export') @RequirePermission(...REPORT)
  async exportReport(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.exportReport(a, parse(S.exportQuery, q));
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }

  /** The form's results term by term, with the same filters as the report. */
  @Get('report/terms') @RequirePermission(...REPORT)
  terms(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.terms(a, parse(S.reportQuery, q));
  }

  @Get('report') @RequirePermission(...REPORT)
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }

  @Get('comments') @RequirePermission('fbk.comment.moderate')
  comments(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.comments(a, parse(S.commentQuery, q).status);
  }

  @Post('comments/:id') @HttpCode(200) @RequirePermission('fbk.comment.moderate')
  moderate(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.moderate(a, parseId(id), parse(S.commentDecision, b).status);
  }
}

/** The signed-in student's feedback. */
@Controller('me/enrolments/:id/feedback')
export class MyFeedbackController {
  constructor(private readonly s: FeedbackService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myFeedback(a, parseId(id));
  }

  @Get(':fid') @RequirePermission('portal.self.view')
  one(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string) {
    return this.s.myForm(a, parseId(id), parseId(fid));
  }

  @Post(':fid') @HttpCode(200) @RequirePermission('portal.self.view')
  submit(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Body() b: unknown) {
    return this.s.submit(a, parseId(id), parseId(fid), parse(S.answersPost, b).answers);
  }
}
