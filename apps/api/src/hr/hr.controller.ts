import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './hr.service';
import * as A from './attendance.service';
import { StaffAttendanceService } from './attendance.service';
import { HrService } from './hr.service';
import { StaffCardsService } from './staff-cards.service';

const VIEW = ['hrm.staff.view', 'hrm.staff.manage'];
const MANAGE = 'hrm.staff.manage';
const kindOf = (k: string) => parse(S.recordKind, k);

function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('hr')
export class HrController {
  constructor(private readonly s: HrService) {}

  @Get('settings') @RequirePermission(...VIEW, 'hrm.leave.approve')
  settings(@Query() q: Record<string, unknown>, @Access() a: AccessContext) {
    return this.s.getSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Put('settings') @RequirePermission(MANAGE)
  putSettings(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, m ? parseIfMatch(m) : null, parse(S.settingsPut, b));
  }

  @Get('workload') @RequirePermission('hrm.report.view')
  workload(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.workload(a, parse(S.workloadQuery, q));
  }

  @Get('report') @RequirePermission('hrm.report.view')
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }
}

@Controller('staff')
export class StaffController {
  constructor(private readonly s: HrService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listStaff(a, parse(S.staffQuery, q));
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createStaff(a, parse(S.staffCreate, b)));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getStaff(a, parseId(id), parse(S.yearQuery, q).leaveYear));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateStaff(a, parseId(id), parseIfMatch(m), parse(S.staffUpdate, b)));
  }

  @Post(':id/relieve') @HttpCode(200) @RequirePermission(MANAGE)
  relieve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.relieve(a, parseId(id), parseIfMatch(m), parse(S.relievePost, b));
  }

  @Post(':id/:kind') @RequirePermission(MANAGE)
  addRecord(@Access() a: AccessContext, @Param('id') id: string, @Param('kind') kind: string, @Body() b: unknown) {
    return this.s.addRecord(a, parseId(id), kindOf(kind), b, false);
  }
}

@Controller('staff-records/:kind')
export class StaffRecordsController {
  constructor(private readonly s: HrService) {}

  @Patch(':id') @RequirePermission(MANAGE)
  update(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateRecord(a, kindOf(kind), parseId(id), parseIfMatch(m), b, false);
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeRecord(a, kindOf(kind), parseId(id), parseIfMatch(m), false);
  }

  @Post(':id/verify') @HttpCode(200) @RequirePermission(MANAGE)
  verify(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.verifyRecord(a, kindOf(kind), parseId(id), parseIfMatch(m), parse(z.strictObject({ verified: z.boolean() }), b).verified);
  }

  /** The file is the request body, with its name in X-File-Name. */
  @Post(':id/file') @HttpCode(200) @RequirePermission(MANAGE)
  attach(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.attachRecordFile(a, kindOf(kind), parseId(id), parseIfMatch(m), req.body, name, false);
  }

  @Get(':id/file') @RequirePermission(...VIEW)
  async file(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.recordFile(a, kindOf(kind), parseId(id), false));
  }
}

@Controller('leave-types')
export class LeaveTypesController {
  constructor(private readonly s: HrService) {}

  @Get() @RequirePermission(...VIEW, 'hrm.leave.approve', 'hrm.report.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listLeaveTypes(a, parse(z.object({ institutionId: uuid.optional() }), q).institutionId);
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createLeaveType(a, parse(S.leaveTypeFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateLeaveType(a, parseId(id), parseIfMatch(m), parse(S.leaveTypeUpdate, b)));
  }
}

@Controller('leave-year-end')
export class LeaveYearEndController {
  constructor(private readonly s: HrService) {}

  @Get() @RequirePermission(MANAGE)
  preview(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    const x = parse(S.yearEndQuery, q);
    return this.s.yearEnd(a, x.institutionId, x.leaveYear);
  }

  @Post() @HttpCode(200) @RequirePermission(MANAGE)
  close(@Access() a: AccessContext, @Body() b: unknown) {
    const x = parse(S.yearEndClose, b);
    return this.s.closeYear(a, x.institutionId, x.leaveYear);
  }
}

@Controller('leave-adjustments')
export class LeaveAdjustmentsController {
  constructor(private readonly s: HrService) {}

  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.addAdjustment(a, parse(S.adjustmentPost, b));
  }
}

@Controller('leave-requests')
export class LeaveRequestsController {
  constructor(private readonly s: HrService) {}

  @Get() @RequirePermission(...VIEW, 'hrm.leave.approve')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listLeave(a, parse(S.leaveQuery, q));
  }

  /** HR enters leave for a staff member, for example leave taken without applying first. */
  @Post() @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.applyOnBehalf(a, parse(S.leaveOnBehalf, b));
  }

  @Post(':id/decide') @HttpCode(200) @RequirePermission('hrm.leave.approve')
  decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decideLeave(a, parseId(id), parseIfMatch(m), parse(S.decision, b));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('hrm.leave.approve', MANAGE)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancelLeave(a, parseId(id), parseIfMatch(m), parse(S.reasonPost, b).reason);
  }

  @Post(':id/file') @HttpCode(200) @RequirePermission(MANAGE)
  attach(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.attachLeaveFile(a, parseId(id), req.body, name, false);
  }

  @Get(':id/file') @RequirePermission(...VIEW, 'hrm.leave.approve')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.leaveFile(a, parseId(id), false));
  }
}

@Controller('appraisal-cycles')
export class AppraisalCyclesController {
  constructor(private readonly s: HrService) {}

  @Get() @RequirePermission(...VIEW, 'hrm.appraisal.review')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listCycles(a, parse(z.object({ institutionId: uuid.optional() }), q).institutionId);
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createCycle(a, parse(S.cycleCreate, b)));
  }

  @Get(':id') @RequirePermission(...VIEW, 'hrm.appraisal.review')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getCycle(a, parseId(id)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateCycle(a, parseId(id), parseIfMatch(m), parse(S.cycleUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeCycle(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/open') @HttpCode(200) @RequirePermission(MANAGE)
  open(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setCycleStatus(a, parseId(id), parseIfMatch(m), 'open');
  }

  @Post(':id/close') @HttpCode(200) @RequirePermission(MANAGE)
  close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setCycleStatus(a, parseId(id), parseIfMatch(m), 'closed');
  }
}

@Controller('appraisals')
export class AppraisalsController {
  constructor(private readonly s: HrService) {}

  @Get(':id') @RequirePermission('hrm.appraisal.review', MANAGE)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getAppraisal(a, parseId(id)));
  }

  @Post(':id/review') @HttpCode(200) @RequirePermission('hrm.appraisal.review')
  review(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.reviewAppraisal(a, parseId(id), parseIfMatch(m), parse(S.review, b));
  }
}

/** A staff member's own HR: profile, records, leave and appraisals, at each institution where they work. */
@Controller('me/hr')
export class MyHrController {
  constructor(private readonly s: HrService) {}

  @Get()
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.mine(a, parse(S.yearQuery, q).leaveYear);
  }

  @Patch(':staffId/profile')
  profile(@Access() a: AccessContext, @Param('staffId') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateOwnProfile(a, parseId(id), parseIfMatch(m), parse(S.selfProfile, b));
  }

  @Post(':staffId/records/:kind')
  addRecord(@Access() a: AccessContext, @Param('staffId') id: string, @Param('kind') kind: string, @Body() b: unknown) {
    return this.s.addRecord(a, parseId(id), kindOf(kind), b, true);
  }

  @Patch('records/:kind/:id')
  updateRecord(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateRecord(a, kindOf(kind), parseId(id), parseIfMatch(m), b, true);
  }

  @Delete('records/:kind/:id') @HttpCode(204)
  async removeRecord(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeRecord(a, kindOf(kind), parseId(id), parseIfMatch(m), true);
  }

  @Post('records/:kind/:id/file') @HttpCode(200)
  attachRecordFile(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.attachRecordFile(a, kindOf(kind), parseId(id), parseIfMatch(m), req.body, name, true);
  }

  @Get('records/:kind/:id/file')
  async recordFile(@Access() a: AccessContext, @Param('kind') kind: string, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.recordFile(a, kindOf(kind), parseId(id), true));
  }

  @Post('leave/:id/file') @HttpCode(200)
  attachLeaveFile(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.attachLeaveFile(a, parseId(id), req.body, name, true);
  }

  @Get('leave/:id/file')
  async leaveFile(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.leaveFile(a, parseId(id), true));
  }

  @Post(':staffId/leave')
  applyLeave(@Access() a: AccessContext, @Param('staffId') id: string, @Body() b: unknown) {
    return this.s.applyLeave(a, parseId(id), parse(S.leaveApply, b));
  }

  @Post('leave/:id/withdraw') @HttpCode(200)
  withdraw(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.withdrawLeave(a, parseId(id));
  }

  @Put(':staffId/appraisals/:cycleId')
  appraisal(@Access() a: AccessContext, @Param('staffId') id: string, @Param('cycleId') cid: string, @Body() b: unknown) {
    return this.s.saveOwnAppraisal(a, parseId(id), parseId(cid), parse(S.selfAppraisal, b));
  }

  @Post('appraisals/:id/acknowledge') @HttpCode(200)
  acknowledge(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.acknowledgeAppraisal(a, parseId(id), parse(S.acknowledge, b).comment);
  }
}

@Controller('staff-attendance')
export class StaffAttendanceController {
  constructor(private readonly s: StaffAttendanceService) {}

  @Get() @RequirePermission('hrm.attendance.mark', 'hrm.staff.view', 'hrm.staff.manage')
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.register(a, parse(A.registerQuery, q));
  }

  /** Marks one day for some or all staff; changing a mark already made needs a reason. */
  @Put() @RequirePermission('hrm.attendance.mark')
  put(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.mark(a, parse(A.marksPut, b));
  }
}

/** A staff member's own attendance by month. */
@Controller('me/staff-attendance')
export class MyStaffAttendanceController {
  constructor(private readonly s: StaffAttendanceService) {}

  @Get()
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.mine(a, parse(A.myQuery, q));
  }
}

function pdf(res: Response, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(f.content);
}

/** Staff identity cards and the photo HR keeps for them. */
@Controller()
export class StaffCardsController {
  constructor(private readonly s: StaffCardsService) {}

  /** HR: everyone working at an institution, or one department, one card a page. */
  @Get('staff-identity-cards') @RequirePermission(...VIEW)
  async all(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { institutionId, departmentId } = parse(z.strictObject({ institutionId: uuid, departmentId: uuid.optional() }), q);
    return pdf(res, await this.s.forInstitution(a, institutionId, departmentId));
  }

  @Get('staff/:id/identity-card') @RequirePermission(...VIEW)
  async one(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.forStaff(a, parseId(id)));
  }

  /** The photo is the request body: a JPEG or PNG. */
  @Post('staff/:id/photo') @HttpCode(200) @RequirePermission(MANAGE)
  photo(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.setPhoto(a, parseId(id), parseIfMatch(m), req.body, name);
  }

  @Get('staff/:id/photo') @RequirePermission(...VIEW)
  async getPhoto(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.photo(a, parseId(id));
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(f.content);
  }

  /** The staff member's own card. */
  @Get('me/hr/:staffId/identity-card')
  async mine(@Access() a: AccessContext, @Param('staffId') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.mine(a, parseId(id)));
  }
}
