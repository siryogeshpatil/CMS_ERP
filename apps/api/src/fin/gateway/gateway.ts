import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../common/config';

/** A payment link on the gateway's own hosted page. */
export interface Link {
  ref: string;
  url: string;
}
/** What the gateway says about a link. */
export interface LinkState {
  status: 'created' | 'paid' | 'partially_paid' | 'expired' | 'cancelled';
  paymentId: string | null;
  /** Rupees paid so far. */
  amountPaid: number;
}
export interface LinkRequest {
  /** Our online payment id; sent as the reference so the gateway's records point back to it. */
  id: string;
  amount: number;
  description: string;
  customer: { name: string; email: string | null; contact: string | null };
  callbackUrl: string;
  expiresAt: Date;
}

/** HMAC-SHA256 hex digest compared in constant time. */
export function signatureMatches(payload: string | Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(payload).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
export const sign = (payload: string | Buffer, secret: string) => createHmac('sha256', secret).update(payload).digest('hex');

/**
 * The payment gateway, behind one small interface so the group can choose another (PayU and so on)
 * by adding an adapter. Keys stay on the server.
 */
@Injectable()
export class Gateway {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get name(): 'razorpay' | 'dev' | null {
    return this.config.PAYMENT_GATEWAY === 'off' ? null : this.config.PAYMENT_GATEWAY;
  }

  /** Where the gateway sends the student back to. */
  get webBase() {
    return this.config.WEB_BASE_URL;
  }

  get linkMinutes() {
    return this.config.PAYMENT_LINK_MINUTES;
  }

  async createLink(r: LinkRequest): Promise<Link> {
    if (this.name === 'dev') return { ref: `dev_${r.id.replace(/-/g, '')}`, url: `${this.config.WEB_BASE_URL}/pay/dev/${r.id}` };
    const res = await this.razorpay('POST', '/v1/payment_links', {
      amount: Math.round(r.amount * 100),
      currency: 'INR',
      accept_partial: false,
      reference_id: r.id.replace(/-/g, '').slice(0, 40),
      description: r.description.slice(0, 2048),
      customer: {
        name: r.customer.name,
        ...(r.customer.email ? { email: r.customer.email } : {}),
        ...(r.customer.contact ? { contact: r.customer.contact } : {}),
      },
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(r.expiresAt.getTime() / 1000),
      callback_url: r.callbackUrl,
      callback_method: 'get',
      notes: { online_payment_id: r.id },
    });
    if (typeof res.id !== 'string' || typeof res.short_url !== 'string') throw new Error('The payment gateway did not return a link');
    return { ref: res.id, url: res.short_url };
  }

  async fetchLink(ref: string): Promise<LinkState> {
    const res = await this.razorpay('GET', `/v1/payment_links/${encodeURIComponent(ref)}`);
    const payments = (res.payments ?? []) as { payment_id?: string; status?: string }[];
    const captured = payments.find((p) => p.status === 'captured') ?? payments[0];
    return {
      status: res.status as LinkState['status'],
      paymentId: captured?.payment_id ?? null,
      amountPaid: Number(res.amount_paid ?? 0) / 100,
    };
  }

  /** The signed redirect back from a Razorpay payment link. */
  callbackSigned(q: { linkId: string; referenceId: string; status: string; paymentId: string; signature: string }) {
    return signatureMatches(`${q.linkId}|${q.referenceId}|${q.status}|${q.paymentId}`, q.signature, this.config.RAZORPAY_KEY_SECRET ?? '');
  }

  /** A webhook, signed over the raw body with the webhook secret. */
  webhookSigned(raw: Buffer, signature: string | undefined) {
    return signatureMatches(raw, signature, this.config.RAZORPAY_WEBHOOK_SECRET ?? '');
  }

  private async razorpay(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    if (this.name !== 'razorpay') throw new Error('Razorpay is not set up on this server');
    const auth = Buffer.from(`${this.config.RAZORPAY_KEY_ID}:${this.config.RAZORPAY_KEY_SECRET}`).toString('base64');
    const res = await fetch(`${this.config.RAZORPAY_API_URL}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const e = (json.error ?? {}) as { description?: string };
      throw new Error(`The payment gateway refused: ${e.description ?? `HTTP ${res.status}`}`);
    }
    return json;
  }
}
