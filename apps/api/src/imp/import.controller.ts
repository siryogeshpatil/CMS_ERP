import { Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { withEtag } from '../common/http';
import { parse, parseId, parseIfMatch } from '../common/validation';
import { IMPORTERS, ImportService, listQuery } from './import.service';

const ANY = [...IMPORTERS, 'imp.history.view'];

function download(res: Response, f: { content: Buffer; mediaType: string; name: string }) {
  res.setHeader('Content-Type', f.mediaType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(f.content);
}

@Controller('imports')
export class ImportsController {
  constructor(private readonly s: ImportService) {}

  @Get('templates') @RequirePermission(...IMPORTERS)
  templates(@Access() a: AccessContext) {
    return this.s.templates(a);
  }

  /** The template for one context, such as ?sheetId= for marks or ?subjectId= for questions. */
  @Get('templates/:code') @RequirePermission(...IMPORTERS)
  async template(@Access() a: AccessContext, @Param('code') code: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.template(a, code, q));
  }

  /** The request body is the .xlsx itself; X-File-Name carries its URL-encoded name. */
  @Post('check') @HttpCode(200) @RequirePermission(...IMPORTERS)
  async check(@Access() a: AccessContext, @Query() q: Record<string, unknown>, @Req() req: Request, @Headers('x-file-name') name: string | undefined, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.check(a, String(q.template ?? ''), q, req.body, name));
  }

  @Get() @RequirePermission(...ANY)
  list(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.list(a, parse(listQuery, q));
  }

  @Get(':id') @RequirePermission(...ANY)
  async get(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.get(a, parseId(id)));
  }

  @Post(':id/confirm') @HttpCode(200) @RequirePermission(...IMPORTERS)
  async confirm(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.confirm(a, parseId(id), parseIfMatch(m)));
  }

  @Post(':id/discard') @HttpCode(200) @RequirePermission(...IMPORTERS)
  async discard(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Res({ passthrough: true }) res: Response) {
    return withEtag(res, await this.s.discard(a, parseId(id), parseIfMatch(m)));
  }

  @Get(':id/file') @RequirePermission(...ANY)
  async file(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.file(a, parseId(id)));
  }

  @Get(':id/errors') @RequirePermission(...ANY)
  async errors(@Access() a: AccessContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return download(res, await this.s.errorReport(a, parseId(id)));
  }
}
