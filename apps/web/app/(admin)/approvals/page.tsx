'use client';

import { errorText, useResource } from '@/components/academics';
import { RequestList, type RequestRow } from '@/components/requests';
import { Alert, PageHeader } from '@/components/ui';

export default function ApprovalsPage() {
  const r = useResource<{ data: RequestRow[] }>('/requests/approvals');
  return (
    <div className="max-w-4xl">
      <PageHeader title="Approvals" description="Requests waiting for your decision at their current step, soonest deadline first." />
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data ? <RequestList rows={r.data.data} base="/approvals" showRequester /> : <p className="text-sm text-muted">Loading…</p>}
    </div>
  );
}
