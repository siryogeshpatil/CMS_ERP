'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { rupees } from '@/components/fees';
import { Alert } from '@/components/ui';
import { get, post } from '@/lib/api';

interface Outcome {
  id: string;
  amount: number;
  status: 'created' | 'paid' | 'review' | 'failed' | 'expired' | 'cancelled';
  purpose: string | null;
  alumniId: string | null;
  contributionId: string | null;
  receiptNo: string | null;
}

/** Where the payment gateway sends an alumnus back after paying a gift: confirm it, then show the receipt. */
function Paid() {
  const q = useSearchParams();
  const id = q.get('payment') ?? '';
  const [o, setO] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        if (q.get('razorpay_signature')) {
          await post('/payments/razorpay/callback', {
            razorpay_payment_id: q.get('razorpay_payment_id'),
            razorpay_payment_link_id: q.get('razorpay_payment_link_id'),
            razorpay_payment_link_reference_id: q.get('razorpay_payment_link_reference_id') ?? '',
            razorpay_payment_link_status: q.get('razorpay_payment_link_status'),
            razorpay_signature: q.get('razorpay_signature'),
          }).catch(() => undefined);
        }
        // The gateway may confirm a moment later; look again a few times.
        for (let i = 0; i < 6 && !stop; i++) {
          const r = await get<Outcome>(`/me/online-payments/${id}`);
          setO(r);
          if (r.status !== 'created') break;
          await new Promise((res) => setTimeout(res, 2000));
        }
      } catch (e) {
        setError(errorText(e));
      }
    })();
    return () => {
      stop = true;
    };
  }, [id, q]);
  if (error) return <Alert>{error}</Alert>;
  if (!o) return <p className="text-sm text-muted">Checking your payment…</p>;
  return (
    <div className="space-y-3">
      <h1 className="text-lg font-semibold text-navy">Your gift</h1>
      {o.status === 'paid' ? (
        <Alert tone="success">
          Thank you. {rupees(o.amount)} received for {o.purpose}. Receipt {o.receiptNo}{' '}
          <a className="underline" href={`/api/v1/me/alumni/${o.alumniId}/contributions/${o.contributionId}/receipt`} download>
            Download receipt
          </a>
        </Alert>
      ) : o.status === 'created' ? (
        <Alert tone="info">We have not heard from the payment gateway yet. If money left your account, your receipt will appear under Give back shortly.</Alert>
      ) : o.status === 'review' ? (
        <Alert tone="warning">Your payment reached us, but the gift had changed meanwhile. The college will apply or refund it.</Alert>
      ) : (
        <Alert>The payment did not go through ({o.status}). Nothing was taken; you can try again.</Alert>
      )}
      <Link href="/portal/alumni" className="text-sm text-brand underline">
        Back to my alumni record
      </Link>
    </div>
  );
}

export default function GiftPaidPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Checking your payment…</p>}>
      <Paid />
    </Suspense>
  );
}
