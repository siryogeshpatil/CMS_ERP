import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './plans.schemas';
import { PlansService } from './plans.service';

const SEE = ['tt.plan.own', 'tt.plan.approve', 'tt.timetable.view'];
const OWN = 'tt.plan.own';

@Controller()
export class PlansController {
  constructor(private readonly s: PlansService) {}

  /** Classes with the state and progress of their teaching plans (mine=true for one's own). */
  @Get('teaching-plans') @RequirePermission(...SEE)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.planListQuery, q));
  }

  @Get('teaching-assignments/:id/plan') @RequirePermission(...SEE)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Post('teaching-assignments/:id/plan') @RequirePermission(OWN)
  create(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.create(a, parseId(id));
  }

  @Post('teaching-assignments/:id/plan/copy') @HttpCode(200) @RequirePermission(OWN)
  copy(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.copyFrom(a, parseId(id), parse(S.planCopy, b).fromPlanId);
  }

  @Post('teaching-plans/:id/items') @RequirePermission(OWN)
  addItem(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addItem(a, parseId(id), parse(S.itemCreate, b));
  }

  @Patch('teaching-plan-items/:id') @RequirePermission(OWN)
  updateItem(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateItem(a, parseId(id), parseIfMatch(m), parse(S.itemUpdate, b));
  }

  @Delete('teaching-plan-items/:id') @RequirePermission(OWN)
  removeItem(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.removeItem(a, parseId(id), parseIfMatch(m));
  }

  @Post('teaching-plans/:id/submit') @HttpCode(200) @RequirePermission(OWN)
  submit(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.submit(a, parseId(id), parseIfMatch(m));
  }

  @Post('teaching-plans/:id/revise') @HttpCode(200) @RequirePermission(OWN)
  revise(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.revise(a, parseId(id), parseIfMatch(m));
  }

  @Post('teaching-plans/:id/approve') @HttpCode(200) @RequirePermission('tt.plan.approve')
  approve(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.decide(a, parseId(id), parseIfMatch(m), 'approved', null);
  }

  @Post('teaching-plans/:id/return') @HttpCode(200) @RequirePermission('tt.plan.approve')
  giveBack(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), parseIfMatch(m), 'returned', parse(S.returnPlan, b).note);
  }
}
