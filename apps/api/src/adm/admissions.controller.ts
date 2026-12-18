import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import type { RequestMeta } from '../auth/auth.service';
import { Access, Meta, Public, RequirePermission } from '../auth/decorators';
import { RateLimiter } from '../auth/rate-limit';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { reasonOf, withEtag } from '../common/http';
import { parsePage } from '../common/pagination';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './admissions.schemas';
import { AdmissionsService } from './admissions.service';

type Q = Record<string, unknown>;

@Controller('admission-cycles')
export class AdmissionCyclesController {
  constructor(private readonly s: AdmissionsService) {}

  @Get() @RequirePermission('adm.cycle.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listCycles(a, { ...parse(S.cycleListQuery, q), ...parsePage(q) });
  }

  @Get('template') @RequirePermission('adm.cycle.manage')
  template() {
    return this.s.template();
  }

  @Get(':id') @RequirePermission('adm.cycle.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getCycle(a, parseId(id)));
  }

  @Post() @RequirePermission('adm.cycle.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createCycle(a, parse(S.cycleCreate, b)));
  }

  @Patch(':id') @RequirePermission('adm.cycle.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateCycle(a, parseId(id), parseIfMatch(m), parse(S.cycleUpdate, b), reasonOf(req)));
  }

  @Post(':id/status') @HttpCode(200) @RequirePermission('adm.cycle.manage')
  async status(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.setCycleStatus(a, parseId(id), parseIfMatch(m), parse(S.cycleStatus, b).status, reasonOf(req)));
  }

  @Put(':id/seats') @HttpCode(204) @RequirePermission('adm.cycle.manage')
  async seats(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    await this.s.replaceSeats(a, parseId(id), parse(S.seatsReplace, b).seats);
  }

  @Post(':id/merit-list') @HttpCode(200) @RequirePermission('adm.merit.run')
  merit(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.meritList(a, parseId(id));
  }

  @Post(':id/allot') @HttpCode(200) @RequirePermission('adm.merit.run')
  allot(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.allot(a, parseId(id));
  }
}

@Controller('applications')
export class ApplicationsController {
  constructor(private readonly s: AdmissionsService) {}

  @Get() @RequirePermission('adm.application.view')
  list(@Access() a: AccessContext, @Query() q: Q) {
    return this.s.listApplications(a, { ...parse(S.applicationListQuery, q), ...parsePage(q) });
  }

  @Get(':id') @RequirePermission('adm.application.view')
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getApplication(a, parseId(id)));
  }

  @Post() @RequirePermission('adm.application.manage')
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createApplication(a, parse(S.applicationCreate, b)));
  }

  @Patch(':id') @RequirePermission('adm.application.manage')
  async update(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.updateApplication(a, parseId(id), parseIfMatch(m), parse(S.applicationUpdate, b), reasonOf(req)));
  }

  @Post(':id/actions') @HttpCode(200) @RequirePermission('adm.application.manage')
  async act(
    @Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown,
    @Req() req: Request, @Res({ passthrough: true }) res: Response,
  ) {
    return withEtag(res, await this.s.act(a, parseId(id), parseIfMatch(m), parse(S.applicationAction, b).action, reasonOf(req)));
  }

  @Post(':id/enrol') @HttpCode(200) @RequirePermission('adm.application.enrol')
  enrol(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.enrol(a, parseId(id), parseIfMatch(m), parse(S.applicationEnrol, b));
  }
}

/** The public application form (ADM-04): no sign-in, rate-limited per IP address. */
@Controller('public')
export class PublicAdmissionsController {
  constructor(
    private readonly s: AdmissionsService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public() @Get('admission-cycles')
  cycles() {
    return this.s.publicCycles();
  }

  @Public() @Post('admission-cycles/:id/applications')
  apply(@Param('id') id: string, @Body() b: unknown, @Meta() meta: RequestMeta) {
    this.limiter.check(`apply:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    return this.s.submitPublic(parseId(id), parse(S.publicApplication, b), meta);
  }

  @Public() @Get('application-status')
  status(@Query() q: Q, @Meta() meta: RequestMeta) {
    this.limiter.check(`status:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { no, token } = parse(S.statusQuery, q);
    return this.s.publicStatus(no, token);
  }
}
