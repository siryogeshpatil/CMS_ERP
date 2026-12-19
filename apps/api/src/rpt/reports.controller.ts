import { Controller, Get, Param, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { AccessContext } from '../auth/access';
import { Access } from '../auth/decorators';
import { parse } from '../common/validation';
import { type FileOut, ReportsService, runQuery } from './reports.service';

@Controller('reports')
export class ReportsController {
  constructor(private readonly s: ReportsService) {}

  /** The reports the user can run, with their filters and columns. */
  @Get()
  catalogue(@Access() a: AccessContext) {
    return this.s.catalogue(a);
  }

  /** Choices for the filter boxes, within the user's reach. */
  @Get('options')
  options(@Access() a: AccessContext) {
    return this.s.options(a);
  }

  /** Runs a report; format=csv, xlsx or pdf sends it as a download. */
  @Get(':key')
  async run(@Access() a: AccessContext, @Param('key') key: string, @Query() q: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const out = await this.s.run(a, key, parse(runQuery, q));
    if (!('content' in out)) return out;
    const f = out as FileOut;
    res.setHeader('Content-Type', f.mediaType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(f.content);
  }
}
