'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { rupees } from '@/components/fees';
import { Alert, Button } from '@/components/ui';
import { get, post } from '@/lib/api';

/** A pretend payment gateway page, only on a server set up with PAYMENT_GATEWAY=dev (never in production). */
export default function DevGatewayPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [p, setP] = useState<{ amount: number; status: string; invoiceNumber: string | null; purpose: string | null; fineId: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ amount: number; status: string; invoiceNumber: string | null; purpose: string | null; fineId: string | null }>(`/payments/dev/${id}`).then(setP, (e) => setError(errorText(e)));
  }, [id]);
  const pay = async () => {
    setBusy(true);
    try {
      const r = await post<{ next: string }>(`/payments/dev/${id}/pay`);
      router.push(r.next);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto mt-16 max-w-sm space-y-4 rounded-lg border border-line bg-white p-6">
      <p className="text-xs font-semibold uppercase tracking-wide text-accent">Pretend payment gateway · local testing only</p>
      {error ? <Alert>{error}</Alert> : null}
      {p ? (
        <>
          <h1 className="text-lg font-semibold text-navy">Pay {rupees(p.amount)}</h1>
          <p className="text-sm text-muted">{p.invoiceNumber ? `Invoice ${p.invoiceNumber}` : p.fineId ? p.purpose : `Gift: ${p.purpose}`}. No money moves; this stands in for the real gateway&apos;s page.</p>
          <div className="flex gap-2">
            <Button busy={busy} onClick={() => void pay()} disabled={p.status !== 'created'}>
              Pay now
            </Button>
            <Button variant="secondary" onClick={() => router.push(p.invoiceNumber ? '/portal/fees' : p.fineId ? '/portal/library' : '/portal/alumni')}>
              Cancel
            </Button>
          </div>
        </>
      ) : !error ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : null}
    </main>
  );
}
