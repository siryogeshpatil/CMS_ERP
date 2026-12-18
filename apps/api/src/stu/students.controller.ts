import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './students.schemas';
import { StudentsService } from './students.service';

type Q = Record<string, unknown>;


@Controller('reservation-categories')
export class CategoriesController {
  constructor(private readonly s: StudentsService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listCategories(a, { ...parse(S.categoryListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('stu.category.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createCategory(a, parse(S.categoryCreate, b)));
  }

  @Patch(':id') @RequirePermission('stu.category.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateCategory(a, parseId(id), parseIfMatch(m), parse(S.categoryUpdate, b), reasonOf(req)));
  }
}

@Controller()
export class BatchesController {
  constructor(private readonly s: StudentsService) {}

  @Get('batches') @RequirePermission('acad.programme.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listBatches(a, { ...parse(S.batchListQuery, q), ...parsePage(q) });
  }

  @Get('batches/:id') @RequirePermission('acad.programme.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getBatch(a, parseId(id)));
  }

  @Post('batches') @RequirePermission('acad.batch.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createBatch(a, parse(S.batchCreate, b)));
  }

  @Patch('batches/:id') @RequirePermission('acad.batch.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateBatch(a, parseId(id), parseIfMatch(m), parse(S.batchUpdate, b), reasonOf(req)));
  }

  @Post('batches/:id/divisions') @RequirePermission('acad.batch.manage')
  async addDivision(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createDivision(a, parseId(id), parse(S.divisionCreate, b)));
  }

  @Patch('divisions/:id') @RequirePermission('acad.batch.manage')
  async updateDivision(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateDivision(a, parseId(id), parseIfMatch(m), parse(S.divisionUpdate, b), reasonOf(req)));
  }
}

@Controller()
export class StudentsController {
  constructor(private readonly s: StudentsService) {}

  @Get('students') @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listStudents(a, { ...parse(S.studentListQuery, q), ...parsePage(q) });
  }

  @Get('students/:id') @RequirePermission('stu.student.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getStudent(a, parseId(id)));
  }

  @Post('students') @RequirePermission('stu.student.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createStudent(a, parse(S.studentCreate, b)));
  }

  @Patch('students/:id') @RequirePermission('stu.student.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateStudent(a, parseId(id), parseIfMatch(m), parse(S.studentUpdate, b), reasonOf(req)));
  }

  @Post('students/:id/guardians') @RequirePermission('stu.student.manage')
  async addGuardian(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.addChild(a, parseId(id), 'guardian', parse(S.guardianCreate, b)));
  }

  @Patch('guardians/:id') @RequirePermission('stu.student.manage')
  async updateGuardian(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateChild(a, 'guardian', parseId(id), parseIfMatch(m), parse(S.guardianUpdate, b), reasonOf(req)));
  }

  @Delete('guardians/:id') @HttpCode(204) @RequirePermission('stu.student.manage')
  async deleteGuardian(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.s.deleteChild(a, 'guardian', parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Post('students/:id/education') @RequirePermission('stu.student.manage')
  async addEducation(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.addChild(a, parseId(id), 'education', parse(S.educationCreate, b)));
  }

  @Delete('education-history/:id') @HttpCode(204) @RequirePermission('stu.student.manage')
  async deleteEducation(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request) {
    await this.s.deleteChild(a, 'education', parseId(id), parseIfMatch(m), reasonOf(req));
  }

  @Post('students/:id/consents') @RequirePermission('stu.student.manage')
  async addConsent(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.addChild(a, parseId(id), 'consent', parse(S.consentCreate, b)));
  }

  @Post('consents/:id/withdraw') @HttpCode(200) @RequirePermission('stu.student.manage')
  async withdrawConsent(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.withdrawConsent(a, parseId(id), parseIfMatch(m), reasonOf(req)));
  }
}

@Controller('enrolments')
export class EnrolmentsController {
  constructor(private readonly s: StudentsService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listEnrolments(a, { ...parse(S.enrolmentListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('stu.enrolment.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createEnrolment(a, parse(S.enrolmentCreate, b)));
  }

  @Patch(':id') @RequirePermission('stu.enrolment.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateEnrolment(a, parseId(id), parseIfMatch(m), parse(S.enrolmentUpdate, b), reasonOf(req)));
  }

  @Post(':id/status') @HttpCode(200) @RequirePermission('stu.enrolment.status')
  async status(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    const { status } = parse(S.enrolmentStatus, b);
    return withEtag(res, await this.s.changeStatus(a, parseId(id), parseIfMatch(m), status, reasonOf(req)));
  }
}
