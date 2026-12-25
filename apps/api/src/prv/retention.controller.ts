import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { AccessContext } from '../auth/access';
import { Access, RequirePermission } from '../auth/decorators';
import { parse } from '../common/validation';
import { category, previewQuery, RetentionService, retentionPut, retentionQuery } from './retention.service';

const M = 'prv.retention.manage';
const V = 'prv.record.view';

@Controller('retention')
export class RetentionController {
  constructor(private readonly s: RetentionService) {}

  @Get() @RequirePermission(M, V)
  get(@Access() a: AccessContext, @Query() q: Record<string, unknown>) {
    return this.s.overview(a, parse(retentionQuery, q).institutionId);
  }

  /** What a rule would remove with the given period, without removing anything. */
  @Get(':category/preview') @RequirePermission(M, V)
  preview(@Access() a: AccessContext, @Param('category') c: string, @Query() q: Record<string, unknown>) {
    return this.s.preview(a, parse(category, c), parse(previewQuery, q));
  }

  @Put(':category') @RequirePermission(M)
  put(@Access() a: AccessContext, @Param('category') c: string, @Body() b: unknown) {
    return this.s.put(a, parse(category, c), parse(retentionPut, b));
  }

  @Post(':category/run') @HttpCode(200) @RequirePermission(M)
  run(@Access() a: AccessContext, @Param('category') c: string, @Body() b: unknown) {
    return this.s.runNow(a, parse(category, c), parse(retentionQuery, b).institutionId);
  }
}
