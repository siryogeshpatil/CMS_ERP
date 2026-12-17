'use client';

import Link from 'next/link';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function RegulationsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Regulations',
        singular: 'Regulation',
        description:
          'A university’s ordinance for grading, passing, attendance and completion. Each regulation has numbered versions; a published version never changes.',
        path: '/regulations',
        permissions: { create: 'acad.regulation.manage', update: 'acad.regulation.manage' },
        lookups: { groups: '/groups', authorities: '/universities' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'authorityId', label: 'University or board', render: (r, l) => l.authorities?.get(String(r.authorityId)) ?? '—' },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => (
          <Link className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10" href={`/regulations/${r.id}`}>
            Versions
          </Link>
        ),
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'authorityId', label: 'University or board', type: 'ref', ref: { path: '/universities' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, placeholder: 'CBCS-2026' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'description', label: 'Description', type: 'textarea' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name or code', type: 'search' },
          { name: 'authorityId', label: 'University or board', type: 'ref', ref: { path: '/universities' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Create a regulation for each university ordinance your programmes follow.',
      }}
    />
  );
}
