import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './revaluation.service';

/** A student's revaluable marks and requests. */
@Controller('me/enrolments/:id/revaluations')
export class MyRevaluationsController {
  constructor(private readonly s: S.RevaluationService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('portal.self.view')
  request(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.request(a, parseId(id), parse(S.requestPost, b));
  }

  @Post(':rid/withdraw') @HttpCode(200) @RequirePermission('portal.self.view')
  withdraw(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.s.withdraw(a, parseId(id), parseId(rid));
  }
}

@Controller('revaluations')
export class RevaluationsController {
  constructor(private readonly s: S.RevaluationService) {}

  @Get() @RequirePermission('exm.result.compute', 'exm.result.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.listQuery, q));
  }

  @Post(':id/decide') @HttpCode(200) @RequirePermission('exm.result.compute')
  async decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.decide(a, parseId(id), parseIfMatch(m), parse(S.decidePost, b)));
  }

  @Post(':id/reject') @HttpCode(200) @RequirePermission('exm.result.compute')
  async reject(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.reject(a, parseId(id), parseIfMatch(m), parse(S.rejectPost, b).note));
  }
}
