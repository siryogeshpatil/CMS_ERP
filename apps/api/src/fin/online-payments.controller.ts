import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, Public, RequirePermission } from '../auth/decorators';
import { parse, parseId } from '../common/validation';
import { Problem } from '../common/problem';
import * as S from './online-payments.service';

/** A member of staff pays a library fine from My library. */
@Controller('me/library')
export class StaffOnlinePaymentsController {
  constructor(private readonly s: S.OnlinePaymentsService) {}

  @Post('fines/:fid/pay') @HttpCode(200)
  pay(@Access() a: AccessContext, @Param('fid') fid: string) {
    return this.s.startStaffFine(a, parseId(fid));
  }
}

/** The student pays from the portal. */
@Controller('me')
export class MyOnlinePaymentsController {
  constructor(private readonly s: S.OnlinePaymentsService) {}

  @Post('enrolments/:id/invoices/:iid/pay') @HttpCode(200) @RequirePermission('portal.self.view')
  pay(@Access() a: AccessContext, @Param('id') id: string, @Param('iid') iid: string, @Body() b: unknown) {
    return this.s.start(a, parseId(id), parseId(iid), parse(S.startPost, b).amount);
  }

  @Post('enrolments/:id/library/fines/:fid/pay') @HttpCode(200) @RequirePermission('portal.self.view')
  payFine(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string) {
    return this.s.startFine(a, parseId(id), parseId(fid));
  }

  @Get('enrolments/:id/online-payments') @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.list(a, parseId(id));
  }

  @Post('alumni/:id/contributions/:cid/pay') @HttpCode(200) @RequirePermission('alu.self.view')
  payGift(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string) {
    return this.s.startGift(a, parseId(id), parseId(cid));
  }

  @Post('alumni/:id/give') @HttpCode(200) @RequirePermission('alu.self.view')
  give(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.giveOnline(a, parseId(id), parse(S.givePost, b));
  }

  @Get('alumni/:id/online-payments') @RequirePermission('alu.self.view')
  gifts(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.giftList(a, parseId(id));
  }

  @Get('online-payments/:id')
  one(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.one(a, parseId(id));
  }
}

/** The gateway: signed messages, so no session is needed. */
@Controller('payments')
export class GatewayController {
  constructor(private readonly s: S.OnlinePaymentsService) {}

  @Public() @Post('razorpay/callback') @HttpCode(200)
  callback(@Body() b: unknown) {
    return this.s.callback(parse(S.callbackPost, b));
  }

  @Public() @Post('razorpay/webhook') @HttpCode(200)
  webhook(@Req() req: Request, @Headers('x-razorpay-signature') sig: string | undefined) {
    if (!Buffer.isBuffer(req.body)) throw new Problem(400, 'bad-request', 'Expected the raw webhook body');
    return this.s.webhook(req.body, sig);
  }

  /** The pretend gateway page, on a local machine only. */
  @Get('dev/:id')
  devDetail(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.devDetail(a, parseId(id));
  }

  @Post('dev/:id/pay') @HttpCode(200)
  devPay(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.devPay(a, parseId(id));
  }
}

/** The fee office follows online payments and checks a stuck one with the gateway. */
@Controller('online-payments')
export class OnlinePaymentsController {
  constructor(private readonly s: S.OnlinePaymentsService) {}

  @Get() @RequirePermission('fin.invoice.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listForOffice(a, parse(S.onlineQuery, q));
  }

  @Post(':id/check') @HttpCode(200) @RequirePermission('fin.payment.record')
  check(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.check(a, parseId(id));
  }
}
