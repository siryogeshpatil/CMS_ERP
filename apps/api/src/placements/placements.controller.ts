import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './placements.service';
import { PlacementsService } from './placements.service';

const VIEW = ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'];
const MANAGE = 'plc.drive.manage';
const SELECT = 'plc.selection.manage';

function download(res: Response, f: { mediaType: string; name: string; content: Buffer }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('placements')
export class PlacementsController {
  constructor(private readonly s: PlacementsService) {}

  @Get('settings') @RequirePermission(...VIEW)
  settings(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Put('settings') @RequirePermission(MANAGE)
  putSettings(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, m ? parseIfMatch(m) : null, parse(S.settingsPut, b));
  }

  @Get('report') @RequirePermission('plc.report.view')
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }
}

@Controller('placement-employers')
export class PlacementEmployersController {
  constructor(private readonly s: PlacementsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listEmployers(a, parse(z.object({ institutionId: uuid.optional() }), q).institutionId);
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createEmployer(a, parse(S.employerFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateEmployer(a, parseId(id), parseIfMatch(m), parse(S.employerUpdate, b)));
  }
}

@Controller('placement-drives')
export class PlacementDrivesController {
  constructor(private readonly s: PlacementsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listDrives(a, parse(S.driveQuery, q));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getDrive(a, parseId(id)));
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createDrive(a, parse(S.driveFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateDrive(a, parseId(id), parseIfMatch(m), parse(S.driveUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeDrive(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(MANAGE)
  publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.publishDrive(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/close') @HttpCode(200) @RequirePermission(MANAGE)
  close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setDriveStatus(a, parseId(id), parseIfMatch(m), 'closed');
  }

  @Post(':id/reopen') @HttpCode(200) @RequirePermission(MANAGE)
  reopen(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setDriveStatus(a, parseId(id), parseIfMatch(m), 'open');
  }

  @Post(':id/complete') @HttpCode(200) @RequirePermission(MANAGE)
  complete(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.setDriveStatus(a, parseId(id), parseIfMatch(m), 'completed');
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.setDriveStatus(a, parseId(id), parseIfMatch(m), 'cancelled', parse(S.reasonPost, b).reason);
  }

  @Get(':id/eligible') @RequirePermission(...VIEW)
  eligible(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.eligible(a, parseId(id));
  }

  @Get(':id/applicants') @RequirePermission(...VIEW)
  applicants(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.applicants(a, parseId(id));
  }

  /** For the employer: only what the students agreed to share. */
  @Get(':id/applicants.csv') @RequirePermission(...VIEW)
  async csv(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.s.applicantsCsv(a, parseId(id));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    return new StreamableFile(Buffer.from(`\uFEFF${f.body}`, 'utf8'));
  }

  @Get(':id/slots') @RequirePermission(...VIEW)
  slots(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.slots(a, parseId(id));
  }

  @Post(':id/slots') @RequirePermission(SELECT)
  createSlot(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.createSlot(a, parseId(id), parse(S.slotFields, b));
  }

  @Post(':id/rounds/:n') @HttpCode(200) @RequirePermission(SELECT)
  round(@Access() a: AccessContext, @Param('id') id: string, @Param('n') n: string, @Body() b: unknown) {
    const round = parse(z.coerce.number().int().min(1).max(10), n);
    return this.s.recordRound(a, parseId(id), round, parse(S.roundPost, b).results);
  }
}

/** Interview slots: booking applicants waiting for the slot's round, or moving them in. */
@Controller('placement-slots')
export class PlacementSlotsController {
  constructor(private readonly s: PlacementsService) {}

  @Delete(':id') @HttpCode(200) @RequirePermission(SELECT)
  remove(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.removeSlot(a, parseId(id));
  }

  @Post(':id/bookings') @HttpCode(200) @RequirePermission(SELECT)
  book(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.book(a, parseId(id), parse(S.bookingPost, b).applicationIds);
  }
}

@Controller('placement-applications')
export class PlacementApplicationsController {
  constructor(private readonly s: PlacementsService) {}

  /** The resume the student applied with. */
  @Get(':id/resume') @RequirePermission(...VIEW)
  async resume(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.applicationResume(a, parseId(id)));
  }

  @Delete(':id/interviews/:n') @HttpCode(200) @RequirePermission(SELECT)
  cancelInterview(@Access() a: AccessContext, @Param('id') id: string, @Param('n') n: string) {
    return this.s.cancelInterview(a, parseId(id), parse(z.coerce.number().int().min(1).max(10), n));
  }

  @Post(':id/offer') @RequirePermission(SELECT)
  offer(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.makeOffer(a, parseId(id), parse(S.offerPost, b));
  }
}

@Controller('placement-offers')
export class PlacementOffersController {
  constructor(private readonly s: PlacementsService) {}

  /** Record the student's answer given outside the portal, or revoke an offer. */
  @Post(':id/decide') @HttpCode(200) @RequirePermission(SELECT)
  decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decideOffer(a, parseId(id), parseIfMatch(m), parse(S.offerDecision, b));
  }

  /** The body is the employer's offer letter itself; X-File-Name carries its URL-encoded name. */
  @Post(':id/letter') @HttpCode(200) @RequirePermission(SELECT)
  attachLetter(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name: string | undefined) {
    return this.s.attachLetter(a, parseId(id), req.body, name);
  }

  @Get(':id/letter') @RequirePermission(...VIEW)
  async letter(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.offerLetter(a, parseId(id)));
  }
}

@Controller('placement-internships')
export class PlacementInternshipsController {
  constructor(private readonly s: PlacementsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listInternships(a, parse(S.internshipQuery, q));
  }

  @Post() @RequirePermission(SELECT)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createInternship(a, parse(S.internshipFields, b)));
  }

  @Patch(':id') @RequirePermission(SELECT)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateInternship(a, parseId(id), parseIfMatch(m), parse(S.internshipUpdate, b)));
  }
}

/** A student's placements: open drives with their eligibility, applications, round results, offers and internships. */
@Controller('me/enrolments/:id/placements')
export class MyPlacementsController {
  constructor(private readonly s: PlacementsService) {}

  @Get() @RequirePermission('portal.self.view')
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post('drives/:did/apply') @RequirePermission('portal.self.view')
  apply(@Access() a: AccessContext, @Param('id') id: string, @Param('did') did: string, @Body() b: unknown) {
    const v = parse(z.strictObject({ consent: z.literal(true), resumeId: uuid.nullable().default(null) }), b);
    return this.s.apply(a, parseId(id), parseId(did), v.consent, v.resumeId);
  }

  @Get('resumes') @RequirePermission('portal.self.view')
  resumes(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myResumes(a, parseId(id));
  }

  /** The body is the file itself; X-File-Name and X-Resume-Label carry its URL-encoded name and label. */
  @Post('resumes') @RequirePermission('portal.self.view')
  addResume(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name: string | undefined, @Headers('x-resume-label') label: string | undefined) {
    return this.s.addResume(a, parseId(id), req.body, name, label);
  }

  @Delete('resumes/:rid') @HttpCode(200) @RequirePermission('portal.self.view')
  removeResume(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.s.removeResume(a, parseId(id), parseId(rid));
  }

  @Get('resumes/:rid/file') @RequirePermission('portal.self.view')
  async resumeFile(@Access() a: AccessContext, @Param('id') id: string, @Param('rid') rid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.myResumeFile(a, parseId(id), parseId(rid)));
  }

  @Get('offer-letters') @RequirePermission('portal.self.view')
  letters(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myOfferLetters(a, parseId(id));
  }

  @Get('offers/:oid/letter') @RequirePermission('portal.self.view')
  async myLetter(@Access() a: AccessContext, @Param('id') id: string, @Param('oid') oid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.myOfferLetter(a, parseId(id), parseId(oid)));
  }

  @Put('applications/:aid/resume') @RequirePermission('portal.self.view')
  setResume(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Body() b: unknown) {
    const v = parse(z.strictObject({ resumeId: uuid.nullable(), consent: z.boolean().default(false) }), b);
    return this.s.setResume(a, parseId(id), parseId(aid), v.resumeId, v.consent);
  }

  @Post('applications/:aid/withdraw') @HttpCode(200) @RequirePermission('portal.self.view')
  withdraw(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.withdraw(a, parseId(id), parseId(aid));
  }

  @Post('offers/:oid/respond') @HttpCode(200) @RequirePermission('portal.self.view')
  respond(@Access() a: AccessContext, @Param('id') id: string, @Param('oid') oid: string, @Body() b: unknown) {
    return this.s.respond(a, parseId(id), parseId(oid), parse(z.strictObject({ accept: z.boolean() }), b).accept);
  }
}
