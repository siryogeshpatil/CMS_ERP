'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import { InvoiceBadge, KIND, MODE, rupees } from '@/components/fees';
import { useEnrolment } from '@/components/portal';
import { Alert } from '@/components/ui';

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
  lines: { head: string; amount: number }[];
  concessions: { kind: string; scheme: string; amount: number }[];
  payments: { id: string; receiptNo: string; amount: number; mode: string; paidOn: string; status: string }[];
  refunds: { refundNo: string; amount: number }[];
}

export default function PortalFees() {
  const e = useEnrolment()!;
  const r = useResource<{ data: MyInvoice[] }>(`/me/enrolments/${e.enrolmentId}/fees`);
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
              You have <span className="font-semibold">{rupees(due)}</span> to pay. Pay at the college accounts office; your receipt appears here.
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
            <InvoiceBadge status={i.status} balance={i.balance} dueDate={i.dueDate} />
          </div>
          <table className="mt-3 w-full">
            <tbody className="divide-y divide-line">
              {i.lines.map((l) => (
                <tr key={l.head}>
                  <td className="py-1">{l.head}</td>
                  <td className="py-1 text-right">{rupees(l.amount)}</td>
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
        </section>
      ))}
    </div>
  );
}
