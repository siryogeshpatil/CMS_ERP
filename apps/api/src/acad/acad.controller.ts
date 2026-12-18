import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './acad.schemas';
import { AcadService } from './acad.service';
import { RULES_TEMPLATE } from './rules';

type Q = Record<string, unknown>;

@Controller('programme-categories')
export class ProgrammeCategoriesController {
  constructor(private readonly acad: AcadService) {}

  @Get() @RequirePermission('acad.programme.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listCategories(a, { ...parse(S.categoryListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('acad.programme.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createCategory(a, parse(S.categoryCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.programme.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.updateCategory(a, parseId(id), parseIfMatch(m), parse(S.categoryUpdate, b), reasonOf(req)));
  }
}

@Controller('regulations')
export class RegulationsController {
  constructor(private readonly acad: AcadService) {}

  @Get() @RequirePermission('acad.regulation.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listRegulations(a, { ...parse(S.regulationListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.regulation.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.getRegulation(a, parseId(id)));
  }

  @Post() @RequirePermission('acad.regulation.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createRegulation(a, parse(S.regulationCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.regulation.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.updateRegulation(a, parseId(id), parseIfMatch(m), parse(S.regulationUpdate, b), reasonOf(req)));
  }
}

@Controller('regulation-versions')
export class RegulationVersionsController {
  constructor(private readonly acad: AcadService) {}

  /** The illustrative rules from SRS 9.2, to start a draft from. */
  @Get('template') @RequirePermission('acad.regulation.view')
  template() {
    return { rules: RULES_TEMPLATE };
  }

  @Get() @RequirePermission('acad.regulation.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listRegulationVersions(a, { ...parse(S.regulationVersionListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.regulation.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.getRegulationVersion(a, parseId(id)));
  }

  @Post() @RequirePermission('acad.regulation.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createRegulationVersion(a, parse(S.regulationVersionCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.regulation.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.regulationVersionUpdate, b);
    return withEtag(res, await this.acad.updateRegulationVersion(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission('acad.regulation.publish')
  async publish(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.setRegulationVersionStatus(a, parseId(id), parseIfMatch(m), 'published', reasonOf(req)));
  }

  @Post(':id/retire') @HttpCode(200) @RequirePermission('acad.regulation.publish')
  async retire(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.setRegulationVersionStatus(a, parseId(id), parseIfMatch(m), 'retired', reasonOf(req)));
  }

  @Post(':id/preview') @HttpCode(200) @RequirePermission('acad.regulation.view')
  preview(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.acad.previewRules(a, parseId(id), parse(S.rulePreview, b));
  }
}

@Controller('programmes')
export class ProgrammesController {
  constructor(private readonly acad: AcadService) {}

  @Get() @RequirePermission('acad.programme.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listProgrammes(a, { ...parse(S.programmeListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.programme.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.getProgramme(a, parseId(id)));
  }

  @Post() @RequirePermission('acad.programme.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createProgramme(a, parse(S.programmeCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.programme.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.updateProgramme(a, parseId(id), parseIfMatch(m), parse(S.programmeUpdate, b), reasonOf(req)));
  }
}

@Controller('programme-versions')
export class ProgrammeVersionsController {
  constructor(private readonly acad: AcadService) {}

  @Get() @RequirePermission('acad.programme.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listProgrammeVersions(a, { ...parse(S.programmeVersionListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.programme.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.getProgrammeVersion(a, parseId(id)));
  }

  @Get(':id/structure') @RequirePermission('acad.programme.view')
  structure(@Access() a: AccessContext, @Param('id') id: string) {
    return this.acad.structure(a, parseId(id));
  }

  @Post() @RequirePermission('acad.programme.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createProgrammeVersion(a, parse(S.programmeVersionCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.programme.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.programmeVersionUpdate, b);
    return withEtag(res, await this.acad.updateProgrammeVersion(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission('acad.programme.publish')
  async publish(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.setProgrammeVersionStatus(a, parseId(id), parseIfMatch(m), 'published', reasonOf(req)));
  }

  @Post(':id/retire') @HttpCode(200) @RequirePermission('acad.programme.publish')
  async retire(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.setProgrammeVersionStatus(a, parseId(id), parseIfMatch(m), 'retired', reasonOf(req)));
  }

  @Post(':id/periods') @RequirePermission('acad.programme.manage')
  async addPeriod(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.addPeriod(a, parseId(id), parse(S.periodCreate, b)));
  }
}

@Controller('programme-periods')
export class ProgrammePeriodsController {
  constructor(private readonly acad: AcadService) {}

  @Patch(':id') @RequirePermission('acad.programme.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.updatePeriod(a, parseId(id), parseIfMatch(m), parse(S.periodUpdate, b), reasonOf(req)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission('acad.programme.manage')
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.acad.deletePeriod(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Post(':id/subjects') @RequirePermission('acad.programme.manage')
  async addSubject(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.addCurriculumSubject(a, parseId(id), parse(S.curriculumCreate, b)));
  }
}

@Controller('curriculum-subjects')
export class CurriculumSubjectsController {
  constructor(private readonly acad: AcadService) {}

  @Delete(':id') @HttpCode(204) @RequirePermission('acad.programme.manage')
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.acad.removeCurriculumSubject(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }
}

@Controller('subjects')
export class SubjectsController {
  constructor(private readonly acad: AcadService) {}

  @Get() @RequirePermission('acad.subject.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.acad.listSubjects(a, { ...parse(S.subjectListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.subject.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.getSubject(a, parseId(id)));
  }

  @Post() @RequirePermission('acad.subject.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.acad.createSubject(a, parse(S.subjectCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.subject.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.acad.updateSubject(a, parseId(id), parseIfMatch(m), parse(S.subjectUpdate, b), reasonOf(req)));
  }
}
