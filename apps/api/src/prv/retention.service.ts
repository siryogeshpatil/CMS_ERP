import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { FileStore } from '../files/file-store';

const MANAGE = 'prv.retention.manage';
const VIEW = 'prv.record.view';
const SWEEP_EVERY_MS = 60 * 60 * 1000;

export const RETENTION_CATEGORIES = ['applications', 'former_students', 'notifications'] as const;
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

export const retentionQuery = z.object({ institutionId: uuid });
export const retentionPut = z.strictObject({
  institutionId: uuid,
  keepMonths: z.coerce.number().int().min(1).max(600),
  enabled: z.boolean(),
  /** Required when an existing rule is changed. */
  version: z.number().int().positive().optional(),
});
export const previewQuery = z.object({ institutionId: uuid, keepMonths: z.coerce.number().int().min(1).max(600) });
export const category = z.enum(RETENTION_CATEGORIES);

/** Retention: each institution's own periods for deleting personal data it no longer needs; off until turned on. */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Retention');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: DbService,
    private readonly files: FileStore,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`Retention run failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** The daily run of every enabled rule; returns how many rows were removed. */
  async sweep(): Promise<number> {
    const due = await this.db.authTx(async (tx) => (await tx.query('select institution_id as inst, category from prv.retention_due()')).rows as { inst: string; category: string }[]);
    let removed = 0;
    for (const d of due) {
      const r = await this.db.authTx(async (tx) => (await tx.query('select removed, storage_keys as keys from prv.retention_apply($1, $2, null)', [d.inst, d.category])).rows[0]);
      removed += r.removed as number;
      await this.discard(r.keys as string[]);
    }
    return removed;
  }

  overview(access: AccessContext, institutionId: string) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      if (!access.has(MANAGE, t) && !access.has(VIEW, t)) throw notFound('Institution');
      const rules = (
        await tx.query(
          `select id, version, category, keep_months as "keepMonths", enabled, updated_at as "updatedAt" from prv.retention_rules where institution_id = $1 order by category`,
          [institutionId],
        )
      ).rows;
      const runs = (
        await tx.query(
          `select r.id, r.category, r.keep_months as "keepMonths", r.cutoff::text as cutoff, r.removed, r.ran_at as "ranAt", u.display_name as "runBy"
             from prv.retention_runs r left join iam.users u on u.id = r.run_by where r.institution_id = $1 order by r.ran_at desc limit 30`,
          [institutionId],
        )
      ).rows;
      return { rules, runs, canManage: access.has(MANAGE, t) };
    });
  }

  put(access: AccessContext, cat: RetentionCategory, input: z.infer<typeof retentionPut>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, input.institutionId);
      access.assert(MANAGE, t);
      const existing = (await tx.query('select id, version from prv.retention_rules where institution_id = $1 and category = $2', [input.institutionId, cat])).rows[0];
      if (!existing) {
        await tx.query(
          `insert into prv.retention_rules (group_id, institution_id, category, keep_months, enabled, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6)`,
          [t.groupId, input.institutionId, cat, input.keepMonths, input.enabled, access.user.id],
        );
      } else {
        if (input.version !== existing.version) throw new Problem(412, 'precondition-failed', 'This rule was changed by someone else', 'Reload it and try again');
        await tx.query('update prv.retention_rules set keep_months = $2, enabled = $3, updated_by = $4 where id = $1', [existing.id, input.keepMonths, input.enabled, access.user.id]);
      }
      return (await tx.query(`select id, version, category, keep_months as "keepMonths", enabled from prv.retention_rules where institution_id = $1 and category = $2`, [input.institutionId, cat]))
        .rows[0];
    });
  }

  preview(access: AccessContext, cat: RetentionCategory, q: z.infer<typeof previewQuery>) {
    return this.run(access, async (tx) => {
      const t = await this.institution(tx, q.institutionId);
      if (!access.has(MANAGE, t) && !access.has(VIEW, t)) throw notFound('Institution');
      return (await tx.query('select prv.retention_preview($1, $2, $3) as p', [q.institutionId, cat, q.keepMonths])).rows[0].p;
    });
  }

  /** Applies a rule now, as the signed-in user. */
  async runNow(access: AccessContext, cat: RetentionCategory, institutionId: string) {
    const r = await this.run(access, async (tx) => {
      const t = await this.institution(tx, institutionId);
      access.assert(MANAGE, t);
      return (await tx.query('select run_id as "runId", removed, storage_keys as keys from prv.retention_apply($1, $2, $3)', [institutionId, cat, access.user.id])).rows[0];
    });
    await this.discard(r.keys as string[]);
    return { runId: r.runId as string, removed: r.removed as number };
  }

  private async discard(keys: string[]) {
    for (const k of keys) await this.files.discard(k).catch((e) => this.log.error(`Could not remove a stored file: ${(e as Error).message}`));
  }

  private async institution(tx: Tx, id: string) {
    const { rows } = await tx.query('select group_id from org.institutions where id = $1', [id]);
    if (!rows[0]) throw notFound('Institution');
    return { groupId: rows[0].group_id as string, institutionId: id };
  }

  private run<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        if ((e as { code?: string }).code === '55000') throw new Problem(409, 'conflict', 'Conflict', 'This rule is off; turn it on first');
        throw e;
      }
    });
  }
}
