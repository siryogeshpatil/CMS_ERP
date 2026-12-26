import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { reasonPost } from './placements.service';
import * as S from './sessions.service';
import { PlacementSessionsService } from './sessions.service';

const VIEW = ['plc.drive.view', 'plc.drive.manage', 'plc.selection.manage'];
const MANAGE = 'plc.drive.manage';

/** Pre-placement talks and placement training sessions. */
@Controller('placement-sessions')
export class PlacementSessionsController {
  constructor(private readonly s: PlacementSessionsService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(S.sessionQuery, q));
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(MANAGE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(S.sessionFields, b)));
  }

  @Patch(':id') @RequirePermission(MANAGE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.sessionUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(MANAGE)
  async remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    await this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(MANAGE)
  publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.publish(a, parseId(id), parseIfMatch(m));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission(MANAGE)
  async cancel(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.cancel(a, parseId(id), parseIfMatch(m), parse(reasonPost, b).reason));
  }

  @Post(':id/attendance') @HttpCode(200) @RequirePermission(MANAGE)
  async attendance(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.markAttendance(a, parseId(id), parse(S.attendancePost, b).marks));
  }
}

/** A student's talks and training sessions, with registration. */
@Controller('me/enrolments/:id/placement-sessions')
export class MyPlacementSessionsController {
  constructor(private readonly s: PlacementSessionsService) {}

  @Get() @RequirePermission('portal.self.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Post(':sid/register') @HttpCode(200) @RequirePermission('portal.self.view')
  register(@Access() a: AccessContext, @Param('id') id: string, @Param('sid') sid: string) {
    return this.s.register(a, parseId(id), parseId(sid));
  }

  @Post(':sid/cancel') @HttpCode(200) @RequirePermission('portal.self.view')
  cancel(@Access() a: AccessContext, @Param('id') id: string, @Param('sid') sid: string) {
    return this.s.unregister(a, parseId(id), parseId(sid));
  }
}
