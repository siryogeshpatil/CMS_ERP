import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './curriculum.schemas';
import { CurriculumService } from './curriculum.service';

type Q = Record<string, unknown>;

/** Syllabus units and topics of a subject. */
@Controller()
export class SyllabusController {
  constructor(private readonly c: CurriculumService) {}

  @Get('subjects/:id/syllabus') @RequirePermission('acad.subject.view')
  syllabus(@Access() a: AccessContext, @Param('id') id: string) {
    return this.c.syllabus(a, parseId(id));
  }

  @Post('subjects/:id/units') @RequirePermission('acad.subject.manage')
  async addUnit(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.addUnit(a, parseId(id), parse(S.unitCreate, b)));
  }

  @Patch('syllabus-units/:id') @RequirePermission('acad.subject.manage')
  async updateUnit(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.c.updateUnit(a, parseId(id), parseIfMatch(m), parse(S.unitUpdate, b), reasonOf(req)));
  }

  @Delete('syllabus-units/:id') @HttpCode(204) @RequirePermission('acad.subject.manage')
  async deleteUnit(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.c.deleteUnit(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Post('syllabus-units/:id/topics') @RequirePermission('acad.subject.manage')
  async addTopic(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.addTopic(a, parseId(id), parse(S.topicCreate, b)));
  }

  @Patch('topics/:id') @RequirePermission('acad.subject.manage')
  async updateTopic(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.c.updateTopic(a, parseId(id), parseIfMatch(m), parse(S.topicUpdate, b), reasonOf(req)));
  }

  @Delete('topics/:id') @HttpCode(204) @RequirePermission('acad.subject.manage')
  async deleteTopic(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.c.deleteTopic(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }
}

/** Programme outcomes, course outcomes and their mapping, per programme version. */
@Controller()
export class OutcomesController {
  constructor(private readonly c: CurriculumService) {}

  @Get('programme-versions/:id/outcomes') @RequirePermission('acad.programme.view')
  outcomes(@Access() a: AccessContext, @Param('id') id: string) {
    return this.c.outcomes(a, parseId(id));
  }

  @Post('programme-versions/:id/programme-outcomes') @RequirePermission('acad.outcome.manage')
  async addPo(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.addProgrammeOutcome(a, parseId(id), parse(S.programmeOutcomeCreate, b)));
  }

  @Patch('programme-outcomes/:id') @RequirePermission('acad.outcome.manage')
  async updatePo(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.programmeOutcomeUpdate, b);
    return withEtag(res, await this.c.updateProgrammeOutcome(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }

  @Delete('programme-outcomes/:id') @HttpCode(204) @RequirePermission('acad.outcome.manage')
  async deletePo(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.c.deleteProgrammeOutcome(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Post('programme-versions/:id/course-outcomes') @RequirePermission('acad.outcome.manage')
  async addCo(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.addCourseOutcome(a, parseId(id), parse(S.courseOutcomeCreate, b)));
  }

  @Patch('course-outcomes/:id') @RequirePermission('acad.outcome.manage')
  async updateCo(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(S.courseOutcomeUpdate, b);
    return withEtag(res, await this.c.updateCourseOutcome(a, parseId(id), parseIfMatch(m), input, reasonOf(req)));
  }

  @Delete('course-outcomes/:id') @HttpCode(204) @RequirePermission('acad.outcome.manage')
  async deleteCo(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.c.deleteCourseOutcome(a, parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Put('course-outcomes/:id/mappings') @RequirePermission('acad.outcome.manage')
  mappings(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.c.replaceMappings(a, parseId(id), parse(S.mappingsReplace, b));
  }
}

@Controller('academic-years')
export class AcademicYearsController {
  constructor(private readonly c: CurriculumService) {}

  @Get() @RequirePermission('acad.calendar.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.c.listYears(a, { ...parse(S.yearListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('acad.calendar.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.getYear(a, parseId(id)));
  }

  @Post() @RequirePermission('acad.calendar.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.createYear(a, parse(S.yearCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.calendar.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.c.updateYear(a, parseId(id), parseIfMatch(m), parse(S.yearUpdate, b), reasonOf(req)));
  }
}

@Controller('academic-terms')
export class AcademicTermsController {
  constructor(private readonly c: CurriculumService) {}

  @Get() @RequirePermission('acad.calendar.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.c.listTerms(a, { ...parse(S.termListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('acad.calendar.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.createTerm(a, parse(S.termCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.calendar.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.c.updateTerm(a, parseId(id), parseIfMatch(m), parse(S.termUpdate, b), reasonOf(req)));
  }
}

@Controller('calendar-events')
export class CalendarEventsController {
  constructor(private readonly c: CurriculumService) {}

  @Get() @RequirePermission('acad.calendar.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.c.listEvents(a, { ...parse(S.eventListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('acad.calendar.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.c.createEvent(a, parse(S.eventCreate, b)));
  }

  @Patch(':id') @RequirePermission('acad.calendar.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.c.updateEvent(a, parseId(id), parseIfMatch(m), parse(S.eventUpdate, b), reasonOf(req)));
  }
}
