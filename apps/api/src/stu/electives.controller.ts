import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './electives.service';

const strip = <T extends { target?: unknown }>({ target: _t, ...rest }: T) => rest;

@Controller('subjects/:id/prerequisites')
export class PrerequisitesController {
  constructor(private readonly s: S.ElectivesService) {}

  @Get() @RequirePermission('acad.subject.view')
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.prerequisites(a, parseId(id));
  }

  @Put() @RequirePermission('acad.subject.manage')
  put(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.putPrerequisites(a, parseId(id), parse(S.prerequisitesPut, b));
  }
}

/** When a batch chooses the electives of a period, and who chose what. */
@Controller('elective-windows')
export class ElectiveWindowsController {
  constructor(private readonly s: S.ElectivesService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listWindows(a, parse(S.windowListQuery, q));
  }

  @Post() @RequirePermission('stu.enrolment.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown) {
    return strip(await this.s.createWindow(a, parse(S.windowCreate, b)));
  }

  @Get(':id') @RequirePermission('stu.student.view')
  async get(@Access() a: AccessContext, @Param('id') id: string) {
    return strip(await this.s.getWindow(a, parseId(id)));
  }

  @Patch(':id') @RequirePermission('stu.enrolment.manage')
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return strip(await this.s.updateWindow(a, parseId(id), parseIfMatch(m), parse(S.windowUpdate, b)));
  }

  @Post(':id/withdraw-subject') @HttpCode(200) @RequirePermission('stu.enrolment.manage')
  async withdrawSubject(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return strip(await this.s.withdrawSubject(a, parseId(id), parse(S.subjectWithdrawPost, b)));
  }

  @Post(':id/subjects/:sid/reoffer') @HttpCode(200) @RequirePermission('stu.enrolment.manage')
  async reoffer(@Access() a: AccessContext, @Param('id') id: string, @Param('sid') sid: string) {
    return strip(await this.s.reofferSubject(a, parseId(id), parseId(sid)));
  }

  @Post(':id/registrations') @HttpCode(200) @RequirePermission('stu.enrolment.manage')
  async register(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return strip(await this.s.registerStudent(a, parseId(id), parse(S.officeRegisterPost, b)));
  }
}

@Controller('subject-registrations')
export class SubjectRegistrationsController {
  constructor(private readonly s: S.ElectivesService) {}

  @Post(':id/withdraw') @HttpCode(200) @RequirePermission('stu.enrolment.manage')
  async withdraw(@Access() a: AccessContext, @Param('id') id: string) {
    return strip(await this.s.withdraw(a, parseId(id)));
  }
}

/** The student's own elective choices. */
@Controller('me/enrolments/:id/electives')
export class MyElectivesController {
  constructor(private readonly s: S.ElectivesService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('portal.self.view')
  register(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.registerMine(a, parseId(id), parse(S.myRegisterPost, b));
  }

  @Post(':rid/drop') @HttpCode(200) @RequirePermission('portal.self.view')
  drop(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.s.dropMine(a, parseId(id), parseId(rid));
  }

  /** Joins the waitlist of a full elective; body as for registering. */
  @Post('waitlist') @HttpCode(200) @RequirePermission('portal.self.view')
  join(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.joinWaitlist(a, parseId(id), parse(S.myRegisterPost, b));
  }

  @Post('waitlist/:wid/leave') @HttpCode(200) @RequirePermission('portal.self.view')
  leave(@Access() a: AccessContext, @Param('id') id: string, @Param('wid') wid: string) {
    return this.s.leaveWaitlist(a, parseId(id), parseId(wid));
  }
}
