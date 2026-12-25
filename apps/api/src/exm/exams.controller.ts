import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './exams.schemas';
import { ExamsService } from './exams.service';

type Q = Record<string, unknown>;
const ENTER = ['exm.marks.enter_own', 'exm.marks.enter_any', 'exm.scheme.view'];

@Controller('exam-types')
export class ExamTypesController {
  constructor(private readonly s: ExamsService) {}

  @Get() @RequirePermission('exm.config.manage', 'exm.scheme.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listExamTypes(a, { ...parse(S.examTypeListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('exm.config.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createExamType(a, parse(S.examTypeCreate, b)));
  }

  @Patch(':id') @RequirePermission('exm.config.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateExamType(a, parseId(id), parseIfMatch(m), parse(S.examTypeUpdate, b)));
  }
}

@Controller()
export class ExamsController {
  constructor(private readonly s: ExamsService) {}

  @Get('exam-settings/:institutionId') @RequirePermission('exm.config.manage', 'exm.scheme.view')
  settings(@Access() a: AccessContext, @Param('institutionId') id: string) {
    return this.s.getSettings(a, parseId(id));
  }

  @Get('exam-fees/:institutionId') @RequirePermission('exm.config.manage', 'exm.scheme.view')
  fees(@Access() a: AccessContext, @Param('institutionId') id: string) {
    return this.s.getFees(a, parseId(id));
  }

  @Put('exam-fees/:institutionId') @RequirePermission('exm.config.manage')
  putFees(@Access() a: AccessContext, @Param('institutionId') id: string, @Body() b: unknown) {
    return this.s.putFees(a, parseId(id), parse(S.feesPut, b));
  }

  @Put('exam-settings/:institutionId') @RequirePermission('exm.config.manage')
  putSettings(@Access() a: AccessContext, @Param('institutionId') id: string, @Body() b: unknown) {
    return this.s.putSettings(a, parseId(id), parse(S.settingsPut, b));
  }

  @Get('assessment-schemes') @RequirePermission('exm.scheme.view')
  schemes(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listSchemes(a, { ...parse(S.schemeListQuery, q), ...parsePage(q) });
  }

  @Get('assessment-schemes/template') @RequirePermission('exm.scheme.manage')
  template(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.template(a, parse(S.templateQuery, q).programmeVersionId);
  }

  @Get('assessment-schemes/:id') @RequirePermission('exm.scheme.view')
  async scheme(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getScheme(a, parseId(id)));
  }

  @Post('assessment-schemes') @RequirePermission('exm.scheme.manage')
  async createScheme(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createScheme(a, parse(S.schemeCreate, b)));
  }

  @Patch('assessment-schemes/:id') @RequirePermission('exm.scheme.manage')
  async updateScheme(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateScheme(a, parseId(id), parseIfMatch(m), parse(S.schemeUpdate, b).heads));
  }

  @Post('assessment-schemes/:id/approve') @HttpCode(200) @RequirePermission('exm.scheme.approve')
  async approve(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.setSchemeStatus(a, parseId(id), parseIfMatch(m), 'approved', reasonOf(req)));
  }

  @Post('assessment-schemes/:id/retire') @HttpCode(200) @RequirePermission('exm.scheme.approve')
  async retire(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.setSchemeStatus(a, parseId(id), parseIfMatch(m), 'retired', reasonOf(req)));
  }

  @Post('assessment-schemes/:id/components') @RequirePermission('exm.scheme.manage')
  addComponent(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addComponent(a, parseId(id), parse(S.componentCreate, b));
  }

  @Patch('scheme-components/:id') @RequirePermission('exm.scheme.manage')
  updateComponent(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateComponent(a, parseId(id), parseIfMatch(m), parse(S.componentUpdate, b));
  }

  @Delete('scheme-components/:id') @HttpCode(204) @RequirePermission('exm.scheme.manage')
  async removeComponent(@Access() a: AccessContext, @Param('id') id: string) {
    await this.s.removeComponent(a, parseId(id));
  }

  @Get('mark-sheets') @RequirePermission(...ENTER)
  sheets(@Access() a: AccessContext, @Query() q: Q) {
    const { batchId, academicYearId } = parse(S.classQuery, q);
    return this.s.classSheets(a, batchId, academicYearId);
  }

  @Post('mark-sheets') @HttpCode(200) @RequirePermission('exm.marks.enter_own', 'exm.marks.enter_any')
  open(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.openSheet(a, parse(S.sheetOpen, b));
  }

  @Get('mark-sheets/:id') @RequirePermission(...ENTER)
  async sheet(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getSheet(a, parseId(id)));
  }

  @Put('mark-sheets/:id/marks') @RequirePermission('exm.marks.enter_own', 'exm.marks.enter_any')
  marks(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Req() req: Request) {
    return this.s.putMarks(a, parseId(id), parse(S.marksPut, b), reasonOf(req));
  }

  @Post('mark-sheets/:id/status') @HttpCode(200)
  @RequirePermission('exm.marks.enter_own', 'exm.marks.enter_any', 'exm.marks.review', 'exm.marks.approve')
  async status(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.setSheetStatus(a, parseId(id), parseIfMatch(m), parse(S.sheetStatus, b).status, reasonOf(req)));
  }

  @Get('mark-sheets/:id/history') @RequirePermission(...ENTER)
  history(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.sheetHistory(a, parseId(id));
  }

  @Get('result-runs') @RequirePermission('exm.result.view')
  runs(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listRuns(a, { ...parse(S.runListQuery, q), ...parsePage(q) });
  }

  @Get('result-runs/:id') @RequirePermission('exm.result.view')
  async run(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getRun(a, parseId(id)));
  }

  @Post('result-runs') @HttpCode(200) @RequirePermission('exm.result.compute')
  createRun(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createRun(a, parse(S.runCreate, b));
  }

  @Post('result-runs/:id/compute') @HttpCode(200) @RequirePermission('exm.result.compute')
  recompute(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.recompute(a, parseId(id));
  }

  @Post('result-runs/:id/revise') @HttpCode(200) @RequirePermission('exm.result.compute')
  revise(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.revise(a, parseId(id), parse(S.runRevise, b).note);
  }

  @Post('result-runs/:id/publish') @HttpCode(200) @RequirePermission('exm.result.publish')
  async publish(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.publish(a, parseId(id), parseIfMatch(m), reasonOf(req)));
  }

  @Get('enrolments/:id/results') @RequirePermission('exm.result.view', 'stu.student.view')
  enrolment(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.enrolmentResults(a, parseId(id));
  }
}
