import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { statusQuery } from '../adm/admissions.schemas';
import type { AccessContext } from '../auth/access';
import type { RequestMeta } from '../auth/auth.service';
import { sha256 } from '../auth/crypto';
import { Access, Meta, Public, RequirePermission } from '../auth/decorators';
import { RateLimiter } from '../auth/rate-limit';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { breachCreate, breachQuery, breachUpdate, decidePost, myContactPost, myRequestPost, PrivacyService, requestQuery, settingsPut } from './privacy.service';

const H = 'prv.request.handle';
const V = 'prv.record.view';
const B = 'prv.breach.manage';

function json(res: Response, name: string, data: unknown) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  return new StreamableFile(Buffer.from(JSON.stringify(data, null, 2)));
}

@Controller('privacy-settings')
export class PrivacySettingsController {
  constructor(private readonly s: PrivacyService) {}

  @Get() @RequirePermission(H, V)
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.settings(a, parse(breachQuery, q).institutionId);
  }

  /** Creates the settings, or with If-Match updates them. */
  @Put() @RequirePermission(H)
  put(@Access() a: AccessContext, @Headers('if-match') m: string | undefined, @Body() b: unknown) {
    return this.s.putSettings(a, parse(settingsPut, b), m ? parseIfMatch(m) : null);
  }
}

@Controller('privacy-requests')
export class PrivacyRequestsController {
  constructor(private readonly s: PrivacyService) {}

  @Get() @RequirePermission(H, V)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listRequests(a, parse(requestQuery, q));
  }

  @Get(':id') @RequirePermission(H, V)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.getRequest(a, parseId(id)));
  }

  /** The copy of personal data the student receives when an access request is completed. */
  @Get(':id/data') @RequirePermission(H, V)
  data(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.requestData(a, parseId(id));
  }

  @Post(':id/decide') @HttpCode(200) @RequirePermission(H)
  async decide(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.decide(a, parseId(id), parseIfMatch(m), parse(decidePost, b)));
  }
}

@Controller('privacy-breaches')
export class PrivacyBreachesController {
  constructor(private readonly s: PrivacyService) {}

  @Get() @RequirePermission(B, V)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.listBreaches(a, parse(breachQuery, q).institutionId);
  }

  @Post() @RequirePermission(B)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.createBreach(a, parse(breachCreate, b)));
  }

  @Patch(':id') @RequirePermission(B)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.updateBreach(a, parseId(id), parseIfMatch(m), parse(breachUpdate, b)));
  }
}

/** A member of staff's own privacy requests, from My HR. */
@Controller('me/hr')
export class MyStaffPrivacyController {
  constructor(private readonly s: PrivacyService) {}

  @Get(':staffId/privacy')
  mine(@Access() a: AccessContext, @Param('staffId') id: string) {
    return this.s.staffMine(a, parseId(id));
  }

  @Post(':staffId/privacy-requests')
  ask(@Access() a: AccessContext, @Param('staffId') id: string, @Body() b: unknown) {
    return this.s.staffAsk(a, parseId(id), parse(myRequestPost, b));
  }

  @Get('privacy-requests/:id/data')
  async data(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return json(res, 'my-personal-data.json', await this.s.staffData(a, parseId(id)));
  }
}

/** An applicant's own privacy requests, with the application number and tracking token: no sign-in, rate-limited per IP address. */
@Controller('public/application-privacy')
export class ApplicantPrivacyController {
  constructor(
    private readonly s: PrivacyService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private who(q: Record<string, unknown>, meta: RequestMeta) {
    this.limiter.check(`privacy:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { no, token } = parse(statusQuery, q);
    return [no, sha256(token)] as const;
  }

  @Public() @Get()
  mine(@Query() q: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.s.applicantMine(...this.who(q, meta));
  }

  @Public() @Post('requests') @HttpCode(201)
  ask(@Query() q: Record<string, unknown>, @Meta() meta: RequestMeta, @Body() b: unknown) {
    const [no, hash] = this.who(q, meta);
    return this.s.applicantAsk(no, hash, parse(myRequestPost, b));
  }

  @Public() @Get('requests/:id/data')
  async data(@Param('id') id: string, @Query() q: Record<string, unknown>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const [no, hash] = this.who(q, meta);
    return json(res, 'my-application-data.json', await this.s.applicantData(no, hash, parseId(id)));
  }
}

@Controller('me')
export class MyPrivacyController {
  constructor(private readonly s: PrivacyService) {}

  @Get('enrolments/:id/privacy') @RequirePermission('portal.self.view')
  mine(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.mine(a, parseId(id));
  }

  @Get('enrolments/:id/contact') @RequirePermission('portal.self.view')
  contact(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.myContact(a, parseId(id));
  }

  /** Proposes corrections to the student's and guardians' phone numbers and emails, as a privacy request. */
  @Post('enrolments/:id/contact-corrections') @RequirePermission('portal.self.view')
  correct(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.correctContact(a, parseId(id), parse(myContactPost, b));
  }

  @Post('enrolments/:id/privacy-requests') @RequirePermission('portal.self.view')
  ask(@Access() a: AccessContext, @Param('id') id: string, @Body() b: unknown) {
    return this.s.ask(a, parseId(id), parse(myRequestPost, b));
  }

  @Get('privacy-requests/:id/data') @RequirePermission('portal.self.view')
  async data(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return json(res, 'my-personal-data.json', await this.s.myData(a, parseId(id)));
  }
}
