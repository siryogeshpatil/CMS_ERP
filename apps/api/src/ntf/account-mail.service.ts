import { Injectable, Logger } from '@nestjs/common';
import { Mailer, type OutgoingMessage } from '../auth/mailer';
import { DbService } from '../common/db.service';

type AccountTemplate = Extract<OutgoingMessage['template'], 'account_invite' | 'password_reset'>;
const KIND: Record<AccountTemplate, string> = { account_invite: 'account.invite', password_reset: 'account.password_reset' };

/**
 * Sends account emails (invites and password reset links) and records each one, sent or failed,
 * in the delivery log of the institutions where the person holds a role. The link is never logged.
 */
@Injectable()
export class AccountMail {
  private readonly log = new Logger('AccountMail');

  constructor(
    private readonly mailer: Mailer,
    private readonly db: DbService,
  ) {}

  async send(userId: string, to: string, template: AccountTemplate, token: string): Promise<void> {
    let error: Error | null = null;
    try {
      await this.mailer.send({ to, template, data: { token } });
    } catch (e) {
      error = e as Error;
      this.log.warn(`An ${template} email could not be sent: ${error.message}`);
    }
    try {
      await this.db.authTx((tx) => tx.query('select ntf.log_account_email($1, $2, $3, $4)', [userId, KIND[template], !error, error ? error.message : null]));
    } catch (e) {
      // The email itself matters more than its log entry.
      this.log.error(`Could not log an account email: ${(e as Error).message}`);
    }
    if (error) throw error;
  }
}
