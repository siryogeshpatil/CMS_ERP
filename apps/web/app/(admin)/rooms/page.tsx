'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function RoomsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Rooms',
        singular: 'Room',
        description: 'Classrooms and labs. A room booked in the timetable cannot be given to another class at the same time.',
        path: '/rooms',
        permissions: { create: 'tt.room.manage', update: 'tt.room.manage' },
        lookups: { institutions: '/institutions' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'capacity', label: 'Seats', render: (r) => (r.capacity ? String(r.capacity) : '—') },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          { name: 'campusId', label: 'Campus', type: 'ref', ref: { path: '/campuses', dependsOn: { field: 'institutionId', param: 'institutionId' } } },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: 'e.g. 101, LAB-2' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'capacity', label: 'Seats', type: 'number' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Add rooms so the timetable can check that no two classes share one.',
      }}
    />
  );
}
