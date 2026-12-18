'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

const kinds = [
  { value: 'present', label: 'Present (counts as attended)' },
  { value: 'absent', label: 'Absent' },
  { value: 'excused', label: 'Excused, such as medical or duty leave (the regulation decides if it counts)' },
];
const kindLabel = new Map(kinds.map((k) => [k.value, k.label.split(' (')[0].split(',')[0]]));

export default function AttendanceStatusesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Attendance statuses',
        singular: 'Status',
        description: 'The marks teachers can give, defined once for the group. Whether excused marks count as attended comes from each regulation.',
        path: '/attendance-status-codes',
        permissions: { create: 'att.settings.manage', update: 'att.settings.manage' },
        lookups: { groups: '/groups' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'label', label: 'Label' },
          { key: 'kind', label: 'Kind', render: (r) => kindLabel.get(String(r.kind)) ?? String(r.kind) },
          { key: 'sortOrder', label: 'Order' },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: 'Short, shown on the register: P, A, ML, OD' },
          { name: 'label', label: 'Label', type: 'text', required: true },
          { name: 'kind', label: 'Kind', type: 'select', options: kinds, required: true, createOnly: true },
          { name: 'sortOrder', label: 'Order on the register', type: 'number' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [{ name: 'status', label: 'Status', type: 'select', options: statusOptions }],
        emptyHint: 'Add at least a present and an absent status before teachers mark attendance.',
      }}
    />
  );
}
