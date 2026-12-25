import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './payroll.service';
import { PayrollService } from './payroll.service';

const M = 'pay.payroll.manage';
const F = 'pay.payroll.finalise';

function file(res: Response, f: { filename: string; content: Buffer }) {
  const ext = f.filename.split('.').pop();
  res.setHeader(
    'Content-Type',
    ext === 'pdf' ? 'application/pdf' : ext === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(f.content);
}

@Controller('payroll')
export class PayrollController {
  constructor(private readonly s: PayrollService) {}

  @Get('components') @RequirePermission(M)
  components(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.components(a, parse(S.instQuery, q).institutionId);
  }

  @Post('components') @RequirePermission(M)
  createComponent(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createComponent(a, parse(S.componentCreate, b));
  }

  @Patch('components/:id') @RequirePermission(M)
  updateComponent(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateComponent(a, parseId(id), parseIfMatch(m), parse(S.componentUpdate, b));
  }

  @Get('structures') @RequirePermission(M)
  structures(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.structures(a, parse(S.instQuery, q).institutionId);
  }

  @Get('staff/:staffId/structures') @RequirePermission(M)
  staffStructures(@Access() a: AccessContext, @Param('staffId') id: string) {
    return this.s.staffStructures(a, parseId(id));
  }

  @Post('staff/:staffId/structures') @RequirePermission(M)
  addStructure(@Access() a: AccessContext, @Param('staffId') id: string, @Body() b: unknown) {
    return this.s.addStructure(a, parseId(id), parse(S.structureCreate, b));
  }

  @Get('runs') @RequirePermission(M)
  runs(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.runs(a, parse(S.instQuery, q).institutionId);
  }

  /** Prepares a draft payroll for a month from today's structures and attendance. */
  @Post('runs') @RequirePermission(M)
  createRun(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createRun(a, parse(S.runCreate, b));
  }

  @Get('runs/:id') @RequirePermission(M, F)
  getRun(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.getRun(a, parseId(id));
  }

  @Post('runs/:id/recalculate') @HttpCode(200) @RequirePermission(M)
  recalculate(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.recalculate(a, parseId(id), parseIfMatch(m));
  }

  @Post('runs/:id/finalise') @HttpCode(200) @RequirePermission(F)
  finalise(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.finalise(a, parseId(id), parseIfMatch(m));
  }

  @Post('runs/:id/cancel') @HttpCode(200) @RequirePermission(M)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancel(a, parseId(id), parseIfMatch(m), parse(S.runCancel, b).reason);
  }

  @Get('runs/:id/register') @RequirePermission(M, F)
  async register(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    return file(res, await this.s.register(a, parseId(id), parse(S.registerQuery, q).format));
  }

  @Get('payslips/:id/pdf') @RequirePermission(M, F)
  async pdf(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return file(res, await this.s.payslipPdf(a, parseId(id)));
  }
}

/** A staff member's own payslips, once payroll is finalised. */
@Controller('me/payslips')
export class MyPayslipsController {
  constructor(private readonly s: PayrollService) {}

  @Get()
  list(@Access() a: AccessContext) {
    return this.s.mine(a);
  }

  @Get(':id/pdf')
  async pdf(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return file(res, await this.s.myPdf(a, parseId(id)));
  }
}
