import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse, parseId } from '../common/validation';
import * as S from './transfers.service';

@Controller('enrolments/:id/transfers')
export class EnrolmentTransfersController {
  constructor(private readonly s: S.TransfersService) {}

  @Post() @RequirePermission('stu.enrolment.status')
  create(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.create(a, parseId(id), parse(S.transferCreate, b));
  }
}

@Controller('transfers')
export class TransfersController {
  constructor(private readonly s: S.TransfersService) {}

  @Get() @RequirePermission('stu.student.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.listQuery, q));
  }

  @Get(':id') @RequirePermission('stu.student.view')
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.get(a, parseId(id));
  }

  @Post(':id/accept') @HttpCode(200) @RequirePermission('stu.enrolment.status')
  accept(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.accept(a, parseId(id), parse(S.acceptPost, b));
  }

  @Post(':id/reject') @HttpCode(200) @RequirePermission('stu.enrolment.status')
  reject(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), 'rejected', parse(S.notePost, b).note);
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('stu.enrolment.status')
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(id), 'cancelled', parse(S.notePost, b).note);
  }
}

@Controller('me/enrolments/:id/credits')
export class MyCreditsController {
  constructor(private readonly s: S.TransfersService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myCredits(a, parseId(id));
  }
}
