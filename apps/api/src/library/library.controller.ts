import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import { LibraryLabelsService, labelQuery, labelSheets } from './labels.service';
import * as S from './library.service';
import { LibraryService } from './library.service';

const VIEW = 'lib.catalogue.view';
const MANAGE = 'lib.catalogue.manage';
const DESK = 'lib.circulation.manage';
const CONFIG = 'lib.config.manage';
const FINES = ['lib.fine.collect', 'lib.fine.waive', DESK, 'lib.report.view'];

@Controller('library')
export class LibraryController {
  constructor(private readonly s: LibraryService) {}

  @Get('settings') @RequirePermission(CONFIG, DESK)
  settings(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  /** Creates the settings the first time; afterwards needs If-Match with their version. */
  @Put('settings') @RequirePermission(CONFIG)
  putSettings(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, m ? parseIfMatch(m) : null, parse(S.settingsPut, b));
  }

  @Get('borrowers') @RequirePermission(DESK)
  borrowers(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    const p = parse(z.object({ institutionId: uuid, q: z.string().trim().min(2).max(100) }), q);
    return this.s.findBorrowers(a, p.institutionId, p.q);
  }

  @Get('borrower') @RequirePermission(DESK, 'lib.fine.collect')
  borrower(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getBorrower(a, parse(S.borrowerQuery, q));
  }

  @Post('issue') @RequirePermission(DESK)
  issue(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.issue(a, parse(S.issuePost, b));
  }

  @Post('return') @HttpCode(200) @RequirePermission(DESK)
  return(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.returnCopy(a, parse(S.returnPost, b));
  }

  @Get('report') @RequirePermission('lib.report.view')
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }
}

@Controller('library-policies')
export class LibraryPoliciesController {
  constructor(private readonly s: LibraryService) {}

  @Post() @RequirePermission(CONFIG)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createPolicy(a, parse(S.policyFields, b)));
  }

  @Patch(':id') @RequirePermission(CONFIG)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updatePolicy(a, parseId(id), parseIfMatch(m), parse(S.policyUpdate, b)));
  }
}

@Controller('library-titles')
export class LibraryTitlesController {
  constructor(private readonly s: LibraryService) {}

  @Get() @RequirePermission(VIEW, MANAGE, DESK)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listTitles(a, parse(S.titleQuery, q));
  }

  @Get(':id') @RequirePermission(VIEW, MANAGE, DESK)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getTitle(a, parseId(id)));
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createTitle(a, parse(S.titleFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateTitle(a, parseId(id), parseIfMatch(m), parse(S.titleUpdate, b)));
  }

  @Post(':id/copies') @RequirePermission(MANAGE)
  copies(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addCopies(a, parseId(id), parse(S.copiesPost, b));
  }
}

@Controller('library-copies')
export class LibraryCopiesController {
  constructor(
    private readonly s: LibraryService,
    private readonly labelsS: LibraryLabelsService,
  ) {}

  /** The ready-made label sheets; any other is given by its measurements. */
  @Get('label-sheets') @RequirePermission(MANAGE)
  sheets() {
    return { data: labelSheets() };
  }

  /** Barcode labels for copies, on a ready-made or custom sheet. */
  @Get('labels') @RequirePermission(MANAGE)
  async labels(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const f = await this.labelsS.labels(a, parse(labelQuery, q));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }

  @Get('lookup') @RequirePermission(VIEW, MANAGE, DESK)
  lookup(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    const p = parse(z.object({ institutionId: uuid, accessionNo: z.string().trim().min(1).max(30) }), q);
    return this.s.findCopy(a, p.institutionId, p.accessionNo);
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateCopy(a, parseId(id), parseIfMatch(m), parse(S.copyUpdate, b)));
  }

  @Post(':id/status') @HttpCode(200) @RequirePermission(MANAGE)
  async status(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setCopyStatus(a, parseId(id), parseIfMatch(m), parse(S.copyStatusPost, b)));
  }
}

@Controller('library-loans')
export class LibraryLoansController {
  constructor(private readonly s: LibraryService) {}

  @Get() @RequirePermission(DESK, 'lib.report.view')
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listLoans(a, parse(S.loanQuery, q));
  }

  @Post(':id/renew') @HttpCode(200) @RequirePermission(DESK)
  renew(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.renew(a, parseId(id));
  }

  @Post(':id/lost') @HttpCode(200) @RequirePermission(DESK)
  lost(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.markLost(a, parseId(id), parse(S.lostPost, b ?? {}).note);
  }
}

@Controller('library-reservations')
export class LibraryReservationsController {
  constructor(private readonly s: LibraryService) {}

  @Get() @RequirePermission(DESK)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listReservations(a, parse(S.reservationQuery, q));
  }

  @Post() @RequirePermission(DESK)
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.reserve(a, parse(S.reservePost, b));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(DESK)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.cancelReservation(a, parseId(id), parse(S.reasonPost, b).reason);
  }
}

@Controller('library-fines')
export class LibraryFinesController {
  constructor(private readonly s: LibraryService) {}

  @Get() @RequirePermission(...FINES)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listFines(a, parse(S.fineQuery, q));
  }

  @Post(':id/pay') @HttpCode(200) @RequirePermission('lib.fine.collect')
  pay(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.payFine(a, parseId(id), parseIfMatch(m), parse(S.finePayPost, b));
  }

  @Post(':id/waive') @HttpCode(200) @RequirePermission('lib.fine.waive')
  waive(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.waiveFine(a, parseId(id), parseIfMatch(m), parse(S.reasonPost, b).reason);
  }

  @Get(':id/receipt') @RequirePermission(...FINES)
  receipt(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.receipt(a, parseId(id));
  }
}

/** A student's own library: loans, reservations, fines, the catalogue and digital resources. */
@Controller('me/enrolments/:id/library')
export class MyLibraryController {
  constructor(private readonly s: LibraryService) {}

  @Get() @RequirePermission('portal.self.view')
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myLibrary(a, parseId(id));
  }

  @Get('search') @RequirePermission('portal.self.view')
  search(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.s.mySearch(a, parseId(id), parse(S.searchQuery, q));
  }

  @Post('reservations') @RequirePermission('portal.self.view')
  reserve(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.myReserve(a, parseId(id), parse(z.strictObject({ titleId: uuid }), b).titleId);
  }

  @Post('reservations/:rid/cancel') @HttpCode(200) @RequirePermission('portal.self.view')
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.s.myCancel(a, parseId(id), parseId(rid));
  }

  @Post('loans/:lid/renew') @HttpCode(200) @RequirePermission('portal.self.view')
  renew(@Access() a: AccessContext, @Param('id') id: string, @Param('lid') lid: string) {
    return this.s.myRenew(a, parseId(id), parseId(lid));
  }

  @Get('receipts/:fid') @RequirePermission('portal.self.view')
  receipt(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string) {
    return this.s.myReceipt(a, parseId(id), parseId(fid));
  }
}

/** Staff as borrowers: their own loans and fines wherever they work. Any signed-in user may ask. */
@Controller('me/library')
export class StaffLibraryController {
  constructor(private readonly s: LibraryService) {}

  @Get()
  get(@Access() a: AccessContext) {
    return this.s.staffLibrary(a);
  }

  @Post('loans/:lid/renew') @HttpCode(200)
  renew(@Access() a: AccessContext, @Param('lid') lid: string) {
    return this.s.staffRenew(a, parseId(lid));
  }

  @Get('receipts/:fid')
  receipt(@Access() a: AccessContext, @Param('fid') fid: string) {
    return this.s.staffReceipt(a, parseId(fid));
  }
}
