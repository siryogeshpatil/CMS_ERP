import { z } from 'zod';
import { parse } from './validation';

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z
    .string()
    .optional()
    .transform((c, ctx) => {
      if (!c) return undefined;
      const id = Buffer.from(c, 'base64url').toString('utf8');
      if (!z.string().uuid().safeParse(id).success) {
        ctx.addIssue({ code: 'custom', message: 'invalid cursor' });
        return z.NEVER;
      }
      return id;
    }),
});

export function parsePage(query: Record<string, unknown>) {
  return parse(pageQuery, { limit: query.limit, cursor: query.cursor });
}

/** Rows must be ordered by id (UUIDv7, time-ordered) and fetched with limit + 1. */
export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  return { data, nextCursor: hasMore ? Buffer.from(data[data.length - 1].id).toString('base64url') : null };
}
