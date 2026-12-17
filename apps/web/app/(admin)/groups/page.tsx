'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function GroupsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Groups',
        singular: 'Group',
        description: 'Educational groups. Each group owns its institutions and their data.',
        path: '/groups',
        permissions: { create: 'org.group.create', update: 'org.group.update' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: '2 to 32 letters, digits, _ or -' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name', type: 'search' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
      }}
    />
  );
}
