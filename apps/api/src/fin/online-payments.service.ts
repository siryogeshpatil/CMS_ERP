import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { AccessContext } from '../auth/access';
import { DbService, type Tx } from '../common/db.service';
import { notFound, Problem } from '../common/problem';
import { uuid } from '../common/validation';
import { Gateway } from './gateway/gateway';

export const startPost = z.strictObject({
  /** Rupees; the whole balance when left out. */
  amount: z
    .number()
    .min(1)
    .max(100_000_000)
    .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals')
    .optional(),
});
export const givePost = z.strictObject({
  purpose: z.string().trim().min(2).max(200),
  amount: z
    .number()
    .min(1)
    .max(10_000_000)
    .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'at most two decimals'),
});
export const callbackPost = z.strictObject({
  razorpay_payment_id: z.string().min(3).max(100),
  razorpay_payment_link_id: z.string().min(3).max(100),
  razorpay_payment_link_reference_id: z.string().max(100).default(''),
  razorpay_payment_link_status: z.string().min(2).max(40),
  razorpay_signature: z.string().min(10).max(200),
});
export const onlineQuery = z.object({ institutionId: uuid, status: z.enum(['created', 'paid', 'review', 'failed', 'expired', 'cancelled']).optional() });

const ONLINE = `
  select o.id, o.version, o.group_id as "groupId", o.institution_id as "institutionId", o.invoice_id as "invoiceId", o.fine_id as "fineId",
         coalesce(i.number, case when o.fine_id is not null then 'Library fine' end) as "invoiceNumber",
         coalesce(e.enrolment_no::text, u.email::text) as "enrolmentNo", coalesce(concat_ws(' ', st.first_name, st.middle_name, st.last_name), u.display_name::text) as "studentName",
         case when o.enrolment_id is null then 'staff' else 'student' end as "payer",
         o.amount::float8 as amount, o.gateway, o.gateway_ref as "gatewayRef", o.status, o.gateway_payment_id as "gatewayPaymentId",
         o.payment_id as "paymentId", coalesce(p.receipt_no, f.receipt_no) as "receiptNo", o.note, o.created_at as "createdAt", o.paid_at as "paidAt", o.expires_at as "expiresAt"
    from fin.online_payments o left join fin.invoices i on i.id = o.invoice_id left join lib.fines f on f.id = o.fine_id
    left join stu.enrolments e on e.id = o.enrolment_id left join stu.students st on st.id = e.student_id left join iam.users u on u.id = f.user_id
    left join fin.payments p on p.id = o.payment_id`;
// Gifts are the alumni office's; the fee office sees fees and library fines.
const NOT_GIFT = 'o.contribution_id is null';

const unavailable = () => new Problem(409, 'conflict', 'Conflict', 'Online payments are not set up on this server');

/** Fees paid online through the gateway's hosted page; the gateway's confirmation issues the receipt. */
@Injectable()
export class OnlinePaymentsService {
  private readonly log = new Logger('OnlinePayments');

  constructor(
    private readonly db: DbService,
    private readonly gateway: Gateway,
  ) {}

  // ------------------------------------------------------------ the student

  /** Starts a payment and returns the gateway page to send the student to. */
  async start(access: AccessContext, enrolmentId: string, invoiceId: string, amount: number | undefined) {
    const gw = this.gateway.name;
    if (!gw) throw unavailable();
    const started = await this.mine(access, async (tx) => {
      const id = (
        await tx.query('select portal.start_online_payment($1, $2, $3, $4, $5) as id', [enrolmentId, invoiceId, amount ?? null, gw, this.gateway.linkMinutes])
      ).rows[0].id as string;
      const o = (
        await tx.query(
          `select o.amount::float8 as amount, o.expires_at as "expiresAt", o.invoice_number as number, e.first_name, e.last_name, e.email, e.mobile
             from portal.my_online_payment($1) o join portal.my_enrolments() e on e.enrolment_id = o.enrolment_id`,
          [id],
        )
      ).rows[0];
      return { id, ...o };
    });
    let link: { ref: string; url: string } | null = null;
    let error: string | null = null;
    try {
      link = await this.gateway.createLink({
        id: started.id,
        amount: started.amount,
        description: `Fees, invoice ${started.number}`,
        customer: { name: [started.first_name, started.last_name].filter(Boolean).join(' '), email: started.email, contact: started.mobile },
        callbackUrl: `${this.callbackBase()}/portal/fees/paid?payment=${started.id}`,
        expiresAt: new Date(started.expiresAt),
      });
    } catch (e) {
      error = (e as Error).message;
      this.log.warn(`payment link for ${started.id} failed: ${error}`);
    }
    await this.mine(access, (tx) => tx.query('select portal.attach_payment_link($1, $2, $3, $4)', [started.id, link?.ref ?? null, link?.url ?? null, error]));
    if (!link) throw new Problem(502, 'gateway-error', 'The payment gateway could not be reached', 'Please try again in a few minutes');
    return { id: started.id, payUrl: link.url };
  }

  /** An alumnus pays a pledged gift of money; an open link for it is reused. */
  startGift(access: AccessContext, alumniId: string, contributionId: string) {
    return this.gift(access, alumniId, (tx, gw) =>
      tx.query('select portal.alumni_start_online_payment($1, $2, $3, $4) as id', [alumniId, contributionId, gw, this.gateway.linkMinutes]),
    );
  }

  /** An alumnus gives online straight away, without pledging first. */
  giveOnline(access: AccessContext, alumniId: string, input: z.infer<typeof givePost>) {
    return this.gift(access, alumniId, (tx, gw) =>
      tx.query('select portal.alumni_give_online($1, $2, $3, $4, $5) as id', [alumniId, input.purpose, input.amount.toFixed(2), gw, this.gateway.linkMinutes]),
    );
  }

  private async gift(access: AccessContext, alumniId: string, begin: (tx: Tx, gateway: string) => Promise<{ rows: { id: string }[] }>) {
    const gw = this.gateway.name;
    if (!gw) throw unavailable();
    const started = await this.mine(access, async (tx) => {
      const id = (await begin(tx, gw)).rows[0].id as string;
      const o = (await tx.query(`select amount::float8 as amount, expires_at as "expiresAt", pay_url as "payUrl", purpose from portal.my_online_payment($1)`, [id])).rows[0];
      const me = ((await tx.query('select portal.my_alumni() as x')).rows[0].x as { id: string; name: string; email: string | null; mobile: string | null }[]).find(
        (x) => x.id === alumniId,
      );
      return { id, ...o, name: me?.name ?? '', email: me?.email ?? null, mobile: me?.mobile ?? null };
    });
    if (started.payUrl) return { id: started.id, payUrl: started.payUrl as string };
    return this.link(access, started, `Gift: ${started.purpose}`, { name: started.name, email: started.email, contact: started.mobile }, '/portal/alumni/paid');
  }

  /** A student pays one of their library fines in full; an open link for it is reused. */
  async startFine(access: AccessContext, enrolmentId: string, fineId: string) {
    const gw = this.gateway.name;
    if (!gw) throw unavailable();
    const started = await this.mine(access, async (tx) => {
      const id = (await tx.query('select portal.library_start_online_payment($1, $2, $3, $4) as id', [enrolmentId, fineId, gw, this.gateway.linkMinutes])).rows[0].id as string;
      return (
        await tx.query(
          `select o.id, o.amount::float8 as amount, o.expires_at as "expiresAt", o.pay_url as "payUrl", o.purpose, e.first_name, e.last_name, e.email, e.mobile
             from portal.my_online_payment($1) o join portal.my_enrolments() e on e.enrolment_id = o.enrolment_id`,
          [id],
        )
      ).rows[0];
    });
    if (started.payUrl) return { id: started.id as string, payUrl: started.payUrl as string };
    const name = [started.first_name, started.last_name].filter(Boolean).join(' ');
    return this.link(access, started, String(started.purpose).slice(0, 200), { name, email: started.email, contact: started.mobile }, '/portal/library/paid');
  }

  /** A member of staff pays one of their own library fines in full, from My library. */
  async startStaffFine(access: AccessContext, fineId: string) {
    const gw = this.gateway.name;
    if (!gw) throw unavailable();
    const started = await this.mine(access, async (tx) => {
      const id = (await tx.query('select lib.my_staff_start_online_payment($1, $2, $3) as id', [fineId, gw, this.gateway.linkMinutes])).rows[0].id as string;
      return (await tx.query(`select id, amount::float8 as amount, expires_at as "expiresAt", pay_url as "payUrl", purpose from portal.my_online_payment($1)`, [id])).rows[0];
    });
    if (started.payUrl) return { id: started.id as string, payUrl: started.payUrl as string };
    return this.link(access, started, String(started.purpose).slice(0, 200), { name: access.user.displayName, email: access.user.email, contact: null }, '/my-library/paid');
  }

  /** Creates the gateway's hosted page for a payment just started, and records it (or the failure) on the payment. */
  private async link(
    access: AccessContext,
    started: { id: string; amount: number; expiresAt: string | Date },
    description: string,
    customer: { name: string; email: string | null; contact: string | null },
    page: string,
  ) {
    let link: { ref: string; url: string } | null = null;
    let error: string | null = null;
    try {
      link = await this.gateway.createLink({
        id: started.id,
        amount: started.amount,
        description,
        customer,
        callbackUrl: `${this.callbackBase()}${page}?payment=${started.id}`,
        expiresAt: new Date(started.expiresAt),
      });
    } catch (e) {
      error = (e as Error).message;
      this.log.warn(`payment link for ${started.id} failed: ${error}`);
    }
    await this.mine(access, (tx) => tx.query('select portal.attach_payment_link($1, $2, $3, $4)', [started.id, link?.ref ?? null, link?.url ?? null, error]));
    if (!link) throw new Problem(502, 'gateway-error', 'The payment gateway could not be reached', 'Please try again in a few minutes');
    return { id: started.id, payUrl: link.url };
  }

  /** Whether the alumnus can pay gifts online, and their online payments. */
  giftList(access: AccessContext, alumniId: string) {
    return this.mine(access, async (tx) => {
      const r = (await tx.query('select portal.alumni_online_payments($1) as x', [alumniId])).rows[0].x;
      return { enabled: !!this.gateway.name && r.on === true, data: r.data };
    });
  }

  list(access: AccessContext, enrolmentId: string) {
    return this.mine(access, async (tx) => ({
      /** Whether the student can start a payment: the server has a gateway and the college has turned it on. */
      enabled: !!this.gateway.name && (await tx.query('select portal.online_payments_on($1) as on', [enrolmentId])).rows[0].on === true,
      data: (await tx.query('select portal.my_online_payments($1) as x', [enrolmentId])).rows[0].x,
    }));
  }

  // ------------------------------------------------------------ the gateway

  /** The signed redirect back from the gateway's page. */
  async callback(q: z.infer<typeof callbackPost>) {
    if (this.gateway.name !== 'razorpay') throw unavailable();
    const ok = this.gateway.callbackSigned({
      linkId: q.razorpay_payment_link_id,
      referenceId: q.razorpay_payment_link_reference_id,
      status: q.razorpay_payment_link_status,
      paymentId: q.razorpay_payment_id,
      signature: q.razorpay_signature,
    });
    const payload = { ...q, razorpay_signature: undefined };
    if (!ok || q.razorpay_payment_link_status !== 'paid') {
      await this.system((tx) =>
        tx.query('select fin.note_gateway_event($1, $2, $3, $4, $5, $6, $7)', ['razorpay', q.razorpay_payment_link_id, q.razorpay_payment_link_status, ok, 'callback', 'redirect', payload]),
      );
      if (!ok) throw new Problem(400, 'bad-signature', 'This payment confirmation could not be verified');
      return { outcome: q.razorpay_payment_link_status };
    }
    // The redirect does not carry the amount, so ask the gateway what was actually paid.
    const state = await this.gateway.fetchLink(q.razorpay_payment_link_id);
    if (state.status !== 'paid') return { outcome: state.status };
    return this.settle('razorpay', q.razorpay_payment_link_id, q.razorpay_payment_id, state.amountPaid, 'callback', 'redirect', payload);
  }

  /** The gateway's webhook: payment_link.paid settles; expired and cancelled close the link. */
  async webhook(raw: Buffer, signature: string | undefined) {
    if (this.gateway.name !== 'razorpay') throw unavailable();
    let body: { event?: string; payload?: { payment_link?: { entity?: Record<string, unknown> }; payment?: { entity?: Record<string, unknown> } } } = {};
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Problem(400, 'bad-request', 'The webhook body is not JSON');
    }
    const ok = this.gateway.webhookSigned(raw, signature);
    const link = body.payload?.payment_link?.entity ?? {};
    const payment = body.payload?.payment?.entity ?? {};
    const ref = typeof link.id === 'string' ? link.id : null;
    const event = typeof body.event === 'string' ? body.event.slice(0, 100) : 'unknown';
    if (!ok || !ref || event !== 'payment_link.paid') {
      await this.system((tx) =>
        tx.query('select fin.note_gateway_event($1, $2, $3, $4, $5, $6, $7)', ['razorpay', ref, String(link.status ?? ''), ok, 'webhook', event, body]),
      );
      if (!ok) throw new Problem(400, 'bad-signature', 'The webhook signature did not match');
      return { outcome: 'noted' };
    }
    return this.settle('razorpay', ref, String(payment.id ?? ''), Number(link.amount_paid ?? 0) / 100, 'webhook', event, body);
  }

  /** The pretend gateway for a local machine: the student presses Pay on its page. */
  async devPay(access: AccessContext, id: string) {
    if (this.gateway.name !== 'dev') throw unavailable();
    const o = (
      await this.db.tx(access, (tx) =>
        tx.query(`select o.gateway_ref, o.amount::float8 as amount, o.status from portal.my_online_payment($1) o`, [id]),
      )
    ).rows[0];
    if (!o) throw notFound('Payment');
    if (o.status !== 'created') throw new Problem(409, 'conflict', 'Conflict', 'This payment is no longer open');
    const r = await this.settle('dev', o.gateway_ref, `devpay_${Date.now()}`, o.amount, 'callback', 'dev', { id });
    const o2 = (await this.db.tx(access, (tx) => tx.query('select contribution_id, fine_id, enrolment_id from portal.my_online_payment($1)', [id]))).rows[0];
    const page = o2?.contribution_id ? '/portal/alumni/paid' : o2?.fine_id ? (o2.enrolment_id ? '/portal/library/paid' : '/my-library/paid') : '/portal/fees/paid';
    return { ...r, next: `${page}?payment=${id}` };
  }

  devDetail(access: AccessContext, id: string) {
    if (this.gateway.name !== 'dev') throw unavailable();
    return this.db.tx(access, async (tx) => {
      const o = (await tx.query(`select id, amount::float8 as amount, status, invoice_number as "invoiceNumber", purpose, fine_id as "fineId" from portal.my_online_payment($1)`, [id])).rows[0];
      if (!o) throw notFound('Payment');
      return o;
    });
  }

  /** One of the student's own payments, to show the outcome after the redirect back. */
  one(access: AccessContext, id: string) {
    return this.db.tx(access, async (tx) => {
      const o = (
        await tx.query(
          `select id, enrolment_id as "enrolmentId", amount::float8 as amount, status, invoice_number as "invoiceNumber", receipt_id as "receiptId", receipt_no as "receiptNo", note,
                  contribution_id as "contributionId", alumni_id as "alumniId", purpose, fine_id as "fineId"
             from portal.my_online_payment($1)`,
          [id],
        )
      ).rows[0];
      if (!o) throw notFound('Payment');
      return o;
    });
  }

  // ------------------------------------------------------------ the office

  listForOffice(access: AccessContext, q: z.infer<typeof onlineQuery>) {
    return this.db.tx(access, async (tx) => {
      const g = (await tx.query('select group_id from org.institutions where id = $1', [q.institutionId])).rows[0];
      if (!g || !access.hasInInstitution('fin.invoice.view', g.group_id, q.institutionId)) throw notFound('Institution');
      const { rows } = await tx.query(`${ONLINE} where ${NOT_GIFT} and o.institution_id = $1 and ($2::fin.online_status is null or o.status = $2) order by o.created_at desc limit 500`, [
        q.institutionId,
        q.status ?? null,
      ]);
      return { data: rows };
    });
  }

  /** Asks the gateway about an open payment, for when its confirmation never arrived. */
  async check(access: AccessContext, id: string) {
    const o = await this.db.tx(access, async (tx) => {
      const r = (await tx.query(`${ONLINE} where ${NOT_GIFT} and o.id = $1`, [id])).rows[0];
      if (!r || !access.hasInInstitution('fin.invoice.view', r.groupId, r.institutionId)) throw notFound('Online payment');
      access.assert('fin.payment.record', { groupId: r.groupId, institutionId: r.institutionId });
      return r;
    });
    if (o.status !== 'created') throw new Problem(409, 'conflict', 'Conflict', 'Only an open payment can be checked with the gateway');
    if (o.gateway !== 'razorpay' || this.gateway.name !== 'razorpay' || !o.gatewayRef) throw unavailable();
    const state = await this.gateway.fetchLink(o.gatewayRef);
    if (state.status === 'paid' && state.paymentId) {
      await this.settle('razorpay', o.gatewayRef, state.paymentId, state.amountPaid, 'check', 'fetch', { status: state.status, paymentId: state.paymentId });
    } else {
      await this.system((tx) =>
        tx.query('select fin.note_gateway_event($1, $2, $3, $4, $5, $6, $7)', ['razorpay', o.gatewayRef, state.status, true, 'check', 'fetch', { status: state.status }]),
      );
    }
    return this.db.tx(access, async (tx) => (await tx.query(`${ONLINE} where o.id = $1`, [id])).rows[0]);
  }

  // ------------------------------------------------------------ helpers

  private settle(gateway: string, ref: string, paymentId: string, amount: number, source: string, kind: string, payload: unknown) {
    return this.system(async (tx) => {
      const r = (await tx.query('select fin.settle_online_payment($1, $2, $3, $4, $5, $6, $7) as r', [gateway, ref, paymentId, amount, source, kind, payload])).rows[0].r;
      return { outcome: r.outcome as string, id: (r.id as string | undefined) ?? null };
    });
  }

  /** The gateway is not a signed-in user; these run without a tenant scope through definer functions. */
  private system<T>(fn: (tx: Tx) => Promise<T>) {
    return this.db.authTx(fn);
  }

  private callbackBase() {
    return this.gateway.webBase;
  }

  private mine<T>(access: AccessContext, fn: (tx: Tx) => Promise<T>) {
    return this.db.tx(access, async (tx) => {
      try {
        return await fn(tx);
      } catch (e) {
        const code = (e as { code?: string }).code;
        const msg = (e as Error).message ?? '';
        if (code === 'P0002') throw notFound(
            msg.startsWith('enrolment') ? 'Enrolment' : msg.startsWith('invoice') ? 'Invoice' : msg.startsWith('alumni') ? 'Alumni record' : msg.startsWith('contribution') ? 'Contribution' : msg.startsWith('fine') ? 'Fine' : 'Payment',
          );
        if (code === '22023') throw new Problem(422, 'validation', 'Validation failed', msg.charAt(0).toUpperCase() + msg.slice(1));
        throw e;
      }
    });
  }
}
