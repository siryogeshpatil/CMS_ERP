'use client';

import { Badge } from '@/components/ui';

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const rupees = (n: number | null | undefined) => inr.format(n ?? 0);

export const KIND: Record<string, string> = { scholarship: 'Scholarship', freeship: 'Freeship', discount: 'Discount', concession: 'Concession' };
export const FUNDED: Record<string, string> = { government: 'Government', institution: 'Institution', other: 'Other body' };
export const MODE: Record<string, string> = {
  cash: 'Cash', cheque: 'Cheque', demand_draft: 'Demand draft', upi: 'UPI', bank_transfer: 'Bank transfer', card: 'Card', online: 'Online',
};

/** `overdue` comes from the server when known, which counts instalments; otherwise the invoice's due date decides. */
export function InvoiceBadge({ status, balance, dueDate, overdue }: { status: string; balance: number; dueDate: string; overdue?: boolean }) {
  if (status === 'cancelled') return <Badge>Cancelled</Badge>;
  if (balance < 0) return <Badge tone="warn">Credit {rupees(-balance)}</Badge>;
  if (balance === 0) return <Badge tone="good">Paid</Badge>;
  if (overdue ?? dueDate < new Date().toISOString().slice(0, 10)) return <Badge tone="bad">Overdue</Badge>;
  return <Badge tone="warn">Due</Badge>;
}

export interface ReceiptData {
  id: string;
  receiptNo: string;
  amount: number;
  mode: string;
  reference: string | null;
  paidOn: string;
  status: string;
  cancelReason: string | null;
  receivedBy: string | null;
  invoiceNumber: string;
  invoiceTitle: string;
  academicYear: string;
  balanceAfter: number;
  institutionName: string;
  studentName: string;
  enrolmentNo: string;
  batchCode: string;
}

/** A receipt as it prints: one page, no navigation. */
export function Receipt({ r }: { r: ReceiptData }) {
  return (
    <article aria-label="Receipt" className="mx-auto max-w-xl rounded-lg border border-line bg-white p-6 text-sm print:border-0">
      <header className="mb-4 border-b border-line pb-3 text-center">
        <p className="text-lg font-semibold text-navy">{r.institutionName}</p>
        <p className="text-muted">Fee receipt</p>
      </header>
      {r.status === 'cancelled' ? (
        <p className="mb-3 rounded border border-danger/40 bg-danger/5 p-2 text-center font-semibold text-danger">
          CANCELLED{r.cancelReason ? `: ${r.cancelReason}` : ''}
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        {[
          ['Receipt no.', r.receiptNo],
          ['Date', r.paidOn],
          ['Student', r.studentName],
          ['Enrolment no.', r.enrolmentNo],
          ['Batch', r.batchCode],
          ['Invoice', `${r.invoiceNumber} · ${r.invoiceTitle} (${r.academicYear})`],
          ['Paid by', `${MODE[r.mode] ?? r.mode}${r.reference ? ` · ${r.reference}` : ''}`],
          ['Received by', r.receivedBy ?? '—'],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-muted">{k}</dt>
            <dd className="font-medium break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 border-t border-line pt-3 text-right text-lg font-semibold text-navy">Amount received: {rupees(r.amount)}</p>
      <p className="text-right text-muted">Balance on this invoice now: {rupees(r.balanceAfter)}</p>
    </article>
  );
}
