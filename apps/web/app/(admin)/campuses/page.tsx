'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function CampusesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Campuses',
        singular: 'Campus',
        description: 'Physical campuses of each institution.',
        path: '/campuses',
        permissions: { create: 'org.campus.manage', update: 'org.campus.manage' },
        lookups: { institutions: '/institutions' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'address.line1', label: 'Address', type: 'text' },
          { name: 'address.city', label: 'City', type: 'text' },
          { name: 'address.pincode', label: 'PIN code', type: 'text' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name', type: 'search' },
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
      }}
    />
  );
}
