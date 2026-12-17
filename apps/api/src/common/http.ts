import type { Request, Response } from 'express';

/** Sets the ETag from the row version so clients can send If-Match on update. */
export function withEtag<T extends { version: number }>(res: Response, row: T): T {
  res.setHeader('ETag', `"${row.version}"`);
  return row;
}

/** Optional audit reason supplied by the client (shown in the audit log). */
export function reasonOf(req: Request): string | undefined {
  const v = req.headers['x-reason'];
  const s = Array.isArray(v) ? v[0] : v;
  return s ? decodeURIComponent(s).slice(0, 500) : undefined;
}
