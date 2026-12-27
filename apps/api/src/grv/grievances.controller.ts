import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './grievances.service';
import { GrievancesService } from './grievances.service';

const MANAGE = 'grv.category.manage';
const VIEW = 'grv.grievance.view';
const HANDLE = 'grv.grievance.handle';

/** Sends a stored file as a download (never shown inline, so it cannot run in our origin). */
function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('grievance-categories')
export class GrievanceCategoriesController {
  constructor(private readonly s: GrievancesService) {}

  @Get() @RequirePermission(MANAGE, VIEW, HANDLE)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listCategories(a, parse(z.object({ institutionId: uuid.optional() }), q).institutionId);
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createCategory(a, parse(S.categoryFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateCategory(a, parseId(id), parseIfMatch(m), parse(S.categoryUpdate, b)));
  }
}

@Controller('grievances')
export class GrievancesController {
  constructor(private readonly s: GrievancesService) {}

  @Get() @RequirePermission(VIEW, HANDLE)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.listQuery, q));
  }

  @Get('handlers') @RequirePermission(HANDLE, MANAGE)
  handlers(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.handlers(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Get('report') @RequirePermission(VIEW, HANDLE)
  report(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.report(a, parse(S.reportQuery, q));
  }

  @Get(':id') @RequirePermission(VIEW, HANDLE)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Get(':id/files/:fid') @RequirePermission(VIEW, HANDLE)
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.file(a, parseId(id), parseId(fid)));
  }

  @Post(':id/reveal') @HttpCode(200) @RequirePermission('grv.identity.view')
  reveal(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.reveal(a, parseId(id), parse(S.revealPost, b).reason);
  }

  @Post(':id/comments') @HttpCode(200) @RequirePermission(HANDLE)
  async comment(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.comment(a, parseId(id), parse(S.commentPost, b)));
  }

  @Post(':id/assign') @HttpCode(200) @RequirePermission(HANDLE)
  async assign(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.assign(a, parseId(id), parseIfMatch(m), parse(S.assignPost, b)));
  }

  @Post(':id/status') @HttpCode(200) @RequirePermission(HANDLE)
  async status(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.decide(a, parseId(id), parseIfMatch(m), parse(S.statusPost, b)));
  }
}

/** A member of staff's own grievances, from My HR (the functions check the staff record is theirs). */
@Controller('me/hr/:staffId/grievances')
export class MyStaffGrievancesController {
  constructor(private readonly s: GrievancesService) {}

  @Get('categories')
  categories(@Access() a: AccessContext, @Param('staffId') id: string) {
    return this.s.staffCategories(a, parseId(id));
  }

  @Get()
  list(@Access() a: AccessContext, @Param('staffId') id: string) {
    return this.s.staffList(a, parseId(id));
  }

  @Post()
  raise(@Access() a: AccessContext, @Param('staffId') id: string, @Body() b: unknown) {
    return this.s.staffRaise(a, parseId(id), parse(S.raisePost, b));
  }

  @Get(':gid')
  one(@Access() a: AccessContext, @Param('staffId') id: string, @Param('gid') gid: string) {
    return this.s.staffOne(a, parseId(id), parseId(gid));
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post(':gid/files')
  addFile(@Access() a: AccessContext, @Param('staffId') id: string, @Param('gid') gid: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.staffAddFile(a, parseId(id), parseId(gid), req.body, name);
  }

  @Get(':gid/files/:fid')
  async myFile(
    @Access() a: AccessContext, @Param('staffId') id: string, @Param('gid') gid: string, @Param('fid') fid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    return download(res, await this.s.staffFile(a, parseId(id), parseId(gid), parseId(fid)));
  }

  @Post(':gid/replies') @HttpCode(200)
  reply(@Access() a: AccessContext, @Param('staffId') id: string, @Param('gid') gid: string, @Body() b: unknown) {
    return this.s.staffReply(a, parseId(id), parseId(gid), parse(S.replyPost, b).body);
  }

  @Post(':gid/respond') @HttpCode(200)
  respond(@Access() a: AccessContext, @Param('staffId') id: string, @Param('gid') gid: string, @Body() b: unknown) {
    return this.s.staffRespond(a, parseId(id), parseId(gid), parse(S.respondPost, b));
  }
}

/** A student's own grievances, through the portal functions (they never read the tables). */
@Controller('me/enrolments/:id/grievances')
export class MyGrievancesController {
  constructor(private readonly s: GrievancesService) {}

  @Get('categories') @RequirePermission('portal.self.view')
  categories(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myCategories(a, parseId(id));
  }

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myList(a, parseId(id));
  }

  @Post() @RequirePermission('portal.self.view')
  raise(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.raise(a, parseId(id), parse(S.raisePost, b));
  }

  @Get(':gid') @RequirePermission('portal.self.view')
  one(@Access() a: AccessContext, @Param('id') id: string, @Param('gid') gid: string) {
    return this.s.myOne(a, parseId(id), parseId(gid));
  }

  /** The request body is the file itself; X-File-Name carries its URL-encoded name. */
  @Post(':gid/files') @RequirePermission('portal.self.view')
  addFile(@Access() a: AccessContext, @Param('id') id: string, @Param('gid') gid: string, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.addFile(a, parseId(id), parseId(gid), req.body, name);
  }

  @Get(':gid/files/:fid') @RequirePermission('portal.self.view')
  async myFile(
    @Access() a: AccessContext, @Param('id') id: string, @Param('gid') gid: string, @Param('fid') fid: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    return download(res, await this.s.myFile(a, parseId(id), parseId(gid), parseId(fid)));
  }

  @Post(':gid/replies') @HttpCode(200) @RequirePermission('portal.self.view')
  reply(@Access() a: AccessContext, @Param('id') id: string, @Param('gid') gid: string, @Body() b: unknown) {
    return this.s.reply(a, parseId(id), parseId(gid), parse(S.replyPost, b).body);
  }

  @Post(':gid/respond') @HttpCode(200) @RequirePermission('portal.self.view')
  respond(@Access() a: AccessContext, @Param('id') id: string, @Param('gid') gid: string, @Body() b: unknown) {
    return this.s.respond(a, parseId(id), parseId(gid), parse(S.respondPost, b));
  }
}
