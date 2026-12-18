'use client';

import Link from 'next/link';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function BatchesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Batches',
        singular: 'Batch',
        description: 'Admission cohorts of a programme version, split into divisions. Create a batch from a published programme version.',
        path: '/batches',
        permissions: { update: 'acad.batch.manage' },
        lookups: { institutions: '/institutions' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'admissionYear', label: 'Admission year' },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => (
          <Link className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10" href={`/batches/${r.id}`}>
            Divisions
          </Link>
        ),
        fields: [
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Open a published programme version and add its batch for this year.',
      }}
    />
  );
}
