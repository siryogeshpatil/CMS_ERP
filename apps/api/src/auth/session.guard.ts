import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { forbidden, Problem } from '../common/problem';
import { AuthService } from './auth.service';
import { sha256, safeEqual } from './crypto';
import { type AuthedRequest, IS_PUBLIC, REQUIRED_PERMISSIONS, requestMeta } from './decorators';

export const SESSION_COOKIE = 'ucmaqs_sid';
export const CSRF_COOKIE = 'ucmaqs_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Global guard: authenticates the session cookie, checks CSRF and route permissions. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const meta = requestMeta(req);
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    const result = token ? await this.auth.authenticate(token, meta) : null;
    if (!result) throw new Problem(401, 'unauthenticated', 'Sign in to continue');

    if (!SAFE_METHODS.has(req.method)) {
      const header = req.headers[CSRF_HEADER];
      const csrf = Array.isArray(header) ? header[0] : header;
      if (!csrf || !safeEqual(sha256(csrf), result.csrfHash)) {
        throw new Problem(403, 'csrf', 'Missing or invalid CSRF token');
      }
    }

    req.access = result.access;
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, targets);
    if (required?.length && !required.some((p) => result.access.has(p))) {
      throw forbidden(`Requires one of: ${required.join(', ')}`);
    }
    return true;
  }
}
