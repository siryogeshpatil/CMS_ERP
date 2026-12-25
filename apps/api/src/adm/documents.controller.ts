import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import type { RequestMeta } from '../auth/auth.service';
import { Access, Meta, Public, RequirePermission } from '../auth/decorators';
import { RateLimiter } from '../auth/rate-limit';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { parse, parseId, parseIfMatch } from '../common/validation';
import * as S from './admissions.schemas';
import { AdmissionDocumentsService, codeParam, rejectPost } from './documents.service';

function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}
const fileQuery = S.statusQuery.extend({ code: codeParam });

/** The admissions office: an application's documents. The upload body is the file itself; X-File-Name carries its name. */
@Controller('applications/:id/documents')
export class ApplicationDocumentsController {
  constructor(private readonly s: AdmissionDocumentsService) {}

  @Get() @RequirePermission('adm.application.view')
  list(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.list(a, parseId(id));
  }

  @Post() @HttpCode(200) @RequirePermission('adm.application.manage')
  upload(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Req() req: Request, @Headers('x-file-name') name?: string) {
    return this.s.upload(a, parseId(id), parse(z.object({ code: codeParam }), q).code, req.body, name);
  }

  @Get(':did/file') @RequirePermission('adm.application.view')
  async file(@Access() a: AccessContext, @Param('did') did: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.file(a, parseId(did)));
  }

  @Post(':did/accept') @HttpCode(200) @RequirePermission('adm.application.manage')
  accept(@Access() a: AccessContext, @Param('did') did: string, @Headers('if-match') m: string) {
    return this.s.decide(a, parseId(did), parseIfMatch(m), 'accepted', null);
  }

  @Post(':did/reject') @HttpCode(200) @RequirePermission('adm.application.manage')
  reject(@Access() a: AccessContext, @Param('did') did: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.decide(a, parseId(did), parseIfMatch(m), 'rejected', parse(rejectPost, b).note);
  }
}

/** The applicant, with the application number and tracking token: no sign-in, rate-limited per IP address. */
@Controller('public/application-documents')
export class PublicApplicationDocumentsController {
  constructor(
    private readonly s: AdmissionDocumentsService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public() @Get()
  list(@Query() q: Record<string, unknown>, @Meta() meta: RequestMeta) {
    this.limiter.check(`docs:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { no, token } = parse(S.statusQuery, q);
    return this.s.publicList(no, token);
  }

  @Public() @Post() @HttpCode(200)
  upload(@Query() q: Record<string, unknown>, @Req() req: Request, @Meta() meta: RequestMeta, @Headers('x-file-name') name?: string) {
    this.limiter.check(`docs:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { no, token, code } = parse(fileQuery, q);
    return this.s.publicUpload(no, token, code, req.body, name);
  }

  @Public() @Get(':did/file')
  async file(@Param('did') did: string, @Query() q: Record<string, unknown>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    this.limiter.check(`docs:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { no, token } = parse(S.statusQuery, q);
    return download(res, await this.s.publicFile(no, token, parseId(did)));
  }
}
