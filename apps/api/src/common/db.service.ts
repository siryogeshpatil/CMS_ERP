import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import type { AccessContext } from '../auth/access';
import { APP_CONFIG, type AppConfig } from './config';
import { conflict, forbidden, Problem, unprocessable } from './problem';

// Dates (no time zone) stay as YYYY-MM-DD strings instead of shifting through JS Date.
pg.types.setTypeParser(1082, (v) => v);

export type Tx = pg.PoolClient;

@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool: pg.Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 20 });
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /**
   * Runs `fn` in one transaction with the caller's tenant context set for RLS.
   * Every request that touches tenant data must go through here.
   */
  async tx<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>, opts: { reason?: string } = {}): Promise<T> {
    return this.run(fn, {
      'app.user_id': access.user.id,
      'app.platform': access.isPlatform ? 'on' : 'off',
      'app.group_ids': pgArray(access.groupIds),
      'app.full_group_ids': pgArray(access.fullGroupIds),
      'app.institution_ids': pgArray(access.institutionIds),
      'app.request_id': access.requestId,
      'app.ip': access.ip ?? '',
      'app.reason': opts.reason ?? '',
    });
  }

  /**
   * Transaction for the authentication flow, before a tenant context exists.
   * Only the auth module uses this; it can reach iam.users and iam.sessions
   * (not under RLS) and the caller's own role assignments.
   */
  async authTx<T>(fn: (tx: Tx) => Promise<T>, userId?: string, meta: { requestId?: string; ip?: string | null } = {}) {
    return this.run(fn, {
      'app.user_id': userId ?? '',
      'app.platform': 'off',
      'app.request_id': meta.requestId ?? '',
      'app.ip': meta.ip ?? '',
    });
  }

  private async run<T>(fn: (tx: Tx) => Promise<T>, settings: Record<string, string>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const keys = Object.keys(settings);
      await client.query(
        `select ${keys.map((_, i) => `set_config($${i * 2 + 1}, $${i * 2 + 2}, true)`).join(', ')}`,
        keys.flatMap((k) => [k, settings[k]]),
      );
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw mapPgError(err);
    } finally {
      client.release();
    }
  }
}

function pgArray(ids: string[]): string {
  return `{${ids.join(',')}}`;
}

/** Translates PostgreSQL errors into problems; anything else passes through. */
export function mapPgError(err: unknown): unknown {
  if (err instanceof Problem || !(err instanceof Error) || !('code' in err)) return err;
  const e = err as Error & { code: string; constraint?: string; detail?: string };
  switch (e.code) {
    case '23505':
      if (e.constraint === 'questions_no_duplicates') return conflict('The same question (subject, type and wording) is already in the bank');
      return conflict(`A record with the same ${describeConstraint(e.constraint)} already exists`);
    case '23P01':
      return conflict('This overlaps an existing record for the same period');
    case '23503':
      return unprocessable('A referenced record does not exist or is not in your scope');
    case '23514':
    case '22P02':
    case '22007':
    case '22008':
      return unprocessable('A value is outside the allowed range or format');
    case '55000':
      // Raised by our own triggers (for example, editing a published version); the message is written for users.
      return conflict(e.message.charAt(0).toUpperCase() + e.message.slice(1));
    case '22023':
      // Raised by our own triggers for a value they refuse; the message is written for users.
      return unprocessable(e.message.charAt(0).toUpperCase() + e.message.slice(1));
    case '42501':
      return forbidden('The database refused this change for your scope');
    default:
      return err;
  }
}

function describeConstraint(constraint?: string): string {
  if (!constraint) return 'key';
  if (constraint.includes('code')) return 'code';
  if (constraint.includes('email')) return 'email';
  if (constraint.includes('mobile')) return 'mobile number';
  return 'key';
}
