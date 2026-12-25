import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './fees.service';
import { FeesService } from './fees.service';

const CONFIG = 'fin.config.manage';
const VIEW = 'fin.invoice.view';
const inst = z.object({ institutionId: uuid.optional() });

@Controller('fee-heads')
export class FeeHeadsController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(CONFIG, VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listHeads(a, parse(inst, q).institutionId);
  }

  @Post() @RequirePermission(CONFIG)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createHead(a, parse(S.headFields, b)));
  }

  @Patch(':id') @RequirePermission(CONFIG)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateHead(a, parseId(id), parseIfMatch(m), parse(S.headUpdate, b)));
  }
}

/** An institution's fee settings: the approval workflow fee relief goes through. */
@Controller('fee-settings')
export class FeeSettingsController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(CONFIG, VIEW)
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Put() @RequirePermission(CONFIG)
  put(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, m ? parseIfMatch(m) : null, parse(S.feeSettingsPut, b));
  }
}

/** Scholarships, freeships, discounts and concessions. */
@Controller('fee-schemes')
export class FeeSchemesController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(CONFIG, VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listSchemes(a, parse(inst, q).institutionId);
  }

  @Post() @RequirePermission(CONFIG)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createScheme(a, parse(S.schemeFields, b)));
  }

  @Patch(':id') @RequirePermission(CONFIG)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateScheme(a, parseId(id), parseIfMatch(m), parse(S.schemeUpdate, b)));
  }
}

@Controller('fee-structures')
export class FeeStructuresController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(CONFIG, VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listStructures(a, parse(z.object({ institutionId: uuid.optional(), batchId: uuid.optional() }), q));
  }

  @Get(':id') @RequirePermission(CONFIG, VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getStructure(a, parseId(id)));
  }

  @Post() @RequirePermission(CONFIG)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createStructure(a, parse(S.structureFields, b)));
  }

  @Patch(':id') @RequirePermission(CONFIG)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateStructure(a, parseId(id), parseIfMatch(m), parse(S.structureUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(CONFIG)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeStructure(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/lines') @HttpCode(200) @RequirePermission(CONFIG)
  async lines(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setLines(a, parseId(id), parseIfMatch(m), parse(S.linesPost, b).lines));
  }

  @Put(':id/instalments') @RequirePermission(CONFIG)
  async instalments(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setInstalments(a, parseId(id), parseIfMatch(m), parse(S.instalmentsPut, b).instalments));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(CONFIG)
  async publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStructureStatus(a, parseId(id), parseIfMatch(m), 'published'));
  }

  @Post(':id/archive') @HttpCode(200) @RequirePermission(CONFIG)
  async archive(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStructureStatus(a, parseId(id), parseIfMatch(m), 'archived'));
  }

  @Post(':id/invoices') @HttpCode(200) @RequirePermission(CONFIG)
  raise(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.raiseInvoices(a, parseId(id));
  }
}

@Controller('fee-invoices')
export class FeeInvoicesController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listInvoices(a, parse(S.invoiceQuery, q));
  }

  @Get(':id') @RequirePermission(VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getInvoice(a, parseId(id)));
  }

  @Patch(':id') @RequirePermission('fin.invoice.manage')
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateInvoice(a, parseId(id), parseIfMatch(m), parse(S.invoiceUpdate, b).dueDate));
  }

  @Put(':id/instalments/:seq') @RequirePermission('fin.invoice.manage')
  async moveInstalment(@Access() a: AccessContext, @Param('id') id: string, @Param('seq') seq: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    const n = parse(z.object({ seq: z.coerce.number().int().min(1).max(24) }), { seq }).seq;
    return withEtag(res, await this.s.moveInstalment(a, parseId(id), n, parse(S.instalmentDatePut, b).dueDate));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('fin.invoice.manage')
  async cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.cancelInvoice(a, parseId(id), parseIfMatch(m), parse(S.reasonPost, b).reason));
  }

  @Post(':id/payments') @RequirePermission('fin.payment.record')
  pay(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.recordPayment(a, parseId(id), parse(S.paymentPost, b));
  }

  @Get(':id/scheme-amount') @RequirePermission('fin.concession.request')
  preview(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.s.previewScheme(a, parseId(id), parse(z.object({ schemeId: uuid }), q).schemeId);
  }

  @Post(':id/concessions') @RequirePermission('fin.concession.request')
  async concession(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.requestConcession(a, parseId(id), parse(S.concessionPost, b)));
  }

  @Post(':id/refunds') @RequirePermission('fin.refund.request')
  async refund(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.requestRefund(a, parseId(id), parse(S.refundPost, b)));
  }
}

@Controller('fee-late-fees')
export class FeeLateFeesController {
  constructor(private readonly s: FeesService) {}

  @Post(':id/waive') @HttpCode(200) @RequirePermission('fin.concession.approve')
  async waive(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.waiveLateFee(a, parseId(id), parse(S.reasonPost, b).reason));
  }
}

@Controller('fee-payments')
export class FeePaymentsController {
  constructor(private readonly s: FeesService) {}

  @Get(':id') @RequirePermission(VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.receipt(a, parseId(id));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('fin.payment.cancel')
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.cancelPayment(a, parseId(id), parse(S.reasonPost, b).reason);
  }
}

@Controller('fee-concessions')
export class FeeConcessionsController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listConcessions(a, parse(S.queueQuery, q));
  }

  @Post(':id/decide') @HttpCode(200) @RequirePermission('fin.concession.approve')
  async decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.decideConcession(a, parseId(id), parseIfMatch(m), parse(S.decisionPost, b)));
  }
}

@Controller('fee-refunds')
export class FeeRefundsController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission(VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listRefunds(a, parse(S.queueQuery, q));
  }

  @Post(':id/decide') @HttpCode(200) @RequirePermission('fin.refund.approve')
  async decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.decideRefund(a, parseId(id), parseIfMatch(m), parse(S.decisionPost, b)));
  }
}

@Controller('fees/report')
export class FeesReportController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission('fin.report.view')
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }
}

/** A student's own invoices, with their instalments and late fees, and receipts. */
@Controller('me/enrolments/:id/fees')
export class MyFeesController {
  constructor(private readonly s: FeesService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myFees(a, parseId(id));
  }

  @Get('receipts/:pid') @RequirePermission('portal.self.view')
  receipt(@Access() a: AccessContext, @Param('id') id: string, @Param('pid') pid: string) {
    return this.s.myReceipt(a, parseId(id), parseId(pid));
  }
}
