import { Controller, Get, Inject, Injectable, Query } from '@nestjs/common';
import { z } from 'zod';
import type { RequestMeta } from '../auth/auth.service';
import { Meta, Public } from '../auth/decorators';
import { RateLimiter } from '../auth/rate-limit';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { DbService } from '../common/db.service';
import { Problem } from '../common/problem';
import { parse } from '../common/validation';

export const verifyQuery = z.object({
  number: z.string().trim().min(3).max(60),
  code: z.string().trim().min(1).max(40),
});

/** Checks a certificate or letter by its number and check code, for anyone holding the paper. */
@Injectable()
export class VerifyService {
  constructor(private readonly db: DbService) {}

  async check(number: string, code: string) {
    const v = await this.db.authTx(async (tx) => (await tx.query('select ops.verify_document($1, $2) as v', [number, code])).rows[0].v);
    if (!v) throw new Problem(404, 'not-found', 'No certificate or letter matches', 'Check the reference number and the check code printed beside the QR code.');
    return v;
  }
}

@Controller('public/verify')
export class VerifyController {
  constructor(
    private readonly s: VerifyService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public() @Get()
  check(@Query() q: Record<string, unknown>, @Meta() meta: RequestMeta) {
    this.limiter.check(`verify:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const { number, code } = parse(verifyQuery, q);
    return this.s.check(number, code);
  }
}
