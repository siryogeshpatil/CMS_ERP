import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { APP_CONFIG, type AppConfig } from '../common/config';

export type Channel = 'email' | 'sms' | 'whatsapp';

export interface ChannelMessage {
  channel: Channel;
  to: string;
  /** Email only. */
  subject?: string;
  body: string;
  /** SMS only: the template registered on the operator's DLT platform. */
  dltTemplateId?: string;
  /** WhatsApp only: the approved template, its language and its parameters in order. */
  waTemplateName?: string;
  language?: string;
  parameters?: string[];
  /** Email only: extra headers, such as List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Email only. */
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/**
 * Hands email and SMS to the providers this server is set up with. Credentials come from the
 * server's environment only; nothing about the providers reaches the browser.
 */
@Injectable()
export class Transport {
  private readonly log = new Logger('Transport');
  private readonly smtp?: Transporter;
  /** Development and tests: what would have been sent. */
  readonly outbox: ChannelMessage[] = [];
  /** Tests: the next sends fail with this error. */
  failNext: { count: number; error: string } | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.EMAIL_TRANSPORT === 'smtp') this.smtp = nodemailer.createTransport(config.SMTP_URL as string);
  }

  /** The channels that can send at all on this server. */
  channels(): Channel[] {
    const out: Channel[] = ['email'];
    if (this.config.SMS_TRANSPORT !== 'off') out.push('sms');
    if (this.config.WHATSAPP_TRANSPORT !== 'off') out.push('whatsapp');
    return out;
  }

  /** Sends one message; resolves with the provider's reference, or throws. */
  async send(m: ChannelMessage): Promise<string> {
    if (this.failNext && this.failNext.count > 0) {
      this.failNext.count -= 1;
      throw new Error(this.failNext.error);
    }
    if (m.channel === 'email' && this.smtp) {
      const info = await this.smtp.sendMail({ from: this.config.EMAIL_FROM, to: m.to, subject: m.subject, text: m.body, attachments: m.attachments, headers: m.headers });
      return String(info.messageId ?? '');
    }
    if (m.channel === 'sms' && this.config.SMS_TRANSPORT === 'http') return this.postSms(m);
    if (m.channel === 'sms' && this.config.SMS_TRANSPORT === 'off') throw new Error('SMS is not set up on this server');
    if (m.channel === 'whatsapp' && this.config.WHATSAPP_TRANSPORT === 'http') return this.postWhatsapp(m);
    if (m.channel === 'whatsapp' && this.config.WHATSAPP_TRANSPORT === 'off') throw new Error('WhatsApp is not set up on this server');
    return this.keep(m);
  }

  private async postSms(m: ChannelMessage): Promise<string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.SMS_HTTP_TOKEN) headers.Authorization = `Bearer ${this.config.SMS_HTTP_TOKEN}`;
    const res = await fetch(this.config.SMS_HTTP_URL as string, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: m.to, message: m.body, dltTemplateId: m.dltTemplateId, sender: this.config.SMS_SENDER_ID }),
      signal: AbortSignal.timeout(15000),
    });
    const text = (await res.text()).slice(0, 500);
    if (!res.ok) throw new Error(`SMS gateway answered ${res.status}: ${text}`);
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      return String(j.id ?? j.messageId ?? j.request_id ?? '');
    } catch {
      return '';
    }
  }

  private async postWhatsapp(m: ChannelMessage): Promise<string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.WHATSAPP_HTTP_TOKEN) headers.Authorization = `Bearer ${this.config.WHATSAPP_HTTP_TOKEN}`;
    const res = await fetch(this.config.WHATSAPP_HTTP_URL as string, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: m.to, template: m.waTemplateName, language: m.language, parameters: m.parameters ?? [] }),
      signal: AbortSignal.timeout(15000),
    });
    const text = (await res.text()).slice(0, 500);
    if (!res.ok) throw new Error(`WhatsApp provider answered ${res.status}: ${text}`);
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      return String(j.id ?? j.messageId ?? (Array.isArray(j.messages) ? (j.messages[0] as { id?: string })?.id : '') ?? '');
    } catch {
      return '';
    }
  }

  /** Development: keeps the message, and writes it to MAIL_OUTBOX_DIR when that is set. */
  private async keep(m: ChannelMessage): Promise<string> {
    this.outbox.push(m);
    const ref = `dev-${Date.now()}-${this.outbox.length}`;
    const dir = this.config.MAIL_OUTBOX_DIR;
    if (dir) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const safeTo = m.to.replace(/[^a-zA-Z0-9@._+-]/g, '_');
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${m.channel}-${safeTo}.txt`);
      const head =
        m.channel === 'email'
          ? `To: ${m.to}\nSubject: ${m.subject}\n`
          : m.channel === 'whatsapp'
            ? `WhatsApp to: ${m.to}\nTemplate: ${m.waTemplateName} (${m.language})\nParameters: ${JSON.stringify(m.parameters ?? [])}\n`
            : `SMS to: ${m.to}\nDLT template: ${m.dltTemplateId}\n`;
      await writeFile(file, `${head}\n${m.body}`, { mode: 0o600 });
      for (const a of m.attachments ?? []) await writeFile(`${file}.${a.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`, a.content, { mode: 0o600 });
    }
    this.log.log(`kept ${m.channel} for delivery reference ${ref}`);
    return ref;
  }
}

/** Fills {{name}}, {{title}}, {{body}}, {{link}} and {{institution}}. */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([^}]*)\}\}/g, (all, key: string) => {
    const k = key.trim();
    return k in values ? values[k] : all;
  });
}

/** The placeholders of a template in the order they appear, which is the order WhatsApp parameters go in. */
export function placeholderOrder(template: string): string[] {
  return [...template.matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1].trim());
}
