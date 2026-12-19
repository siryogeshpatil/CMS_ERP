'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { errorText, useResource } from '@/components/academics';
import { FineReceipt, type FineReceiptData } from '@/components/library';
import { useEnrolment } from '@/components/portal';
import { Alert, Button } from '@/components/ui';

export default function PortalLibraryReceipt() {
  const { id } = useParams<{ id: string }>();
  const e = useEnrolment()!;
  const r = useResource<FineReceiptData>(`/me/enrolments/${e.enrolmentId}/library/receipts/${id}`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between print:hidden">
        <Link href="/portal/library" className="text-sm text-brand hover:underline">
          Library
        </Link>
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <FineReceipt r={r.data} />
    </div>
  );
}
