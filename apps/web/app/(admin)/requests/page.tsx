'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { NewRequestDialog, RequestList, type RequestRow } from '@/components/requests';
import { Alert, Button, Field, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';
import { useSession } from '@/lib/session';

/** The user's own requests, and for those who may see them, every request in an institution. */
export default function RequestsPage() {
  const router = useRouter();
  const { can } = useSession();
  const mine = useResource<{ data: RequestRow[] }>('/requests/mine');
  const [raising, setRaising] = useState(false);
  const viewer = can('wfl.request.view');
  const institutions = useResource<Page<{ id: string; name: string }>>(viewer ? '/institutions?limit=200' : null);
  const insts = institutions.data?.data ?? [];
  const [f, setF] = useState({ institutionId: '', status: '', overdue: '' });
  const institutionId = f.institutionId || (insts.length === 1 ? insts[0].id : '');
  const all = useResource<{ data: RequestRow[] }>(
    viewer && institutionId ? `/requests${query({ institutionId, status: f.status, overdue: f.overdue })}` : null,
  );

  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader
        title="Requests"
        description="Certificates, letters and other requests that go through your college's approval steps."
        actions={<Button onClick={() => setRaising(true)}>New request</Button>}
      />
      <section aria-label="My requests">
        <h2 className="mb-2 font-semibold text-navy">My requests</h2>
        {mine.error ? <Alert>{errorText(mine.error)}</Alert> : null}
        {mine.data ? <RequestList rows={mine.data.data} base="/requests" /> : <p className="text-sm text-muted">Loading…</p>}
      </section>
      {viewer ? (
        <section aria-label="All requests">
          <h2 className="mb-2 font-semibold text-navy">All requests</h2>
          <div className="mb-3 grid gap-4 md:grid-cols-3">
            <Field label="Institution">
              {(id) => (
                <Select id={id} value={institutionId} onChange={(e) => setF({ ...f, institutionId: e.target.value })}>
                  <option value="">Select…</option>
                  {insts.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Status">
              {(id) => (
                <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                  <option value="">All</option>
                  <option value="in_progress">In progress</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Not approved</option>
                  <option value="withdrawn">Withdrawn</option>
                </Select>
              )}
            </Field>
            <Field label="Deadline">
              {(id) => (
                <Select id={id} value={f.overdue} onChange={(e) => setF({ ...f, overdue: e.target.value })}>
                  <option value="">Any</option>
                  <option value="true">Overdue</option>
                  <option value="false">Not overdue</option>
                </Select>
              )}
            </Field>
          </div>
          {all.error ? <Alert>{errorText(all.error)}</Alert> : null}
          {all.data ? <RequestList rows={all.data.data} base="/requests" showRequester /> : null}
        </section>
      ) : null}
      <NewRequestDialog open={raising} onClose={() => setRaising(false)} onDone={(id) => router.push(`/requests/${id}`)} />
    </div>
  );
}
