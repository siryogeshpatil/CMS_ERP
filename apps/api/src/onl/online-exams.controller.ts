import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './online-exams.schemas';
import { picture } from '../qbk/questions.controller';
import { OnlineExamsService } from './online-exams.service';

const VIEW = ['exm.scheme.view', 'exm.marks.enter_own', 'exm.marks.enter_any'];
const MANAGE = ['exm.marks.enter_own', 'exm.marks.enter_any'];

@Controller('online-exams')
export class OnlineExamsController {
  constructor(private readonly s: OnlineExamsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.examListQuery, q));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(...MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(S.examCreate, b)));
  }

  @Patch(':id') @RequirePermission(...MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.examUpdate, b)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(...MANAGE)
  async publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.publish(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/close') @HttpCode(200) @RequirePermission(...MANAGE)
  async close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.close(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/release') @HttpCode(200) @RequirePermission(...MANAGE)
  async release(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.release(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/send-to-marks') @HttpCode(200) @RequirePermission(...MANAGE)
  sendToMarks(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.sendToMarks(a, parseId(id));
  }

  @Get(':id/attempts') @RequirePermission(...VIEW)
  attempts(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.attempts(a, parseId(id));
  }

  @Get(':id/attempts/:aid') @RequirePermission(...VIEW)
  attempt(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.attempt(a, parseId(id), parseId(aid));
  }

  @Post(':id/attempts/:aid/resume-code') @HttpCode(200) @RequirePermission(...MANAGE)
  resumeCode(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.issueResumeCode(a, parseId(id), parseId(aid));
  }

  @Put(':id/attempts/:aid/questions/:qid/marks') @RequirePermission(...MANAGE)
  mark(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Param('qid') qid: string, @Body() b: unknown) {
    return this.s.markAnswer(a, parseId(id), parseId(aid), parseId(qid), parse(S.answerMarks, b));
  }
}

/** The signed-in student's online exams. */
@Controller('me/enrolments/:id')
export class MyOnlineExamsController {
  constructor(private readonly s: OnlineExamsService) {}

  @Get('online-exams') @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myExams(a, parseId(id));
  }

  @Get('online-exams/:eid') @RequirePermission('portal.self.view')
  one(@Access() a: AccessContext, @Param('id') id: string, @Param('eid') eid: string) {
    return this.s.myExam(a, parseId(id), parseId(eid));
  }

  @Post('online-exams/:eid/attempts') @HttpCode(200) @RequirePermission('portal.self.view')
  start(@Access() a: AccessContext, @Param('id') id: string, @Param('eid') eid: string, @Body() b: unknown) {
    return this.s.start(a, parseId(id), parseId(eid), parse(S.attemptStart, b ?? {}).resumeCode);
  }

  @Get('attempts/:aid') @RequirePermission('portal.self.view')
  attempt(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.myAttempt(a, parseId(id), parseId(aid));
  }

  @Get('attempts/:aid/questions/:qid/image') @RequirePermission('portal.self.view')
  async image(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Param('qid') qid: string, @Res({ passthrough: true }) res: Response) {
    return picture(res, await this.s.myImage(a, parseId(id), parseId(aid), parseId(qid)));
  }

  @Put('attempts/:aid/answers') @RequirePermission('portal.self.view')
  save(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Body() b: unknown) {
    return this.s.save(a, parseId(id), parseId(aid), parse(S.answersPut, b));
  }

  @Post('attempts/:aid/events') @HttpCode(204) @RequirePermission('portal.self.view')
  async event(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Body() b: unknown) {
    await this.s.event(a, parseId(id), parseId(aid), parse(S.eventPost, b).kind);
  }

  @Post('attempts/:aid/submit') @HttpCode(200) @RequirePermission('portal.self.view')
  submit(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.submit(a, parseId(id), parseId(aid));
  }
}
