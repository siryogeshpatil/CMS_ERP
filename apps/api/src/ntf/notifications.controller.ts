import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import { announcementFields, announcementUpdate, NotificationsService, schedulePost } from './notifications.service';

/** The signed-in user's own inbox; every user has one, staff and students alike. */
@Controller('me/notifications')
export class MyNotificationsController {
  constructor(private readonly s: NotificationsService) {}

  @Get()
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.inbox(a, { ...parsePage(q), unread: q.unread === 'true' });
  }

  @Get('count')
  count(@Access() a: AccessContext) {
    return this.s.unreadCount(a);
  }

  @Post('read-all') @HttpCode(204)
  async readAll(@Access() a: AccessContext) {
    await this.s.markAllRead(a);
  }

  @Get(':id/files/:fid')
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.myFile(a, parseId(id), parseId(fid)));
  }

  @Post(':id/read') @HttpCode(204)
  async read(@Access() a: AccessContext, @Param('id') id: string) {
    await this.s.markRead(a, parseId(id));
  }
}

const M = 'ntf.announcement.manage';

function download(res: Response, f: { mediaType: string; name: string; content: Buffer }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly s: NotificationsService) {}

  @Get() @RequirePermission(M)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(z.object({ institutionId: uuid.optional(), status: z.enum(['draft', 'published', 'withdrawn']).optional() }), q));
  }

  @Get(':id') @RequirePermission(M)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(M)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(announcementFields, b)));
  }

  @Patch(':id') @RequirePermission(M)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(announcementUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(M)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/files') @HttpCode(200) @RequirePermission(M)
  addFile(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request, @Headers('x-file-name') name: string | undefined) {
    return this.s.addFile(a, parseId(id), req.body, name);
  }

  @Delete(':id/files/:fid') @HttpCode(200) @RequirePermission(M)
  removeFile(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string) {
    return this.s.removeFile(a, parseId(id), parseId(fid));
  }

  @Get(':id/files/:fid') @RequirePermission(M)
  async file(@Access() a: AccessContext, @Param('id') id: string, @Param('fid') fid: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.file(a, parseId(id), parseId(fid)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(M)
  async publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStatus(a, parseId(id), parseIfMatch(m), 'published'));
  }

  /** Body: { publishAt } as an ISO time, or null to take it off the schedule. */
  @Post(':id/schedule') @HttpCode(200) @RequirePermission(M)
  async schedule(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.schedule(a, parseId(id), parseIfMatch(m), parse(schedulePost, b).publishAt));
  }

  @Post(':id/withdraw') @HttpCode(200) @RequirePermission(M)
  async withdraw(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.setStatus(a, parseId(id), parseIfMatch(m), 'withdrawn'));
  }
}
