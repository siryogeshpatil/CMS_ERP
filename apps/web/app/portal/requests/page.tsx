'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { NewRequestDialog, RequestList, type RequestRow } from '@/components/requests';
import { Alert, Button } from '@/components/ui';

export default function PortalRequests() {
  const router = useRouter();
  const mine = useResource<{ data: RequestRow[] }>('/requests/mine');
  const [raising, setRaising] = useState(false);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold text-navy">Requests</h1>
        <Button onClick={() => setRaising(true)}>New request</Button>
      </div>
      <p className="text-sm text-muted">Ask for a bonafide certificate, a letter or anything else your college has set up, and follow each approval.</p>
      {mine.error ? <Alert>{errorText(mine.error)}</Alert> : null}
      {mine.data ? <RequestList rows={mine.data.data} base="/portal/requests" /> : <p className="text-sm text-muted">Loading…</p>}
      <NewRequestDialog open={raising} onClose={() => setRaising(false)} onDone={(id) => router.push(`/portal/requests/${id}`)} />
    </div>
  );
}
