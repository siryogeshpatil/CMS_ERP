'use client';

import Link from 'next/link';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function ProgrammesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Programmes',
        singular: 'Programme',
        description: 'Degrees, diplomas and certificates an institution offers. Structure and curriculum live in versions.',
        path: '/programmes',
        permissions: { create: 'acad.programme.manage', update: 'acad.programme.manage' },
        lookups: { institutions: '/institutions', categories: '/programme-categories', departments: '/departments' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'categoryId', label: 'Category', render: (r, l) => l.categories?.get(String(r.categoryId)) ?? '—' },
          { key: 'departmentId', label: 'Department', render: (r, l) => (r.departmentId ? (l.departments?.get(String(r.departmentId)) ?? '—') : '—') },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => (
          <Link className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10" href={`/programmes/${r.id}`}>
            Versions
          </Link>
        ),
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          {
            name: 'departmentId',
            label: 'Department',
            type: 'ref',
            ref: { path: '/departments', dependsOn: { field: 'institutionId', param: 'institutionId' } },
          },
          { name: 'categoryId', label: 'Category', type: 'ref', ref: { path: '/programme-categories' }, required: true, createOnly: true },
          { name: 'authorityId', label: 'University or board', type: 'ref', ref: { path: '/universities' } },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, placeholder: 'BCOM' },
          { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'Bachelor of Commerce' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name or code', type: 'search' },
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'categoryId', label: 'Category', type: 'ref', ref: { path: '/programme-categories' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Add a programme category first, then the programmes each institution offers.',
      }}
    />
  );
}
