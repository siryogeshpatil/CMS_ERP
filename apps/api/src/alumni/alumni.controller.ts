import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './alumni.service';
import { AlumniService } from './alumni.service';

function pdf(res: Response, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

const VIEW = ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'];
const MANAGE = 'alu.alumni.manage';
const EVENT = 'alu.event.manage';
const MONEY = 'alu.contribution.manage';
const SELF = 'alu.self.view';

@Controller('alumni')
export class AlumniController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.alumniQuery, q));
  }

  @Get('candidates') @RequirePermission(MANAGE)
  candidates(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.candidates(a, parse(S.candidatesQuery, q));
  }

  @Post('convert') @RequirePermission(MANAGE)
  convert(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.convert(a, parse(S.convertPost, b));
  }

  @Get('report') @RequirePermission('alu.alumni.view')
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q).institutionId);
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.alumniUpdate, b)));
  }

  @Post(':id/access') @RequirePermission(MANAGE)
  async grant(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.grantAccess(a, parseId(id)));
  }

  @Post(':id/access/revoke') @RequirePermission(MANAGE)
  async revoke(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.revokeAccess(a, parseId(id), parse(S.reasonPost, b).reason));
  }
}

@Controller('alumni-events')
export class AlumniEventsController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listEvents(a, parse(S.eventQuery, q));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getEvent(a, parseId(id)));
  }

  @Post() @RequirePermission(EVENT)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createEvent(a, parse(S.eventFields, b)));
  }

  @Patch(':id') @RequirePermission(EVENT)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateEvent(a, parseId(id), parseIfMatch(m), parse(S.eventUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(EVENT)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.removeEvent(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/publish') @RequirePermission(EVENT)
  publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.publishEvent(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/cancel') @RequirePermission(EVENT)
  async cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.cancelEvent(a, parseId(id), parseIfMatch(m), parse(S.reasonPost, b).reason));
  }

  @Post(':id/complete') @RequirePermission(EVENT)
  async complete(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.completeEvent(a, parseId(id), parseIfMatch(m)));
  }

  @Put(':id/attendance') @RequirePermission(EVENT)
  async attendance(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.markAttendance(a, parseId(id), parse(S.attendancePut, b).alumniIds));
  }
}

@Controller('alumni-chapters')
export class AlumniChaptersController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listChapters(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Get(':id') @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.getChapter(a, parseId(id));
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createChapter(a, parse(S.chapterFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateChapter(a, parseId(id), parseIfMatch(m), parse(S.chapterUpdate, b)));
  }
}

/** What donation receipts print: the trust's legal name, address, PAN and 80G registration. */
@Controller('alumni-receipt-settings')
export class AlumniReceiptSettingsController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.getReceiptSettings(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Put() @RequirePermission(MONEY)
  put(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putReceiptSettings(a, m ? parseIfMatch(m) : null, parse(S.receiptSettingsPut, b));
  }
}

@Controller('alumni-mentorships')
export class AlumniMentorshipsController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listMentorships(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }
}

/** A student asking alumni of their institution to mentor them. */
@Controller('me/enrolments/:id/mentoring')
export class MyMentoringController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission('portal.self.view')
  get(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.studentMentoring(a, parseId(id));
  }

  @Post() @RequirePermission('portal.self.view')
  ask(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.askMentor(a, parseId(id), parse(S.askPost, b));
  }

  @Post(':mid/leave') @HttpCode(200) @RequirePermission('portal.self.view')
  leave(@Access() a: AccessContext, @Param('id') id: string, @Param('mid') mid: string) {
    return this.s.leaveMentoring(a, parseId(id), parseId(mid));
  }
}

@Controller('alumni-contributions')
export class AlumniContributionsController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listContributions(a, parse(S.contributionQuery, q));
  }

  @Post() @RequirePermission(MONEY)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createContribution(a, parse(S.contributionFields, b)));
  }

  @Patch(':id') @RequirePermission(MONEY)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateContribution(a, parseId(id), parseIfMatch(m), parse(S.contributionUpdate, b)));
  }

  @Post(':id/receive') @RequirePermission(MONEY)
  async receive(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.receiveContribution(a, parseId(id), parseIfMatch(m), parse(S.receivePost, b)));
  }

  /** The receipt of a received contribution, as a PDF. */
  @Get(':id/receipt') @RequirePermission(...VIEW)
  async receipt(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.receipt(a, parseId(id)));
  }

  @Post(':id/cancel') @RequirePermission(MONEY)
  async cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.cancelContribution(a, parseId(id), parseIfMatch(m), parse(S.reasonPost, b).reason));
  }
}

@Controller('me/alumni')
export class MyAlumniController {
  constructor(private readonly s: AlumniService) {}

  @Get() @RequirePermission(SELF)
  get(@Access() a: AccessContext) {
    return this.s.mine(a);
  }

  @Put(':id') @RequirePermission(SELF)
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updateMine(a, parseId(id), parseIfMatch(m), parse(S.myProfilePut, b));
  }

  @Post(':id/events/:eid/register') @RequirePermission(SELF)
  register(@Access() a: AccessContext, @Param('id') id: string, @Param('eid') eid: string, @Body() b: unknown) {
    return this.s.register(a, parseId(id), parseId(eid), parse(S.registerPost, b ?? {}).guests);
  }

  @Post(':id/events/:eid/cancel') @RequirePermission(SELF)
  unregister(@Access() a: AccessContext, @Param('id') id: string, @Param('eid') eid: string) {
    return this.s.unregister(a, parseId(id), parseId(eid));
  }

  @Post(':id/contributions') @RequirePermission(SELF)
  pledge(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.pledge(a, parseId(id), parse(S.myPledgePost, b));
  }

  @Post(':id/contributions/:cid/withdraw') @RequirePermission(SELF)
  withdraw(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string) {
    return this.s.withdrawPledge(a, parseId(id), parseId(cid));
  }

  @Post(':id/chapters/:cid/join') @RequirePermission(SELF)
  join(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string) {
    return this.s.joinChapter(a, parseId(id), parseId(cid));
  }

  @Post(':id/chapters/:cid/leave') @RequirePermission(SELF)
  leave(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string) {
    return this.s.leaveChapter(a, parseId(id), parseId(cid));
  }

  @Get(':id/contributions/:cid/receipt') @RequirePermission(SELF)
  async receipt(@Access() a: AccessContext, @Param('id') id: string, @Param('cid') cid: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.myReceipt(a, parseId(id), parseId(cid)));
  }

  @Get(':id/mentoring') @RequirePermission(SELF)
  mentoring(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myMentoring(a, parseId(id));
  }

  @Put(':id/mentoring/offer') @RequirePermission(SELF)
  offer(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.setOffer(a, parseId(id), parse(S.offerPut, b));
  }

  @Post(':id/mentoring/:mid/answer') @HttpCode(200) @RequirePermission(SELF)
  answer(@Access() a: AccessContext, @Param('id') id: string, @Param('mid') mid: string, @Body() b: unknown) {
    return this.s.answerMentoring(a, parseId(id), parseId(mid), parse(S.answerPost, b));
  }

  @Post(':id/mentoring/:mid/end') @HttpCode(200) @RequirePermission(SELF)
  end(@Access() a: AccessContext, @Param('id') id: string, @Param('mid') mid: string) {
    return this.s.endMentoring(a, parseId(id), parseId(mid));
  }

  @Get(':id/directory') @RequirePermission(SELF)
  directory(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.s.directory(a, parseId(id), parse(z.object({ q: z.string().trim().max(100).optional() }), q).q);
  }
}
