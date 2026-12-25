import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './reexam.service';

/** A student's papers that can be taken again, and their registrations. */
@Controller('me/enrolments/:id/reexams')
export class MyReexamsController {
  constructor(private readonly s: S.ReexamService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('portal.self.view')
  register(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.register(a, parseId(id), parse(S.myRegisterPost, b));
  }

  @Post(':rid/withdraw') @HttpCode(200) @RequirePermission('portal.self.view')
  withdraw(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.s.withdrawMine(a, parseId(id), parseId(rid));
  }
}

@Controller('reexam-rounds')
export class ReexamRoundsController {
  constructor(private readonly s: S.ReexamService) {}

  @Get() @RequirePermission('exm.result.compute', 'exm.result.view', 'exm.marks.enter_any', 'exm.marks.enter_own')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listRounds(a, parse(S.roundListQuery, q));
  }

  @Post() @RequirePermission('exm.result.compute')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createRound(a, parse(S.roundCreate, b)));
  }

  @Patch(':id') @RequirePermission('exm.result.compute')
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateRound(a, parseId(id), parseIfMatch(m), parse(S.roundUpdate, b)));
  }

  @Post(':id/register-failed') @HttpCode(200) @RequirePermission('exm.result.compute')
  registerFailed(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.registerFailed(a, parseId(id), parse(S.registerFailedPost, b ?? {}).batchId);
  }
}

@Controller('reexam-attempts')
export class ReexamAttemptsController {
  constructor(private readonly s: S.ReexamService) {}

  @Get() @RequirePermission('exm.result.compute', 'exm.result.view', 'exm.marks.approve', 'exm.marks.enter_any', 'exm.marks.enter_own')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listAttempts(a, parse(S.attemptListQuery, q));
  }

  @Post(':id/marks') @HttpCode(200) @RequirePermission('exm.marks.enter_any', 'exm.marks.enter_own')
  async enter(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.enter(a, parseId(id), parseIfMatch(m), parse(S.enterPost, b)));
  }

  @Post(':id/approve') @HttpCode(200) @RequirePermission('exm.marks.approve')
  async approve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.approve(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/withdraw') @HttpCode(200) @RequirePermission('exm.result.compute')
  async withdraw(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.withdraw(a, parseId(id), parseIfMatch(m)));
  }
}
