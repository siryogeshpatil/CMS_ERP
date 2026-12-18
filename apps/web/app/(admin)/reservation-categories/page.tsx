'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function ReservationCategoriesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Reservation categories',
        singular: 'Category',
        description: 'Admission and reservation categories used across the group, as your state and universities define them.',
        path: '/reservation-categories',
        permissions: { create: 'stu.category.manage', update: 'stu.category.manage' },
        lookups: { groups: '/groups' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: 'e.g. OPEN, SC, ST, OBC, EWS' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [{ name: 'status', label: 'Status', type: 'select', options: statusOptions }],
        emptyHint: 'Add the categories your admission rules use before admitting students.',
      }}
    />
  );
}
