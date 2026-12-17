'use client';

import Link from 'next/link';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function AcademicYearsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Academic years',
        singular: 'Academic year',
        description: 'Each institution sets its own academic years. Terms, holidays and exam windows sit inside them.',
        path: '/academic-years',
        permissions: { create: 'acad.calendar.manage', update: 'acad.calendar.manage' },
        lookups: { institutions: '/institutions' },
        columns: [
          { key: 'label', label: 'Year' },
          { key: 'startDate', label: 'Starts' },
          { key: 'endDate', label: 'Ends' },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => (
          <Link className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10" href={`/academic-years/${r.id}`}>
            Calendar
          </Link>
        ),
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          { name: 'label', label: 'Label', type: 'text', required: true, hint: 'For example 2026-27' },
          { name: 'startDate', label: 'Start date', type: 'date', required: true },
          { name: 'endDate', label: 'End date', type: 'date', required: true },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Add the current academic year, then open its calendar to add terms and events.',
      }}
    />
  );
}
