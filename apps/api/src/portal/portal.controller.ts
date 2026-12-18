import { Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { reasonOf } from '../common/http';
import { parse, parseId } from '../common/validation';
import { PortalService } from './portal.service';

const onQuery = z.object({ on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD').optional() });

/** Staff: who has portal access. */
@Controller('students/:id/portal-access')
export class PortalAccessController {
  constructor(private readonly s: PortalService) {}

  @Get() @RequirePermission('stu.portal.manage', 'stu.student.view')
  status(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.accessStatus(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('stu.portal.manage')
  grant(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.grant(a, parseId(id));
  }

  @Delete() @HttpCode(200) @RequirePermission('stu.portal.manage')
  revoke(@Access() a: AccessContext, @Param('id') id: string, @Req() req: Request) {
    return this.s.revoke(a, parseId(id), reasonOf(req));
  }
}

/** The signed-in student's own records. */
@Controller('me')
export class PortalController {
  constructor(private readonly s: PortalService) {}

  @Get('enrolments') @RequirePermission('portal.self.view')
  enrolments(@Access() a: AccessContext) {
    return this.s.myEnrolments(a);
  }

  @Get('enrolments/:id/timetable') @RequirePermission('portal.self.view')
  timetable(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    return this.s.myTimetable(a, parseId(id), parse(onQuery, q).on ?? null);
  }

  @Get('enrolments/:id/attendance') @RequirePermission('portal.self.view')
  attendance(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myAttendance(a, parseId(id));
  }

  @Get('enrolments/:id/results') @RequirePermission('portal.self.view')
  results(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myResults(a, parseId(id));
  }
}
