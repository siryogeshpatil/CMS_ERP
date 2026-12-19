'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { errorText, useResource } from '@/components/academics';
import { FineReceipt, type FineReceiptData } from '@/components/library';
import { Alert, Button } from '@/components/ui';

export default function LibraryReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<FineReceiptData>(`/library-fines/${id}/receipt`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div>
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link href="/library-fines" className="text-sm text-brand hover:underline">
          Library fines
        </Link>
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <FineReceipt r={r.data} />
    </div>
  );
}
