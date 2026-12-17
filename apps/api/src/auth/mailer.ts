import { Injectable, Logger } from '@nestjs/common';

export interface OutgoingMessage {
  to: string;
  template: 'password_reset' | 'account_invite';
  data: Record<string, string>;
}

/**
 * Outbound messages. Phase 1 ships a development adapter that keeps messages in
 * memory (tests read them) and logs that a message was sent, never its secret.
 * The email/SMS adapters arrive with the notification module (Phase 8 hardening).
 */
export abstract class Mailer {
  abstract send(message: OutgoingMessage): Promise<void>;
}

@Injectable()
export class DevMailer extends Mailer {
  private readonly logger = new Logger('DevMailer');
  readonly outbox: OutgoingMessage[] = [];

  async send(message: OutgoingMessage): Promise<void> {
    this.outbox.push(message);
    this.logger.log(`queued ${message.template} for ${message.to}`);
  }
}
