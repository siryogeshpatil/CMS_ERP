import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { AccessContext } from './access';
import type { RequestMeta } from './auth.service';
import { randomUUID } from 'node:crypto';

export const IS_PUBLIC = 'ucmaqs:public';
export const REQUIRED_PERMISSIONS = 'ucmaqs:permissions';

/** Route needs no session (sign-in, password reset). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Route needs at least one of these permissions somewhere in the user's scopes.
 * Services then check the exact scope of the record with access.assert().
 */
export const RequirePermission = (...codes: string[]) => SetMetadata(REQUIRED_PERMISSIONS, codes);

export type AuthedRequest = Request & { access?: AccessContext; requestId?: string };

export const Access = createParamDecorator((_: unknown, ctx: ExecutionContext): AccessContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.access) throw new Error('Access context missing: route is not behind the session guard');
  return req.access;
});

export function requestMeta(req: AuthedRequest): RequestMeta {
  req.requestId ??= headerValue(req, 'x-request-id')?.slice(0, 64) || randomUUID();
  return { requestId: req.requestId, ip: req.ip ?? null, userAgent: headerValue(req, 'user-agent') ?? null };
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta =>
  requestMeta(ctx.switchToHttp().getRequest<AuthedRequest>()),
);

function headerValue(req: Request, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}
