import { HttpException } from '@nestjs/common';

export interface FieldError {
  path: string;
  message: string;
}

/** An RFC 9457 problem. `type` is a short slug, expanded to a URI in the response. */
export class Problem extends HttpException {
  constructor(
    status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly errors?: FieldError[],
    /** Extra, non-sensitive members added to the problem body (RFC 9457 extensions). */
    readonly extra?: Record<string, unknown>,
  ) {
    super({ slug, title, detail, errors }, status);
  }
}

export const notFound = (what = 'Resource') => new Problem(404, 'not-found', `${what} not found`);
export const forbidden = (detail?: string) =>
  new Problem(403, 'forbidden', 'You do not have permission for this action', detail);
export const conflict = (detail: string) => new Problem(409, 'conflict', 'Conflict', detail);
export const unprocessable = (detail: string, errors?: FieldError[]) =>
  new Problem(422, 'validation', 'Validation failed', detail, errors);
