'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Receipt, type ReceiptData } from '@/components/fees';
import { Alert, Button, Dialog, Field, Textarea } from '@/components/ui';
import { post } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function FeeReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<ReceiptData>(`/fee-payments/${id}`);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const cancel = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      r.setData(await post<ReceiptData>(`/fee-payments/${id}/cancel`, { reason }));
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="mb-4 flex flex-wrap justify-end gap-2 print:hidden">
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
        {r.data.status === 'recorded' && can('fin.payment.cancel') ? (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Cancel receipt
          </Button>
        ) : null}
      </div>
      <Receipt r={r.data} />
      <Dialog open={open} title="Cancel this receipt?" onClose={() => setOpen(false)}>
        <form onSubmit={cancel} className="space-y-4">
          {error ? <Alert>{error}</Alert> : null}
          <p className="text-sm">The receipt stays on record, marked cancelled, and the amount goes back onto the balance.</p>
          <Field label="Reason" required>
            {(fid) => <Textarea id={fid} required minLength={5} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <Button type="submit" busy={busy}>
              Cancel receipt
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
