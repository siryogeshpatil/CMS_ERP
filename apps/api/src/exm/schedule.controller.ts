import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './schedule.service';

const M = 'exm.schedule.manage';
const R = 'exm.hall_ticket.release';
const inst = z.object({ institutionId: uuid });
const ticketQuery = z.object({ status: z.enum(['issued', 'withheld']).optional() });

function pdf(res: Response, f: { filename: string; content: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

/** EXM-07: exam sessions with their papers, rooms, hall tickets, seating and invigilators. */
@Controller('exam-sessions')
export class ExamSessionsController {
  constructor(private readonly s: S.ScheduleService) {}

  @Get() @RequirePermission(M)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listSessions(a, parse(inst, q).institutionId);
  }

  @Post() @RequirePermission(M)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createSession(a, parse(S.sessionFields, b)));
  }

  @Get(':id') @RequirePermission(M)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getSession(a, parseId(id)));
  }

  @Patch(':id') @RequirePermission(M)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateSession(a, parseId(id), parseIfMatch(m), parse(S.sessionUpdate, b)));
  }

  @Post(':id/publish') @HttpCode(200) @RequirePermission(M)
  async publish(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.publish(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/papers') @RequirePermission(M)
  addPaper(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addPaper(a, parseId(id), parse(S.paperFields, b));
  }

  @Patch(':id/papers/:pid') @RequirePermission(M)
  updatePaper(@Access() a: AccessContext, @Param('id') id: string, @Param('pid') pid: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.updatePaper(a, parseId(id), parseId(pid), parseIfMatch(m), parse(S.paperFields, b));
  }

  @Delete(':id/papers/:pid') @RequirePermission(M)
  removePaper(@Access() a: AccessContext, @Param('id') id: string, @Param('pid') pid: string) {
    return this.s.removePaper(a, parseId(id), parseId(pid));
  }

  @Put(':id/rooms') @RequirePermission(M)
  rooms(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.putRooms(a, parseId(id), parse(S.roomsPut, b));
  }

  @Post(':id/hall-tickets') @HttpCode(200) @RequirePermission(M)
  generate(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.generateTickets(a, parseId(id));
  }

  @Get(':id/hall-tickets') @RequirePermission(M)
  tickets(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.s.listTickets(a, parseId(id), parse(ticketQuery, q).status);
  }

  @Post(':id/seating') @HttpCode(200) @RequirePermission(M)
  plan(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.planSeating(a, parseId(id));
  }

  @Get(':id/seating') @RequirePermission(M)
  seating(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.seating(a, parseId(id));
  }

  @Get(':id/seating.pdf') @RequirePermission(M)
  async seatingPdf(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.seatingPdf(a, parseId(id)));
  }

  @Get(':id/staff') @RequirePermission(M)
  staff(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.staff(a, parseId(id));
  }

  @Get(':id/duties') @RequirePermission(M)
  duties(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.duties(a, parseId(id));
  }

  @Post(':id/duties') @RequirePermission(M)
  addDuty(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.addDuty(a, parseId(id), parse(S.dutyFields, b));
  }

  @Delete(':id/duties/:did') @RequirePermission(M)
  removeDuty(@Access() a: AccessContext, @Param('id') id: string, @Param('did') did: string) {
    return this.s.removeDuty(a, parseId(id), parseId(did));
  }

  @Get(':id/duties.pdf') @RequirePermission(M)
  async dutiesPdf(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.dutiesPdf(a, parseId(id)));
  }
}

@Controller('hall-tickets')
export class HallTicketsController {
  constructor(private readonly s: S.ScheduleService) {}

  @Post(':id/release') @HttpCode(200) @RequirePermission(R)
  release(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decideTicket(a, parseId(id), parseIfMatch(m), 'issued', parse(S.ticketDecision, b).reason);
  }

  @Post(':id/withhold') @HttpCode(200) @RequirePermission(R)
  withhold(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decideTicket(a, parseId(id), parseIfMatch(m), 'withheld', parse(S.ticketDecision, b).reason);
  }

  @Get(':id/pdf') @RequirePermission(M)
  async pdf(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.ticketPdf(a, parseId(id)));
  }
}

/** The signed-in person's own exams: a student's hall tickets, a teacher's invigilation duties. */
@Controller('me')
export class MyExamsController {
  constructor(private readonly s: S.ScheduleService) {}

  @Get('enrolments/:id/exams') @RequirePermission('portal.self.view')
  exams(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myExams(a, parseId(id));
  }

  @Get('enrolments/:id/exams/:tid/hall-ticket') @RequirePermission('portal.self.view')
  async ticket(@Access() a: AccessContext, @Param('id') id: string, @Param('tid') tid: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.s.myTicketPdf(a, parseId(id), parseId(tid)));
  }

  @Get('exam-duties')
  duties(@Access() a: AccessContext) {
    return this.s.myDuties(a);
  }
}
