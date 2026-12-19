'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { errorText, useResource } from '@/components/academics';
import { DRIVE_STATUS, type Drive, pay, StatusBadge } from '@/components/placements';
import { DriveDialog } from '@/components/placement-drive-dialog';
import { Alert, Badge, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function PlacementDrivesPage() {
  const { can } = useSession();
  const router = useRouter();
  const [f, setF] = useState({ status: '', kind: '' });
  const [creating, setCreating] = useState(false);
  const list = useResource<{ data: Drive[] }>(`/placement-drives${query({ status: f.status || undefined, kind: f.kind || undefined })}`);
  return (
    <div>
      <PageHeader
        title="Placement drives"
        description="Campus recruitment and internship drives. Publishing a drive tells every eligible student."
        actions={can('plc.drive.manage') ? <Button onClick={() => setCreating(true)}>New drive</Button> : null}
      />
      <div className="mb-4 grid max-w-xl grid-cols-2 gap-3">
        <Field label="Status">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">All</option>
              {Object.entries(DRIVE_STATUS).map(([k, [, label]]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Kind">
          {(id) => (
            <Select id={id} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              <option value="">Both</option>
              <option value="placement">Placement</option>
              <option value="internship">Internship</option>
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No drives to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Drive</th>
                <th className="px-4 py-2">Batches</th>
                <th className="px-4 py-2">Applications close</th>
                <th className="px-4 py-2">Applicants</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((d) => (
                <tr key={d.id} aria-label={d.title}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/placement-drives/${d.id}`}>
                      {d.title}
                    </Link>
                    <p className="text-muted">
                      {d.employer} · {d.kind === 'internship' ? <Badge>Internship</Badge> : 'Placement'} {pay(d.kind, d.payMin, d.payMax)}
                    </p>
                  </td>
                  <td className="px-4 py-2">{d.batchCodes.join(', ')}</td>
                  <td className="px-4 py-2">{new Date(d.applyUntil).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="px-4 py-2">
                    {d.applicants}
                    {d.selected ? <p className="text-muted">{d.selected} selected</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge map={DRIVE_STATUS} status={d.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DriveDialog existing={null} open={creating} onClose={() => setCreating(false)} onDone={(d) => router.push(`/placement-drives/${d.id}`)} />
    </div>
  );
}
