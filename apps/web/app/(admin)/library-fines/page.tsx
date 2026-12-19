'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { FINE_KIND, FINE_MODE, FineBadge } from '@/components/library';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Fine {
  id: string;
  version: number;
  title: string | null;
  accessionNo: string | null;
  borrowerKind: string;
  borrowerName: string;
  borrowerCode: string;
  kind: string;
  amount: number;
  daysLate: number | null;
  status: string;
  receiptNo: string | null;
  paidMode: string | null;
  waiveReason: string | null;
  settledAt: string | null;
  settledBy: string | null;
  createdAt: string;
}

export default function LibraryFinesPage() {
  const { can } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState('due');
  const [q, setQ] = useState('');
  const list = useResource<{ data: Fine[] }>(`/library-fines${query({ status })}`);
  const [acting, setActing] = useState<{ fine: Fine; mode: 'pay' | 'waive' } | null>(null);
  const needle = q.trim().toLowerCase();
  const rows = (list.data?.data ?? []).filter((f) => !needle || `${f.borrowerName} ${f.borrowerCode} ${f.title ?? ''}`.toLowerCase().includes(needle));
  return (
    <div>
      <PageHeader title="Library fines" description="Overdue, lost and damage charges. Collect them at the counter with a receipt, or waive them with a reason." />
      <div className="mb-4 grid max-w-2xl grid-cols-2 gap-3">
        <Field label="Show">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="due">Unpaid</option>
              <option value="paid">Paid</option>
              <option value="waived">Waived</option>
            </Select>
          )}
        </Field>
        <Field label="Borrower or title">
          {(id) => <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} />}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !rows.length ? (
        <EmptyState title="No fines to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Borrower</th>
                <th className="px-4 py-2">For</th>
                <th className="px-4 py-2 text-right">Amount</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((f) => (
                <tr key={f.id} aria-label={`${f.borrowerName} ${FINE_KIND[f.kind]} ${f.amount}`}>
                  <td className="px-4 py-2">
                    {f.borrowerName}
                    <p className="text-muted">{f.borrowerCode}</p>
                  </td>
                  <td className="px-4 py-2">
                    {FINE_KIND[f.kind]}
                    {f.daysLate ? `, ${f.daysLate} days late` : ''}
                    {f.title ? <p className="text-muted">{`${f.title} (${f.accessionNo})`}</p> : null}
                  </td>
                  <td className="px-4 py-2 text-right">{rupees(f.amount)}</td>
                  <td className="px-4 py-2">
                    <FineBadge status={f.status} />
                    {f.receiptNo ? (
                      <p>
                        <Link className="text-brand underline" href={`/library-receipts/${f.id}`}>
                          {f.receiptNo}
                        </Link>
                      </p>
                    ) : null}
                    {f.waiveReason ? <p className="text-muted">{f.waiveReason}</p> : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {f.status === 'due' ? (
                      <div className="flex justify-end gap-2">
                        {can('lib.fine.collect') ? <Button onClick={() => setActing({ fine: f, mode: 'pay' })}>Collect</Button> : null}
                        {can('lib.fine.waive') ? (
                          <Button variant="secondary" onClick={() => setActing({ fine: f, mode: 'waive' })}>
                            Waive
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FineDialog
        acting={acting}
        onClose={() => setActing(null)}
        onPaid={(id) => router.push(`/library-receipts/${id}`)}
        onWaived={() => {
          setActing(null);
          list.reload();
        }}
      />
    </div>
  );
}

function FineDialog({
  acting,
  onClose,
  onPaid,
  onWaived,
}: {
  acting: { fine: Fine; mode: 'pay' | 'waive' } | null;
  onClose: () => void;
  onPaid: (id: string) => void;
  onWaived: () => void;
}) {
  const [mode, setMode] = useState('cash');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const f = acting?.fine;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acting || !f) return;
    setBusy(true);
    setError(null);
    try {
      if (acting.mode === 'pay') {
        await api('POST', `/library-fines/${f.id}/pay`, { body: { mode, reference: reference.trim() || undefined }, ifMatch: f.version });
        onPaid(f.id);
      } else {
        await api('POST', `/library-fines/${f.id}/waive`, { body: { reason }, ifMatch: f.version });
        setReason('');
        onWaived();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!acting} title={acting?.mode === 'pay' ? 'Collect fine' : 'Waive fine'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {f ? (
          <p className="text-sm">
            {f.borrowerName}: {FINE_KIND[f.kind]} <span className="font-semibold">{rupees(f.amount)}</span>
          </p>
        ) : null}
        {acting?.mode === 'pay' ? (
          <>
            <Field label="Paid by" required>
              {(id) => (
                <Select id={id} value={mode} onChange={(e) => setMode(e.target.value)}>
                  {Object.entries(FINE_MODE).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {mode !== 'cash' ? (
              <Field label="Reference" required hint="Transaction or cheque number">
                {(id) => <Input id={id} required minLength={2} maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />}
              </Field>
            ) : null}
          </>
        ) : (
          <Field label="Reason" required>
            {(id) => <Textarea id={id} required minLength={5} maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {acting?.mode === 'pay' ? 'Collect and print receipt' : 'Waive'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
