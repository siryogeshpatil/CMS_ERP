import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './claims.service';
import { ClaimsService } from './claims.service';

const MANAGE = 'fin.claim.manage';
const VIEW = ['fin.claim.manage', 'fin.invoice.view', 'fin.report.view'];

/** Government reimbursement claims for freeships and scholarships. */
@Controller()
export class FeeClaimsController {
  constructor(private readonly s: ClaimsService) {}

  @Get('fee-claims') @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.claimListQuery, q));
  }

  @Get('fee-claims/candidates') @RequirePermission(...VIEW)
  candidates(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.candidates(a, parse(S.candidateQuery, q));
  }

  @Get('fee-claims/:id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Post('fee-claims') @RequirePermission(MANAGE)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.claimCreate, b));
  }

  @Delete('fee-claims/:id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post('fee-claims/:id/lines') @HttpCode(200) @RequirePermission(MANAGE)
  addLines(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addLines(a, parseId(id), parse(S.linesAdd, b).concessionIds);
  }

  @Delete('fee-claim-lines/:id') @RequirePermission(MANAGE)
  removeLine(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeLine(a, parseId(id), parseIfMatch(m));
  }

  @Post('fee-claims/:id/submit') @HttpCode(200) @RequirePermission(MANAGE)
  submit(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.submit(a, parseId(id), parseIfMatch(m), parse(S.claimSubmit, b));
  }

  @Post('fee-claims/:id/close') @HttpCode(200) @RequirePermission(MANAGE)
  close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setStatus(a, parseId(id), parseIfMatch(m), 'closed');
  }

  @Post('fee-claims/:id/reopen') @HttpCode(200) @RequirePermission(MANAGE)
  reopen(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setStatus(a, parseId(id), parseIfMatch(m), 'submitted');
  }

  @Post('fee-claim-lines/:id/decision') @HttpCode(200) @RequirePermission(MANAGE)
  decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), parseIfMatch(m), parse(S.lineDecision, b));
  }

  @Post('fee-claims/:id/sanction-rest') @HttpCode(200) @RequirePermission(MANAGE)
  sanctionRest(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.sanctionRest(a, parseId(id), parse(S.sanctionRest, b).decidedOn);
  }

  @Post('fee-claims/:id/receipts') @HttpCode(200) @RequirePermission(MANAGE)
  addReceipt(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addReceipt(a, parseId(id), parse(S.receiptCreate, b));
  }

  @Post('fee-claim-lines/:id/recover') @HttpCode(200) @RequirePermission(MANAGE)
  recover(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.recover(a, parseId(id), parse(S.recoveryCreate, b));
  }

  @Post('fee-claim-receipts/:id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  cancelReceipt(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.cancelReceipt(a, parseId(id), parseIfMatch(m), parse(S.receiptCancel, b).reason);
  }
}
