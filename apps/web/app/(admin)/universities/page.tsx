'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

const types = [
  { value: 'university', label: 'University' },
  { value: 'board', label: 'Board' },
  { value: 'awarding_authority', label: 'Awarding authority' },
  { value: 'certification_authority', label: 'Certification authority' },
  { value: 'professional_body', label: 'Professional body' },
  { value: 'industry_partner', label: 'Industry partner' },
];
const typeLabel = new Map(types.map((t) => [t.value, t.label]));

export default function UniversitiesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Universities and boards',
        singular: 'Awarding body',
        description: 'Universities, boards and other bodies that institutions are affiliated with.',
        path: '/universities',
        permissions: { create: 'org.authority.manage', update: 'org.authority.manage' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'authorityType', label: 'Type', render: (r) => typeLabel.get(String(r.authorityType)) ?? '—' },
          { key: 'state', label: 'State' },
          { key: 'scope', label: 'Visible to', render: (r) => (r.groupId ? 'Your group' : 'All groups') },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Owning group', type: 'ref', ref: { path: '/groups' }, createOnly: true, hint: 'Leave empty for a platform-wide entry (platform administrators only)' },
          { name: 'authorityType', label: 'Type', type: 'select', options: types, required: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'state', label: 'State', type: 'text' },
          { name: 'website', label: 'Website', type: 'text', placeholder: 'https://' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name or code', type: 'search' },
          { name: 'authorityType', label: 'Type', type: 'select', options: types },
        ],
      }}
    />
  );
}
