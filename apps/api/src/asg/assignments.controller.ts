import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './assignments.schemas';
import { AssignmentsService } from './assignments.service';

const VIEW = ['asg.assignment.view', 'asg.assignment.manage_own', 'asg.assignment.manage_any'];
const MANAGE = ['asg.assignment.manage_own', 'asg.assignment.manage_any'];

/** Sends a stored file as a download (never shown inline, so it cannot run in our origin). */
function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('assignments')
export class AssignmentsController {
  constructor(private readonly s: AssignmentsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, { ...parse(S.assignmentListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(...MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(S.assignmentCreate, b)));
  }

  @Patch(':id') @RequirePermission(...MANAGE)
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.assignmentUpdate, b)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(...MANAGE)
  async publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.publish(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/close') @HttpCode(200) @RequirePermission(...MANAGE)
  async close(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.close(a, parseId(id), parseIfMatch(m)));
  }

  @Get(':id/submissions') @RequirePermission(...VIEW)
  submissions(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.submissions(a, parseId(id));
  }

  @Put(':id/submissions/:sid/marks') @RequirePermission(...MANAGE)
  grade(@Access() a: AccessContext, @Param('id') id: string, @Param('sid') sid: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.grade(a, parseId(id), parseId(sid), parseIfMatch(m), parse(S.gradePut, b));
  }

  @Post(':id/return') @HttpCode(200) @RequirePermission(...MANAGE)
  returnMarked(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.returnMarked(a, parseId(id), parse(S.returnPost, b ?? {}).submissionIds);
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post(':id/attachments') @RequirePermission(...MANAGE)
  attach(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.attach(a, parseId(id), req.body, name);
  }

  @Delete(':id/attachments/:fid') @RequirePermission(...MANAGE)
  detach(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string) {
    return this.s.detach(a, parseId(id), parseId(fid));
  }

  @Get(':id/attachments/:fid') @RequirePermission(...VIEW)
  async attachment(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.attachment(a, parseId(id), parseId(fid)));
  }

  @Get(':id/submissions/:sid/files/:fid') @RequirePermission(...VIEW)
  async file(
    @Access() a: AccessContext, @Param('id') id: string, @Param('sid') sid: string, @Param('fid') fid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    return download(res, await this.s.file(a, parseId(id), parseId(sid), parseId(fid)));
  }
}

/** The signed-in student's assignments. */
@Controller('me')
export class MyAssignmentsController {
  constructor(private readonly s: AssignmentsService) {}

  @Get('enrolments/:id/assignments') @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myList(a, parseId(id));
  }

  @Get('enrolments/:id/assignments/:aid') @RequirePermission('portal.self.view')
  one(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string) {
    return this.s.myOne(a, parseId(id), parseId(aid));
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post('enrolments/:id/assignments/:aid/files') @RequirePermission('portal.self.view')
  upload(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.upload(a, parseId(id), parseId(aid), req.body, name);
  }

  @Get('enrolments/:id/assignments/:aid/attachments/:fid') @RequirePermission('portal.self.view')
  async attachment(
    @Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Param('fid') fid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    return download(res, await this.s.myAttachment(a, parseId(id), parseId(aid), parseId(fid)));
  }

  @Put('enrolments/:id/assignments/:aid/submission') @RequirePermission('portal.self.view')
  handIn(@Access() a: AccessContext, @Param('id') id: string, @Param('aid') aid: string, @Body() b: unknown) {
    return this.s.handIn(a, parseId(id), parseId(aid), parse(S.handIn, b));
  }

  @Get('files/:fid') @RequirePermission('portal.self.view')
  async file(@Access() a: AccessContext, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.myFile(a, parseId(fid)));
  }
}
