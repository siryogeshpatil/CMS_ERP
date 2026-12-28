'use client';

import { useState } from 'react';
import { useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { Badge, Field, Select } from '@/components/ui';
import type { Page } from '@/lib/api';

export const MATERIAL: Record<string, string> = {
  book: 'Book', journal: 'Journal', magazine: 'Magazine', thesis: 'Thesis', report: 'Report', cd_dvd: 'CD or DVD', map: 'Map',
  ebook: 'E-book', ejournal: 'E-journal', database: 'Online database', other: 'Other',
};
export const DIGITAL = new Set(['ebook', 'ejournal', 'database']);
export const COPY_STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  available: ['good', 'On the shelf'], on_loan: ['warn', 'On loan'], on_hold: ['warn', 'On hold'], damaged: ['bad', 'Damaged'],
  lost: ['bad', 'Lost'], withdrawn: ['neutral', 'Withdrawn'], inter_library: ['warn', 'At another library'],
};
export const FINE_KIND: Record<string, string> = { overdue: 'Overdue', lost: 'Lost item', damaged: 'Damage' };
export const FINE_MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque', online: 'Online' };
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function CopyBadge({ status }: { status: string }) {
  const [tone, label] = COPY_STATUS[status] ?? ['neutral', status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function FineBadge({ status }: { status: string }) {
  return status === 'due' ? <Badge tone="warn">Due</Badge> : status === 'paid' ? <Badge tone="good">Paid</Badge> : <Badge>Waived</Badge>;
}

/** Picks the institution a library screen works on; chosen automatically when the user reaches only one. */
export function useInstitutionChoice() {
  const list = useResource<Page<{ id: string; name: string; timezone?: string }>>('/institutions?limit=200');
  const [chosen, setChosen] = useState('');
  const insts = list.data?.data ?? [];
  const institutionId = chosen || (insts.length === 1 ? insts[0].id : '');
  const picker =
    insts.length > 1 ? (
      <div className="mb-4 max-w-sm">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    ) : null;
  const timezone = insts.find((i) => i.id === institutionId)?.timezone;
  return { institutionId, timezone, picker, loading: !list.data && !list.error };
}

export interface FineReceiptData {
  id: string;
  receiptNo: string;
  amount: number;
  kind: string;
  daysLate: number | null;
  mode: string;
  reference: string | null;
  paidAt: string;
  receivedBy: string | null;
  institutionName: string;
  title: string | null;
  accessionNo: string | null;
  borrowerName: string;
  borrowerCode: string;
}

/** A library fine receipt as it prints. */
export function FineReceipt({ r }: { r: FineReceiptData }) {
  return (
    <article aria-label="Receipt" className="mx-auto max-w-xl rounded-lg border border-line bg-white p-6 text-sm print:border-0">
      <header className="mb-4 border-b border-line pb-3 text-center">
        <p className="text-lg font-semibold text-navy">{r.institutionName}</p>
        <p className="text-muted">Library fine receipt</p>
      </header>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        {[
          ['Receipt no.', r.receiptNo],
          ['Date', new Date(r.paidAt).toLocaleDateString('en-IN')],
          ['Borrower', r.borrowerName],
          ['Enrolment no. or email', r.borrowerCode],
          ['For', `${FINE_KIND[r.kind] ?? r.kind}${r.daysLate ? `, ${r.daysLate} days late` : ''}`],
          ['Item', r.title ? `${r.title}${r.accessionNo ? ` (${r.accessionNo})` : ''}` : '—'],
          ['Paid by', `${FINE_MODE[r.mode] ?? r.mode}${r.reference ? `, ${r.reference}` : ''}`],
          ['Received by', r.receivedBy ?? '—'],
        ].map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 border-t border-line pt-3 text-right text-lg font-semibold">Amount {rupees(r.amount)}</p>
    </article>
  );
}

export interface MyLibraryData {
  loans: { id: string; title: string; authors: string[]; accessionNo: string; issuedAt: string; dueOn: string; renewals: number; maxRenewals: number | null; overdue: boolean; reservedByOthers: boolean }[];
  history: { id: string; title: string; issuedAt: string; closedAt: string; status: string }[];
  reservations: { id: string; titleId: string; title: string; status: string; holdUntil: string | null; position: number | null }[];
  fines: { id: string; kind: string; amount: number; daysLate: number | null; status: string; title: string | null; receiptNo: string | null; createdAt: string; waiveReason: string | null }[];
  rules: { maxLoans: number; loanDays: number; maxRenewals: number; finePerDay: number; fineGraceDays: number; holdDays: number; maxReservations: number } | null;
}

/** A borrower's own loans, reservations and fines (student portal and staff "My library"). */
export function MyLibraryView({
  d,
  onRenew,
  onCancel,
  receiptHref,
  onPay,
  busy,
}: {
  d: MyLibraryData;
  onRenew: (loanId: string) => void;
  onCancel?: (reservationId: string) => void;
  receiptHref: (fineId: string) => string;
  /** Paying a fine online, where the college takes payments online. */
  onPay?: (fineId: string) => void;
  busy: string | null;
}) {
  const owed = d.fines.filter((f) => f.status === 'due').reduce((t, f) => t + f.amount, 0);
  return (
    <div className="space-y-4">
      {d.rules ? (
        <p className="text-sm text-muted">
          You may borrow {d.rules.maxLoans} items for {d.rules.loanDays} days and renew each {d.rules.maxRenewals} times.
          {d.rules.finePerDay > 0 ? ` Late returns cost ${rupees(d.rules.finePerDay)} a day after ${d.rules.fineGraceDays} days of grace.` : ''}
        </p>
      ) : null}
      {owed > 0 ? (
        <p className="rounded border border-accent/50 bg-accent/10 p-2 text-sm">
          You owe <span className="font-semibold">{rupees(owed)}</span> in library fines. {onPay ? 'Pay online below, or at the library counter.' : 'Pay at the library counter.'}
        </p>
      ) : null}
      <section aria-label="On loan" className="rounded-lg border border-line bg-white p-4 text-sm">
        <h2 className="mb-2 font-semibold text-navy">On loan</h2>
        {!d.loans.length ? (
          <p className="text-muted">Nothing on loan.</p>
        ) : (
          <ul className="divide-y divide-line">
            {d.loans.map((l) => (
              <li key={l.id} aria-label={l.title} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="font-medium">{l.title}</p>
                  <p className="text-muted">
                    Due {l.dueOn} · {l.accessionNo}
                    {l.renewals ? ` · renewed ${l.renewals}×` : ''}
                  </p>
                  {l.overdue ? <Badge tone="bad">Overdue</Badge> : l.reservedByOthers ? <p className="text-xs text-muted">Someone is waiting for this title.</p> : null}
                </div>
                {!l.overdue && !l.reservedByOthers && (l.maxRenewals ?? 0) > l.renewals ? (
                  <button
                    type="button"
                    className="shrink-0 rounded border border-line px-3 py-1 text-sm hover:bg-surface disabled:opacity-50"
                    disabled={busy === l.id}
                    onClick={() => onRenew(l.id)}
                  >
                    Renew
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {d.reservations.length ? (
        <section aria-label="Reservations" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Reservations</h2>
          <ul className="divide-y divide-line">
            {d.reservations.map((r) => (
              <li key={r.id} aria-label={r.title} className="flex items-start justify-between gap-3 py-2">
                <div>
                  <p className="font-medium">{r.title}</p>
                  <p className="text-muted">
                    {r.status === 'ready' ? `Ready: collect by ${r.holdUntil}` : `Waiting, number ${r.position} in the queue`}
                  </p>
                </div>
                {onCancel ? (
                  <button
                    type="button"
                    className="shrink-0 rounded border border-line px-3 py-1 text-sm hover:bg-surface disabled:opacity-50"
                    disabled={busy === r.id}
                    onClick={() => onCancel(r.id)}
                  >
                    Cancel
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {d.fines.length ? (
        <section aria-label="Fines" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Fines</h2>
          <ul className="divide-y divide-line">
            {d.fines.map((f) => (
              <li key={f.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p>
                    {FINE_KIND[f.kind]}
                    {f.daysLate ? `, ${f.daysLate} days late` : ''}
                    {f.title ? `: ${f.title}` : ''}
                  </p>
                  {f.receiptNo ? (
                    <a className="text-brand underline" href={receiptHref(f.id)}>
                      Receipt {f.receiptNo}
                    </a>
                  ) : f.waiveReason ? (
                    <p className="text-muted">Waived: {f.waiveReason}</p>
                  ) : null}
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-medium">{rupees(f.amount)}</p>
                  <FineBadge status={f.status} />
                  {onPay && f.status === 'due' ? (
                    <button
                      type="button"
                      aria-label={`Pay ${rupees(f.amount)} online`}
                      className="mt-1 block rounded border border-line px-3 py-1 text-sm hover:bg-surface disabled:opacity-50"
                      disabled={busy === f.id}
                      onClick={() => onPay(f.id)}
                    >
                      Pay online
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {d.history.length ? (
        <details className="rounded-lg border border-line bg-white p-4 text-sm">
          <summary className="cursor-pointer font-semibold text-navy">Borrowing history</summary>
          <ul className="mt-2 divide-y divide-line">
            {d.history.map((h) => (
              <li key={h.id} className="py-1">
                {h.title} <span className="text-muted">· {h.status === 'lost' ? 'reported lost' : `returned ${new Date(h.closedAt).toLocaleDateString('en-IN')}`}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
