import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import type { RequestMeta } from '../auth/auth.service';
import { Access, Meta, Public, RequirePermission } from '../auth/decorators';
import { RateLimiter } from '../auth/rate-limit';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch, uuid } from '../common/validation';
import * as S from './newsletters.service';
import { NewslettersService } from './newsletters.service';

const VIEW = ['alu.alumni.view', 'alu.alumni.manage', 'alu.event.manage', 'alu.contribution.manage'];
const WRITE = ['alu.alumni.manage', 'alu.event.manage'];

@Controller('alumni-newsletters')
export class AlumniNewslettersController {
  constructor(private readonly s: NewslettersService) {}

  @Get() @RequirePermission(...VIEW)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(z.object({ institutionId: uuid }), q).institutionId);
  }

  @Get(':id') @RequirePermission(...VIEW)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post() @RequirePermission(...WRITE)
  async create(@Access() a: AccessContext, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.create(a, parse(S.newsletterFields, b)));
  }

  @Patch(':id') @RequirePermission(...WRITE)
  async update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.update(a, parseId(id), parseIfMatch(m), parse(S.newsletterUpdate, b)));
  }

  @Delete(':id') @HttpCode(204) @RequirePermission(...WRITE)
  async remove(@Access() a: AccessContext, @Param('id') id: string) {
    await this.s.remove(a, parseId(id));
  }

  @Post(':id/send') @HttpCode(200) @RequirePermission(...WRITE)
  send(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.send(a, parseId(id));
  }
}

/** The link at the foot of each newsletter: no sign-in, rate-limited per IP address. */
@Controller('public')
export class PublicNewslettersController {
  constructor(
    private readonly s: NewslettersService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public() @Post('alumni-unsubscribe') @HttpCode(200)
  unsubscribe(@Body() b: unknown, @Meta() meta: RequestMeta) {
    this.limiter.check(`unsubscribe:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    return this.s.unsubscribe(parse(S.unsubscribeFields, b).token);
  }
}
