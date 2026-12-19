import { z } from 'zod';
import { Problem } from './problem';

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Problem(
      422,
      'validation',
      'Validation failed',
      'One or more fields are invalid',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data;
}

export const uuid = z.string().uuid();
export const code = z.string().trim().regex(/^[A-Za-z0-9_-]{2,32}$/, 'letters, digits, _ or -, 2 to 32 characters');
export const name = z.string().trim().min(2).max(200);

export function parseId(value: string): string {
  const r = uuid.safeParse(value);
  if (!r.success) throw new Problem(404, 'not-found', 'Resource not found');
  return r.data;
}

/** Reads If-Match: "<version>" and returns the version number. */
export function parseIfMatch(header: string | undefined): number {
  if (!header) throw new Problem(428, 'precondition-required', 'If-Match header is required', 'Send the ETag you read');
  const m = /^(?:W\/)?"(\d+)"$/.exec(header.trim());
  if (!m) throw new Problem(400, 'bad-request', 'Malformed If-Match header');
  return Number(m[1]);
}

/**
 * The update form of a create schema: every field optional and without its default, so a
 * partial update (PATCH) changes only the fields it sends. A plain `.partial()` keeps zod
 * defaults, which would silently reset fields the caller left out.
 */
export function updateOf<T extends z.ZodObject>(schema: T) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([k, v]) => {
      let f = v as z.ZodType;
      while (f instanceof z.ZodDefault || f instanceof z.ZodOptional) f = (f as z.ZodDefault<z.ZodType> | z.ZodOptional<z.ZodType>).unwrap() as z.ZodType;
      return [k, f.optional()];
    }),
  );
  return z.strictObject(shape) as unknown as ReturnType<T['partial']>;
}
