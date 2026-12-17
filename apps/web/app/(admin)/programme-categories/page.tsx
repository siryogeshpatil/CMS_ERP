'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function ProgrammeCategoriesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Programme categories',
        singular: 'Category',
        description: 'How your group classifies programmes, for example UG, PG, Diploma or Certificate.',
        path: '/programme-categories',
        permissions: { create: 'acad.programme.manage', update: 'acad.programme.manage' },
        lookups: { groups: '/groups' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, placeholder: 'UG' },
          { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'Undergraduate' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [{ name: 'status', label: 'Status', type: 'select', options: statusOptions }],
      }}
    />
  );
}
