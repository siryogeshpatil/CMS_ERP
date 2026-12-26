import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext, Target } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';

const precondition = () => new Problem(412, 'precondition-failed', 'This record was changed by someone else', 'Reload it and try again');
/** How often the server looks for reminders that are due; each approver gets one per repeat period. */
const SWEEP_EVERY_MS = 60 * 60_000;

export const reminderQuery = z.object({ institutionId: uuid });
export const reminderPut = z.strictObject({
  institutionId: uuid,
  active: z.boolean(),
  afterDays: z.number().int().min(1).max(30),
  repeatDays: z.number().int().min(1).max(30),
});

const COLS = `version, active, after_days as "afterDays", repeat_days as "repeatDays"`;

/** Reminders to approvers about leave, marks and fee relief that have waited too long. */
@Injectable()
export class WaitingRemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Reminders');
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(`Reminders failed: ${(e as Error).message}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Sends the reminders due at every institution that has them on. */
  sweep(): Promise<number> {
    return this.db.authTx(async (tx) => (await tx.query('select ntf.remind_waiting(null) as n')).rows[0].n as number);
  }

  get(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, institutionId);
      const s = (await tx.query(`select ${COLS} from ntf.reminder_settings where institution_id = $1`, [institutionId])).rows[0];
      const waiting = (
        await tx.query(
          `select coalesce(sum(leave), 0)::int as leave, coalesce(sum(marks), 0)::int as marks, coalesce(sum(fees), 0)::int as fees, count(*)::int as people
             from ntf.waiting_for($1, $2)`,
          [institutionId, s?.afterDays ?? 1],
        )
      ).rows[0];
      return { institutionId: t.institutionId, settings: s ?? null, waiting };
    });
  }

  put(access: AccessContext, version: number, input: z.infer<typeof reminderPut>) {
    return this.db.tx(access, async (tx) => {
      const t = await this.institution(tx, access, input.institutionId);
      const cur = (await tx.query('select version from ntf.reminder_settings where institution_id = $1', [input.institutionId])).rows[0];
      if ((cur?.version ?? 0) !== version) throw precondition();
      if (cur) {
        await tx.query('update ntf.reminder_settings set active = $2, after_days = $3, repeat_days = $4, updated_by = $5 where institution_id = $1', [
          input.institutionId, input.active, input.afterDays, input.repeatDays, access.user.id,
        ]);
      } else {
        await tx.query(
          `insert into ntf.reminder_settings (group_id, institution_id, active, after_days, repeat_days, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $6)`,
          [t.groupId, input.institutionId, input.active, input.afterDays, input.repeatDays, access.user.id],
        );
      }
      return (await tx.query(`select ${COLS} from ntf.reminder_settings where institution_id = $1`, [input.institutionId])).rows[0];
    });
  }

  /** Sends this institution's due reminders now, instead of waiting for the hourly run. */
  run(access: AccessContext, institutionId: string) {
    return this.db.tx(access, async (tx) => {
      await this.institution(tx, access, institutionId);
      const s = (await tx.query('select active from ntf.reminder_settings where institution_id = $1', [institutionId])).rows[0];
      if (!s?.active) throw new Problem(409, 'conflict', 'Conflict', 'Turn reminders on first');
      return { sent: (await tx.query('select ntf.remind_waiting($1) as n', [institutionId])).rows[0].n as number };
    });
  }

  private async institution(tx: Tx, access: AccessContext, id: string): Promise<Target> {
    const r = (await tx.query('select group_id as "groupId", id as "institutionId" from org.institutions where id = $1', [id])).rows[0] as Target | undefined;
    if (!r) throw notFound('Institution');
    access.assert('ntf.template.manage', r);
    return r;
  }
}
