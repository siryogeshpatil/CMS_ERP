'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { errorText, useResource } from '@/components/academics';
import { Receipt, type ReceiptData } from '@/components/fees';
import { useEnrolment } from '@/components/portal';
import { Alert, Button } from '@/components/ui';

export default function PortalReceipt() {
  const { id } = useParams<{ id: string }>();
  const e = useEnrolment()!;
  const r = useResource<ReceiptData>(`/me/enrolments/${e.enrolmentId}/fees/receipts/${id}`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between print:hidden">
        <Link href="/portal/fees" className="text-sm text-brand hover:underline">
          Fees
        </Link>
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <Receipt r={r.data} />
    </div>
  );
}
