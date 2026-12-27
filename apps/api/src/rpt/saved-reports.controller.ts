import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { Access } from '../auth/decorators';
import { parse, parseId, parseIfMatch } from '../common/validation';
import type { FileOut } from './reports.service';
import * as S from './saved-reports.service';

/** The user's own saved reports. Who may run each report is checked by the report itself. */
@Controller('saved-reports')
export class SavedReportsController {
  constructor(private readonly s: S.SavedReportsService) {}

  @Get()
  list(@Access() a: AccessContext) {
    return this.s.list(a);
  }

  /** Saved reports colleagues have sent to the caller. */
  @Get('received')
  received(@Access() a: AccessContext) {
    return this.s.received(a);
  }

  /** Stops receiving a colleague's saved report. */
  @Post(':id/leave') @HttpCode(204)
  leave(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.leave(a, parseId(id));
  }

  @Post()
  create(@Access() a: AccessContext, @Body() b: unknown) {
    return this.s.create(a, parse(S.savedCreate, b));
  }

  @Patch(':id')
  update(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string, @Body() b: unknown) {
    return this.s.update(a, parseId(id), parseIfMatch(m), parse(S.savedPatch, b));
  }

  @Delete(':id') @HttpCode(204)
  remove(@Access() a: AccessContext, @Param('id') id: string, @Headers('if-match') m: string) {
    return this.s.remove(a, parseId(id), parseIfMatch(m));
  }

  /** Runs it now; format=csv, xlsx or pdf sends it as a download. */
  @Get(':id/run')
  async run(@Access() a: AccessContext, @Param('id') id: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const { format } = parse(z.object({ format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }), q);
    const out = await this.s.run(a, parseId(id), format);
    if (!('content' in out)) return out;
    const f = out as FileOut;
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }

  /** Emails it to the owner now, as the schedule would. */
  @Post(':id/send') @HttpCode(200)
  send(@Access() a: AccessContext, @Param('id') id: string) {
    return this.s.sendNow(a, parseId(id));
  }
}
