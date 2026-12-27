import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './early-warning.service';
import { EarlyWarningService } from './early-warning.service';

const ANY = ['ews.flag.view', 'ews.flag.manage', 'ews.flag.own', 'ews.rule.manage'];

@Controller('early-warning')
export class EarlyWarningController {
  constructor(private readonly s: EarlyWarningService) {}

  @Get('rules') @RequirePermission(...ANY)
  rules(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listRules(a, parse(S.institutionQuery, q).institutionId);
  }

  @Post('rules') @RequirePermission('ews.rule.manage')
  createRule(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.createRule(a, parse(S.ruleCreate, b));
  }

  @Patch('rules/:id') @RequirePermission('ews.rule.manage')
  updateRule(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateRule(a, parseId(id), parseIfMatch(m), parse(S.ruleUpdate, b));
  }

  @Post('run') @HttpCode(200) @RequirePermission('ews.rule.manage')
  run(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.runNow(a, parse(S.institutionQuery, b).institutionId);
  }

  @Get('flags') @RequirePermission(...ANY)
  flags(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listFlags(a, parse(S.flagQuery, q));
  }

  @Get('trends') @RequirePermission(...ANY)
  trends(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.trends(a, parse(S.trendQuery, q));
  }

  @Get('flags/:id') @RequirePermission(...ANY)
  flag(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.flag(a, parseId(id));
  }

  @Post('flags/:id/interventions') @RequirePermission('ews.flag.manage', 'ews.flag.own')
  intervene(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addIntervention(a, parseId(id), parse(S.interventionCreate, b));
  }

  @Post('flags/:id/close') @HttpCode(200) @RequirePermission('ews.flag.manage', 'ews.flag.own')
  close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.close(a, parseId(id), parseIfMatch(m), parse(S.flagClose, b).outcome);
  }

  @Get('staff') @RequirePermission('ews.mentor.manage')
  staff(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.staff(a, parse(S.institutionQuery, q).institutionId);
  }

  @Get('mentors') @RequirePermission('ews.mentor.manage', 'ews.flag.view', 'ews.flag.manage')
  mentees(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.mentees(a, parse(S.mentorQuery, q).batchId);
  }

  @Put('mentors') @RequirePermission('ews.mentor.manage')
  assign(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.assignMentor(a, parse(S.mentorPut, b));
  }

  @Delete('mentors/:enrolmentId') @HttpCode(204) @RequirePermission('ews.mentor.manage')
  async unassign(@Access() a: AccessContext, @Param('enrolmentId') id: string) {
    await this.s.removeMentor(a, parseId(id));
  }
}

@Controller('me/enrolments/:id/flags')
export class MyFlagsController {
  constructor(private readonly s: EarlyWarningService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }
}
