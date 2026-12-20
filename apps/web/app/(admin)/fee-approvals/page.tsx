'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FUNDED, KIND, MODE, rupees } from '@/components/fees';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Req {
  id: string;
  version: number;
  invoiceId: string;
  invoiceNumber: string;
  studentName: string;
  enrolmentNo: string;
  amount: number;
  reason: string;
  requestedById: string;
  requestedBy: string;
  createdAt: string;
}
type Scheme = Req & {
  schemeName: string;
  kind: string;
  fundedBy: string;
  reference: string | null;
  /** Set when the relief goes through an approval workflow. */
  workflowRequestId: string | null;
  workflowStatus: string | null;
  workflowStep: string | null;
};

export default function FeeApprovalsPage() {
  const { me, can } = useSession();
  const schemes = useResource<{ data: Scheme[] }>('/fee-concessions?status=pending');
  const refunds = useResource<{ data: Req[] }>('/fee-refunds?status=pending');
  const [deciding, setDeciding] = useState<{ kind: 'scheme' | 'refund'; r: Req; to: 'approved' | 'rejected' } | null>(null);
  const [form, setForm] = useState({ note: '', mode: 'bank_transfer', reference: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deciding) return;
    setBusy(true);
    setError(null);
    const { kind, r, to } = deciding;
    const refundPay = kind === 'refund' && to === 'approved' ? { mode: form.mode, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}) } : {};
    try {
      await api('POST', `/${kind === 'scheme' ? 'fee-concessions' : 'fee-refunds'}/${r.id}/decide`, {
        body: { decision: to, ...(form.note.trim() ? { note: form.note.trim() } : {}), ...refundPay },
        ifMatch: r.version,
      });
      setDeciding(null);
      setForm({ note: '', mode: 'bank_transfer', reference: '' });
      schemes.reload();
      refunds.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const actions = (kind: 'scheme' | 'refund', r: Req) =>
    r.requestedById === me.user.id ? (
      <p className="text-muted">You asked for this; someone else must decide it.</p>
    ) : (kind === 'scheme' ? can('fin.concession.approve') : can('fin.refund.approve')) ? (
      <div className="flex gap-2">
        <Button onClick={() => setDeciding({ kind, r, to: 'approved' })}>{kind === 'refund' ? 'Approve and pay' : 'Approve'}</Button>
        <Button variant="secondary" onClick={() => setDeciding({ kind, r, to: 'rejected' })}>
          Reject
        </Button>
      </div>
    ) : null;

  return (
    <div>
      <PageHeader title="Fee approvals" description="Scholarships, freeships, discounts and refunds waiting for a second person." />
      {error && !deciding ? <Alert>{error}</Alert> : null}
      <h2 className="mb-2 font-semibold text-navy">Scholarships, freeships and discounts</h2>
      {schemes.error ? (
        <Alert>{errorText(schemes.error)}</Alert>
      ) : !schemes.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !schemes.data.data.length ? (
        <EmptyState title="Nothing waiting" />
      ) : (
        <ul aria-label="Schemes waiting" className="mb-6 divide-y divide-line rounded-lg border border-line bg-white">
          {schemes.data.data.map((c) => (
            <li key={c.id} aria-label={`${c.schemeName} for ${c.studentName}`} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-medium">
                  {c.schemeName} · {rupees(c.amount)}
                </p>
                <p className="text-muted">
                  {KIND[c.kind]}, funded by {FUNDED[c.fundedBy].toLowerCase()} · {c.studentName} ({c.enrolmentNo}) ·{' '}
                  <Link href={`/fee-invoices/${c.invoiceId}`} className="text-brand hover:underline">
                    {c.invoiceNumber}
                  </Link>
                  {c.reference ? ` · ${c.reference}` : ''} · asked by {c.requestedBy}
                </p>
                <p>{c.reason}</p>
              </div>
              {c.workflowStatus === 'in_progress' ? (
                <Link href={`/approvals/${c.workflowRequestId}`} className="text-brand hover:underline">
                  In approvals: {c.workflowStep}
                </Link>
              ) : (
                actions('scheme', c)
              )}
            </li>
          ))}
        </ul>
      )}
      <h2 className="mb-2 font-semibold text-navy">Refunds</h2>
      {refunds.error ? (
        <Alert>{errorText(refunds.error)}</Alert>
      ) : !refunds.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !refunds.data.data.length ? (
        <EmptyState title="Nothing waiting" />
      ) : (
        <ul aria-label="Refunds waiting" className="divide-y divide-line rounded-lg border border-line bg-white">
          {refunds.data.data.map((f) => (
            <li key={f.id} aria-label={`Refund for ${f.studentName}`} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-medium">Refund · {rupees(f.amount)}</p>
                <p className="text-muted">
                  {f.studentName} ({f.enrolmentNo}) ·{' '}
                  <Link href={`/fee-invoices/${f.invoiceId}`} className="text-brand hover:underline">
                    {f.invoiceNumber}
                  </Link>{' '}
                  · asked by {f.requestedBy}
                </p>
                <p>{f.reason}</p>
              </div>
              {actions('refund', f)}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={deciding !== null} title={deciding?.to === 'approved' ? 'Approve' : 'Reject'} onClose={() => setDeciding(null)}>
        <form onSubmit={decide} className="space-y-4">
          {error ? <Alert>{error}</Alert> : null}
          {deciding ? (
            <p className="text-sm">
              {deciding.r.studentName} · {rupees(deciding.r.amount)}
            </p>
          ) : null}
          {deciding?.kind === 'refund' && deciding.to === 'approved' ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Paid out by" required>
                {(fid) => (
                  <Select id={fid} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                    {Object.entries(MODE).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {form.mode !== 'cash' ? (
                <Field label="Reference" required>
                  {(fid) => <Input id={fid} required maxLength={100} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />}
                </Field>
              ) : null}
            </div>
          ) : null}
          <Field label="Note">
            {(fid) => <Textarea id={fid} rows={2} maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeciding(null)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              {deciding?.to === 'approved' ? 'Approve' : 'Reject'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
