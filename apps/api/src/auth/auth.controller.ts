import { Body, Controller, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../common/config';
import { parse } from '../common/validation';
import type { AccessContext } from './access';
import { AuthService, type IssuedSession, type RequestMeta } from './auth.service';
import { Access, Meta, Public } from './decorators';
import { RateLimiter } from './rate-limit';
import { CSRF_COOKIE, SESSION_COOKIE } from './session.guard';

const loginBody = z.strictObject({ email: z.string().trim().max(254), password: z.string().min(1).max(128) });
const mfaLoginBody = z.strictObject({ challengeToken: z.string().min(10).max(200), code: z.string().max(10) });
const codeBody = z.strictObject({ code: z.string().max(10) });
const forgotBody = z.strictObject({ email: z.string().trim().max(254) });
const resetBody = z.strictObject({ token: z.string().min(10).max(200), newPassword: z.string().max(128) });
const changeBody = z.strictObject({ currentPassword: z.string().max(128), newPassword: z.string().max(128) });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    this.limit(meta, 'login');
    const input = parse(loginBody, body);
    this.limiter.check(`login-email:${input.email.toLowerCase()}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
    const result = await this.auth.login(input.email, input.password, meta);
    if (result.status === 'mfa_required') return result;
    this.setCookies(res, result);
    return { status: 'ok', csrfToken: result.csrfToken };
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  async verifyMfa(@Body() body: unknown, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    this.limit(meta, 'mfa');
    const input = parse(mfaLoginBody, body);
    const result = await this.auth.verifyMfaLogin(input.challengeToken, input.code, meta);
    if (result.status !== 'ok') return result;
    this.setCookies(res, result);
    return { status: 'ok', csrfToken: result.csrfToken };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Access() access: AccessContext, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(access, meta);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.clearCookie(CSRF_COOKIE, { path: '/' });
  }

  @Get('me')
  me(@Access() access: AccessContext) {
    return {
      user: access.user,
      mfaVerified: access.mfaVerified,
      assignments: access.assignments.map((a) => ({
        id: a.id,
        role: a.roleCode,
        scopeType: a.scopeType,
        scopeId: a.scopeId,
        groupId: a.groupId,
        institutionId: a.institutionId,
      })),
      permissions: access.permissionCodes,
    };
  }

  @Post('mfa/enroll')
  @HttpCode(200)
  enroll(@Access() access: AccessContext) {
    return this.auth.startMfaEnrolment(access);
  }

  @Post('mfa/confirm')
  @HttpCode(204)
  async confirm(@Access() access: AccessContext, @Body() body: unknown, @Meta() meta: RequestMeta) {
    await this.auth.confirmMfaEnrolment(access, parse(codeBody, body).code, meta);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  async forgot(@Body() body: unknown, @Meta() meta: RequestMeta) {
    this.limit(meta, 'forgot');
    await this.auth.forgotPassword(parse(forgotBody, body).email, meta);
    return { status: 'accepted', detail: 'If the account exists, a reset link has been sent' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  async reset(@Body() body: unknown, @Meta() meta: RequestMeta) {
    this.limit(meta, 'reset');
    const input = parse(resetBody, body);
    await this.auth.resetPassword(input.token, input.newPassword, meta);
  }

  @Post('password/change')
  @HttpCode(204)
  async change(@Access() access: AccessContext, @Body() body: unknown, @Meta() meta: RequestMeta) {
    const input = parse(changeBody, body);
    await this.auth.changePassword(access, input.currentPassword, input.newPassword, meta);
  }

  private limit(meta: RequestMeta, bucket: string) {
    this.limiter.check(`${bucket}:${meta.ip ?? 'unknown'}`, this.config.AUTH_RATE_LIMIT_PER_MINUTE);
  }

  private setCookies(res: Response, session: IssuedSession) {
    const base: CookieOptions = {
      secure: this.config.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      expires: session.absoluteExpiresAt,
    };
    res.cookie(SESSION_COOKIE, session.token, { ...base, httpOnly: true });
    // Readable by the web app, which echoes it in the X-CSRF-Token header.
    res.cookie(CSRF_COOKIE, session.csrfToken, { ...base, httpOnly: false });
  }
}

