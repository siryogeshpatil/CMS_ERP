'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InvoiceBadge, KIND, MODE, rupees } from '@/components/fees';
import { useEnrolment } from '@/components/portal';
import { Alert, Button, Input } from '@/components/ui';
import { post } from '@/lib/api';

interface MyInvoice {
  id: string;
  number: string;
  title: string;
  academicYear: string;
  issuedOn: string;
  dueDate: string;
  status: string;
  total: number;
  concession: number;
  paid: number;
  refunded: number;
  balance: number;
  lateFee: number;
  overdue: number;
  lateFeeRule: { basis: 'fixed' | 'per_day'; amount: number; graceDays: number; cap: number | null } | null;
  instalments: { seq: number; dueDate: string; amount: number; state: 'paid' | 'due' | 'overdue'; outstanding: number }[];
  lateFees: { seq: number; dueDate: string; daysLate: number; amount: number; status: 'charged' | 'waived' }[];
  lines: { head: string; amount: number }[];
  concessions: { kind: string; scheme: string; amount: number }[];
  payments: { id: string; receiptNo: string; amount: number; mode: string; paidOn: string; status: string }[];
  refunds: { refundNo: string; amount: number }[];
}

export default function PortalFees() {
  const e = useEnrolment()!;
  const r = useResource<{ data: MyInvoice[] }>(`/me/enrolments/${e.enrolmentId}/fees`);
  const online = useResource<{ enabled: boolean; data: { id: string; invoiceId: string; status: string; amount: number; payUrl: string | null }[] }>(
    `/me/enrolments/${e.enrolmentId}/online-payments`,
  );
  const canPay = !!online.data?.enabled;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const due = r.data.data.reduce((t, i) => t + Math.max(i.balance, 0), 0);
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Fees</h1>
      {!r.data.data.length ? (
        <p className="text-sm text-muted">No fees have been billed to you.</p>
      ) : (
        <p className="text-sm">
          {due > 0 ? (
            <>
              You have <span className="font-semibold">{rupees(due)}</span> to pay.{' '}
              {canPay ? 'Pay online below, or at the college accounts office.' : 'Pay at the college accounts office.'} Your receipt appears here.
            </>
          ) : (
            'Nothing is due.'
          )}
        </p>
      )}
      {r.data.data.map((i) => (
        <section key={i.id} aria-label={i.title} className="rounded-lg border border-line bg-white p-4 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-semibold text-navy">{i.title}</h2>
              <p className="text-muted">
                {i.number} · {i.academicYear} · due {i.dueDate}
              </p>
            </div>
            <InvoiceBadge status={i.status} balance={i.balance} dueDate={i.dueDate} overdue={i.overdue > 0} />
          </div>
          {i.instalments.length ? (
            <div className="mt-3">
              <h3 className="font-medium">Instalments</h3>
              <ul className="divide-y divide-line">
                {i.instalments.map((x) => (
                  <li key={x.seq} className="flex items-center justify-between gap-2 py-1">
                    <span>
                      {x.seq}. {rupees(x.amount)} by {x.dueDate}
                    </span>
                    <span className={x.state === 'overdue' ? 'text-danger' : x.state === 'paid' ? 'text-success' : 'text-muted'}>
                      {x.state === 'paid' ? 'Paid' : x.state === 'overdue' ? `Overdue: ${rupees(x.outstanding)}` : `Due: ${rupees(x.outstanding)}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {i.lateFeeRule && i.status !== 'cancelled' && i.balance > 0 ? <p className="mt-2 text-xs text-muted">{ruleText(i.lateFeeRule, i.instalments.length > 0)}</p> : null}
          <table className="mt-3 w-full">
            <tbody className="divide-y divide-line">
              {i.lines.map((l) => (
                <tr key={l.head}>
                  <td className="py-1">{l.head}</td>
                  <td className="py-1 text-right">{rupees(l.amount)}</td>
                </tr>
              ))}
              {i.lateFees.map((f) => (
                <tr key={`l${f.seq}`} className={f.status === 'waived' ? 'text-muted line-through' : 'text-danger'}>
                  <td className="py-1">
                    Late fee{i.instalments.length ? ` for instalment ${f.seq}` : ''}
                    {f.status === 'waived' ? ' (waived)' : ''}
                  </td>
                  <td className="py-1 text-right">{rupees(f.amount)}</td>
                </tr>
              ))}
              {i.concessions.map((c, k) => (
                <tr key={`c${k}`} className="text-success">
                  <td className="py-1">
                    {c.scheme} ({KIND[c.kind].toLowerCase()})
                  </td>
                  <td className="py-1 text-right">−{rupees(c.amount)}</td>
                </tr>
              ))}
              {i.payments
                .filter((p) => p.status === 'recorded')
                .map((p) => (
                  <tr key={p.id}>
                    <td className="py-1">
                      Paid {p.paidOn} by {MODE[p.mode]} ·{' '}
                      <Link href={`/portal/fees/receipts/${p.id}`} className="text-brand underline">
                        {p.receiptNo}
                      </Link>
                    </td>
                    <td className="py-1 text-right">−{rupees(p.amount)}</td>
                  </tr>
                ))}
              {i.refunds.map((f) => (
                <tr key={f.refundNo}>
                  <td className="py-1">Refunded · {f.refundNo}</td>
                  <td className="py-1 text-right">+{rupees(f.amount)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-1">{i.status === 'cancelled' ? 'Cancelled' : i.balance < 0 ? 'In credit' : 'Balance'}</td>
                <td className="py-1 text-right">{rupees(Math.abs(i.balance))}</td>
              </tr>
            </tbody>
          </table>
          {canPay && i.status !== 'cancelled' && i.balance > 0 ? <PayOnline enrolmentId={e.enrolmentId} invoice={i} /> : null}
        </section>
      ))}
    </div>
  );
}

/** Pays on the payment gateway's own page; the card or UPI details never reach the college's system. */
function PayOnline({ enrolmentId, invoice }: { enrolmentId: string; invoice: MyInvoice }) {
  // Suggest what is overdue, else the next instalment, else the whole balance; any amount up to the balance is accepted.
  const next = invoice.instalments.find((x) => x.state !== 'paid');
  const suggested = Math.min(invoice.balance, invoice.overdue > 0 ? invoice.overdue + invoice.lateFee : (next?.outstanding ?? invoice.balance) || invoice.balance);
  const [amount, setAmount] = useState(String(Math.round(suggested * 100) / 100));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ payUrl: string }>(`/me/enrolments/${enrolmentId}/invoices/${invoice.id}/pay`, { amount: Number(amount) });
      window.location.assign(r.payUrl);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={go} aria-label={`Pay ${invoice.number} online`} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
      {error ? <Alert>{error}</Alert> : null}
      <label className="text-sm">
        <span className="mb-1 block font-medium">Amount to pay (₹)</span>
        <Input type="number" min={1} step="0.01" max={invoice.balance} required value={amount} onChange={(e) => setAmount(e.target.value)} className="w-36" />
      </label>
      <Button type="submit" busy={busy}>
        Pay online
      </Button>
      <p className="w-full text-xs text-muted">You pay on the payment gateway&apos;s secure page and come back here for your receipt.</p>
    </form>
  );
}

function ruleText(r: NonNullable<MyInvoice['lateFeeRule']>, plan: boolean) {
  const what = plan ? 'an instalment' : 'this invoice';
  const grace = r.graceDays ? ` more than ${r.graceDays} day${r.graceDays === 1 ? '' : 's'} after its due date` : ' after its due date';
  return r.basis === 'fixed'
    ? `A late fee of ${rupees(r.amount)} is added if ${what} is still unpaid${grace}.`
    : `A late fee of ${rupees(r.amount)} a day is added while ${what} is unpaid${grace}${r.cap !== null ? `, up to ${rupees(r.cap)}` : ''}.`;
}
