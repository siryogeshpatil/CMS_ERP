'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function DepartmentsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Departments',
        singular: 'Department',
        description: 'Academic and administrative departments.',
        path: '/departments',
        permissions: { create: 'org.department.manage', update: 'org.department.manage' },
        lookups: { institutions: '/institutions', campuses: '/campuses' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'campusId', label: 'Campus', render: (r, l) => (r.campusId ? (l.campuses?.get(String(r.campusId)) ?? '—') : 'All campuses') },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          {
            name: 'campusId',
            label: 'Campus',
            type: 'ref',
            ref: { path: '/campuses', dependsOn: { field: 'institutionId', param: 'institutionId' } },
            hint: 'Leave empty if the department spans campuses',
            createOnly: true,
          },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true },
          { name: 'name', label: 'Name', type: 'text', required: true },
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
