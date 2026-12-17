import { Injectable } from '@nestjs/common';
import { Problem } from '../common/problem';

/**
 * Fixed-window limiter kept in process memory. Adequate for a single API
 * instance; replaced by a Redis-backed limiter when the API is scaled out.
 */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();

  check(key: string, limit: number, windowMs = 60_000): void {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      this.hits.set(key, { windowStart: now, count: 1 });
      return;
    }
    entry.count += 1;
    if (entry.count > limit) {
      const retry = Math.ceil((entry.windowStart + windowMs - now) / 1000);
      const p = new Problem(429, 'rate-limited', 'Too many requests', `Try again in ${retry} seconds`);
      (p as Problem & { retryAfter?: number }).retryAfter = retry;
      throw p;
    }
    if (this.hits.size > 50_000) this.hits.clear();
  }

  reset(): void {
    this.hits.clear();
  }
}
