import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config';
import type { Transport } from '../ntf/transport';

export interface OutgoingMessage {
  to: string;
  template: 'password_reset' | 'account_invite' | 'application_received' | 'attendance_shortage' | 'result_published';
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

const SUBJECTS: Record<OutgoingMessage['template'], string> = {
  password_reset: 'Reset your UCMAQS password',
  account_invite: 'You have been invited to UCMAQS',
  application_received: 'Your admission application was received',
  attendance_shortage: 'Attendance below the required level',
  result_published: 'Your result has been published',
};

/** Renders the plain-text body. Links point at the web app's password page. */
export function renderMessage(m: OutgoingMessage, webBaseUrl: string): { subject: string; body: string } {
  const link = `${webBaseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(m.data.token ?? '')}`;
  if (m.template === 'application_received') {
    const status = `${webBaseUrl.replace(/\/$/, '')}/apply/status?no=${encodeURIComponent(m.data.applicationNo ?? '')}&token=${encodeURIComponent(m.data.token ?? '')}`;
    return {
      subject: SUBJECTS[m.template],
      body: `Your application ${m.data.applicationNo} was received.\n\nFollow its progress here (keep this link private):\n${status}\n`,
    };
  }
  if (m.template === 'result_published') {
    const revised = m.data.revision !== '1';
    return {
      subject: revised ? 'Your result has been revised' : SUBJECTS[m.template],
      body:
        `${m.data.name}: the ${revised ? `revised result (revision ${m.data.revision})` : 'result'} for period ${m.data.period} of ${m.data.batch} ` +
        `is published. Status: ${m.data.status}. SGPA: ${m.data.sgpa}.\n\nSign in or contact the college to see the details.\n`,
    };
  }
  if (m.template === 'attendance_shortage') {
    return {
      subject: SUBJECTS[m.template],
      body:
        `Attendance for ${m.data.name} (${m.data.enrolmentNo}) in ${m.data.term} is ${m.data.percent}%. ` +
        `The regulation requires at least ${m.data.minimum}%.\n\nPlease contact the college if you have questions.\n`,
    };
  }
  const body =
    m.template === 'account_invite'
      ? `An account has been created for you.\n\nSet your password within 72 hours:\n${link}\n`
      : `Someone asked to reset the password for this account.\n\nIf it was you, open this link within 30 minutes:\n${link}\n\nIf not, ignore this message.\n`;
  return { subject: SUBJECTS[m.template], body };
}

@Injectable()
export class DevMailer extends Mailer {
  private readonly logger = new Logger('DevMailer');
  readonly outbox: OutgoingMessage[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    super();
  }

  async send(message: OutgoingMessage): Promise<void> {
    this.outbox.push(message);
    const dir = this.config.MAIL_OUTBOX_DIR;
    if (!dir) {
      this.logger.log(`queued ${message.template} for ${message.to}`);
      return;
    }
    const { subject, body } = renderMessage(message, this.config.WEB_BASE_URL);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const safeTo = message.to.replace(/[^a-zA-Z0-9@._-]/g, '_');
    const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${message.template}-${safeTo}.txt`);
    await writeFile(file, `To: ${message.to}\nSubject: ${subject}\n\n${body}`, { mode: 0o600 });
    this.logger.log(`wrote ${message.template} for ${message.to} to ${file}`);
  }
}

/** Sends through the server's email provider (EMAIL_TRANSPORT=smtp). */
export class TransportMailer extends Mailer {
  constructor(
    private readonly config: AppConfig,
    private readonly transport: Transport,
  ) {
    super();
  }

  async send(message: OutgoingMessage): Promise<void> {
    const { subject, body } = renderMessage(message, this.config.WEB_BASE_URL);
    await this.transport.send({ channel: 'email', to: message.to, subject, body });
  }
}
