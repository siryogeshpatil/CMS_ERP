'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type AlumniEvent, EVENT_KIND, EVENT_STATUS, EventDialog, yearsText } from '@/components/alumni';
import { fmtDateTime, StatusBadge } from '@/components/placements';
import { Alert, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AlumniEventsPage() {
  const { can } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useResource<{ data: AlumniEvent[] }>(`/alumni-events${query({ status: status || undefined })}`);
  return (
    <div>
      <PageHeader
        title="Alumni events"
        description="Reunions, talks and other events. Publishing an event tells the alumni it is open to who agreed to be contacted."
        actions={can('alu.event.manage') ? <Button onClick={() => setCreating(true)}>New event</Button> : null}
      />
      <div className="mb-4 max-w-xs">
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(EVENT_STATUS).map(([k, [, l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No events to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Event</th>
                <th className="px-4 py-2">When</th>
                <th className="px-4 py-2">Open to</th>
                <th className="px-4 py-2">Coming</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((e) => (
                <tr key={e.id} aria-label={e.title}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/alumni-events/${e.id}`}>
                      {e.title}
                    </Link>
                    <p className="text-muted">
                      {EVENT_KIND[e.kind]} · {e.venue ?? 'Online'}
                    </p>
                  </td>
                  <td className="px-4 py-2">{fmtDateTime(e.startsAt)}</td>
                  <td className="px-4 py-2">
                    {yearsText(e.yearFrom, e.yearTo)}
                    {e.chapterName ? <span className="block text-muted">{e.chapterName} only</span> : null}
                  </td>
                  <td className="px-4 py-2">
                    {e.headcount}
                    {e.capacity !== null ? ` of ${e.capacity}` : ''}
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge map={EVENT_STATUS} status={e.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <EventDialog existing={null} open={creating} onClose={() => setCreating(false)} onDone={(e) => router.push(`/alumni-events/${e.id}`)} />
    </div>
  );
}
