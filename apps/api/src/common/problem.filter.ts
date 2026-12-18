import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { mapPgError } from './db.service';
import { Problem } from './problem';

const TYPE_BASE = 'https://docs.ucmaqs.app/problems/';

/** Writes every error as RFC 9457 application/problem+json, never leaking internals. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(raw: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const err = mapPgError(raw);
    const traceId = req.requestId;

    let status = 500;
    let body: Record<string, unknown> = { type: `${TYPE_BASE}internal`, title: 'Something went wrong' };

    if (err instanceof Problem) {
      status = err.getStatus();
      body = { ...err.extra, type: `${TYPE_BASE}${err.slug}`, title: err.title, detail: err.detail, errors: err.errors };
      const retry = (err as Problem & { retryAfter?: number }).retryAfter;
      if (retry) res.setHeader('Retry-After', String(retry));
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      const slug = status === 404 ? 'not-found' : status === 400 ? 'bad-request' : 'http-error';
      body = { type: `${TYPE_BASE}${slug}`, title: err.message };
    } else {
      this.logger.error({ traceId, path: req.path, err: err instanceof Error ? err.stack : err });
    }

    res
      .status(status)
      .type('application/problem+json')
      .json({ ...body, status, instance: req.originalUrl, traceId });
  }
}
