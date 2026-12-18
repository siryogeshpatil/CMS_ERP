import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './timetable.schemas';
import { TimetableService } from './timetable.service';

type Q = Record<string, unknown>;
const VIEW = ['tt.timetable.view', 'att.mark.own', 'att.mark.any'];

@Controller('rooms')
export class RoomsController {
  constructor(private readonly s: TimetableService) {}

  @Get() @RequirePermission('tt.timetable.view', 'tt.room.manage')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listRooms(a, { ...parse(S.roomListQuery, q), ...parsePage(q) });
  }

  @Post() @RequirePermission('tt.room.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createRoom(a, parse(S.roomCreate, b)));
  }

  @Patch(':id') @RequirePermission('tt.room.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateRoom(a, parseId(id), parseIfMatch(m), parse(S.roomUpdate, b)));
  }
}

@Controller()
export class TimetableController {
  constructor(private readonly s: TimetableService) {}

  @Get('teaching-staff') @RequirePermission('tt.timetable.manage')
  staff(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.teachingStaff(a, parse(S.staffQuery, q).institutionId);
  }

  @Get('teaching-assignments') @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listAssignments(a, { ...parse(S.assignmentListQuery, q), ...parsePage(q) });
  }

  @Get('teaching-assignments/:id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getAssignment(a, parseId(id)));
  }

  @Post('teaching-assignments') @RequirePermission('tt.timetable.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createAssignment(a, parse(S.assignmentCreate, b)));
  }

  @Patch('teaching-assignments/:id') @RequirePermission('tt.timetable.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateAssignment(a, parseId(id), parseIfMatch(m), parse(S.assignmentUpdate, b), reasonOf(req)));
  }

  @Post('teaching-assignments/:id/slots') @RequirePermission('tt.timetable.manage')
  async addSlot(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.addSlot(a, parseId(id), parse(S.slotCreate, b)));
  }

  @Delete('timetable-slots/:id') @HttpCode(204) @RequirePermission('tt.timetable.manage')
  async removeSlot(@Access() a: AccessContext, @Param('id') id: string) {
    await this.s.removeSlot(a, parseId(id));
  }

  @Get('timetable') @RequirePermission(...VIEW)
  timetable(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.timetable(a, parse(S.timetableQuery, q));
  }

  @Post('academic-terms/:id/generate-lectures') @HttpCode(200) @RequirePermission('tt.timetable.manage')
  generate(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.generate(a, parseId(id), parse(S.generate, b ?? {}));
  }
}

@Controller('lectures')
export class LecturesController {
  constructor(private readonly s: TimetableService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listLectures(a, { ...parse(S.lectureListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getLecture(a, parseId(id)));
  }

  @Post() @RequirePermission('tt.timetable.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createLecture(a, parse(S.lectureCreate, b)));
  }

  @Patch(':id') @RequirePermission('tt.timetable.manage', 'att.mark.own', 'att.mark.any')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateLecture(a, parseId(id), parseIfMatch(m), parse(S.lectureUpdate, b), reasonOf(req)));
  }

  @Post(':id/cancel') @HttpCode(200) @RequirePermission('tt.timetable.manage')
  async cancel(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.cancelLecture(a, parseId(id), parseIfMatch(m), parse(S.lectureCancel, b).reason));
  }
}
