import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './attendance.schemas';
import { AttendanceService } from './attendance.service';

type Q = Record<string, unknown>;

@Controller('attendance-status-codes')
export class StatusCodesController {
  constructor(private readonly s: AttendanceService) {}

  @Get() @RequirePermission('att.settings.manage', 'att.mark.own', 'att.mark.any', 'att.report.view', 'att.correction.request')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listStatusCodes(a, { ...parse(S.statusCodeListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('att.settings.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createStatusCode(a, parse(S.statusCodeCreate, b)));
  }

  @Patch(':id') @RequirePermission('att.settings.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateStatusCode(a, parseId(id), parseIfMatch(m), parse(S.statusCodeUpdate, b)));
  }
}

@Controller()
export class AttendanceController {
  constructor(private readonly s: AttendanceService) {}

  @Get('attendance-settings/:institutionId') @RequirePermission('att.settings.manage', 'tt.timetable.view')
  settings(@Access() a: AccessContext, @Param('institutionId') id: string) {
    return this.s.getSettings(a, parseId(id));
  }

  @Put('attendance-settings/:institutionId') @RequirePermission('att.settings.manage')
  putSettings(@Access() a: AccessContext, @Param('institutionId') id: string, @Body() b: unknown) {
    return this.s.putSettings(a, parseId(id), parse(S.settingsPut, b));
  }

  @Get('lectures/:id/attendance') @RequirePermission('att.mark.own', 'att.mark.any', 'att.report.view', 'att.correction.approve')
  register(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.register(a, parseId(id));
  }

  @Put('lectures/:id/attendance') @RequirePermission('att.mark.own', 'att.mark.any')
  mark(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.mark(a, parseId(id), parse(S.markAttendance, b));
  }

  @Get('attendance-corrections') @RequirePermission('att.correction.request', 'att.correction.approve', 'att.mark.any')
  corrections(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listCorrections(a, { ...parse(S.correctionListQuery, q), ...parsePage(q) });
  }

  @Post('attendance-corrections') @RequirePermission('att.correction.request', 'att.mark.any')
  async request(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.requestCorrection(a, parse(S.correctionCreate, b)));
  }

  @Post('attendance-corrections/:id/decision') @HttpCode(200) @RequirePermission('att.correction.approve')
  async decide(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const d = parse(S.correctionDecision, b);
    return withEtag(res, await this.s.decideCorrection(a, parseId(id), parseIfMatch(m), d.decision, d.note));
  }

  @Get('attendance/summary') @RequirePermission('att.report.view', 'att.mark.own')
  summary(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.summary(a, parse(S.summaryQuery, q));
  }

  @Get('attendance/defaulters') @RequirePermission('att.report.view')
  defaulters(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.defaulters(a, parse(S.defaulterQuery, q));
  }

  @Post('attendance/alerts') @HttpCode(200) @RequirePermission('att.alert.send')
  alerts(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.sendAlerts(a, parse(S.alertSend, b));
  }

  @Get('enrolments/:id/attendance') @RequirePermission('att.report.view', 'stu.student.view')
  enrolment(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.enrolmentAttendance(a, parseId(id));
  }
}
