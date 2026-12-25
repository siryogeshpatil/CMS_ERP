import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as P from './filings.service';
import { PayrollFilingsService } from './filings.service';
import * as S from './payroll.service';
import { PayrollService } from './payroll.service';
import * as T from './tax';
import { PayrollTaxService } from './tax.service';

const M = 'pay.payroll.manage';
const F = 'pay.payroll.finalise';

function file(res: Response, f: { filename: string; content: Buffer }) {
  const ext = f.filename.split('.').pop();
  res.setHeader(
    'Content-Type',
    ext === 'pdf' ? 'application/pdf' : ext === 'csv' ? 'text/csv; charset=utf-8' : ext === 'txt' ? 'text/plain; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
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

/** PF, ESI and TDS details and files, and the bank salary file, for a finalised payroll. */
@Controller('payroll')
export class PayrollFilingsController {
  constructor(private readonly s: PayrollFilingsService) {}

  @Get('statutory') @RequirePermission(M)
  statutory(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.statutory(a, parse(S.instQuery, q).institutionId);
  }

  @Put('statutory') @RequirePermission(M)
  saveStatutory(@Access() a: AccessContext, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.saveStatutory(a, parseIfMatch(m), parse(P.statutoryFields, b));
  }

  @Get('staff-accounts') @RequirePermission(M)
  accounts(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.accounts(a, parse(S.instQuery, q).institutionId);
  }

  @Put('staff/:staffId/account') @RequirePermission(M)
  saveAccount(@Access() a: AccessContext, @Param('staffId') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.saveAccount(a, parseId(id), parseIfMatch(m), parse(P.accountFields, b));
  }

  @Get('runs/:id/filings') @RequirePermission(M, F)
  filings(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.summary(a, parseId(id));
  }

  @Get('runs/:id/filings/:kind') @RequirePermission(M, F)
  async download(
    @Access() a: AccessContext,
    @Param('id') id: string,
    @Param('kind') kind: string,
    @Query() q: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const k = parse(z.enum(P.filingKinds), kind);
    return file(res, await this.s.download(a, parseId(id), k, parse(P.filingQuery, q).format));
  }
}

/** Income tax rules per financial year and regime, and who has declared what. */
@Controller('payroll')
export class PayrollTaxController {
  constructor(private readonly s: PayrollTaxService) {}

  @Get('tax-rules') @RequirePermission(M)
  rules(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.rules(a, parse(S.instQuery, q).institutionId);
  }

  @Post('tax-rules') @RequirePermission(M)
  createRule(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createRule(a, parse(T.taxRuleCreate, b));
  }

  @Patch('tax-rules/:id') @RequirePermission(M)
  updateRule(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateRule(a, parseId(id), parseIfMatch(m), parse(T.taxRuleUpdate, b));
  }

  @Get('tax-declarations') @RequirePermission(M)
  declarations(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    const x = parse(S.instQuery.extend({ fyStart: z.iso.date() }), q);
    return this.s.declarations(a, x.institutionId, x.fyStart);
  }
}

/** A staff member's own tax declaration. */
@Controller('me/tax')
export class MyTaxController {
  constructor(private readonly s: PayrollTaxService) {}

  @Get()
  mine(@Access() a: AccessContext) {
    return this.s.mine(a);
  }

  @Put(':staffId')
  declare(@Access() a: AccessContext, @Param('staffId') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.declare(a, parseId(id), parseIfMatch(m), parse(T.declarationFields, b));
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
