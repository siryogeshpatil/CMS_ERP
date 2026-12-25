'use client';

import { LANGUAGE_OPTIONS } from '@/components/notify';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

export default function InstitutionsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Institutions',
        singular: 'Institution',
        description: 'Colleges and institutes. Each one sees only its own data.',
        path: '/institutions',
        permissions: { create: 'org.institution.create', update: 'org.institution.update' },
        lookups: { groups: '/groups' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'city', label: 'City', render: (r) => String((r.address as Record<string, string>)?.city ?? '—') },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: '2 to 32 letters, digits, _ or -' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'institutionType', label: 'Type', type: 'text', placeholder: 'college' },
          { name: 'aisheCode', label: 'AISHE code', type: 'text' },
          { name: 'address.line1', label: 'Address', type: 'text' },
          { name: 'address.city', label: 'City', type: 'text' },
          { name: 'address.district', label: 'District', type: 'text' },
          { name: 'address.state', label: 'State', type: 'text' },
          { name: 'address.pincode', label: 'PIN code', type: 'text' },
          { name: 'defaultLanguage', label: 'Default language for messages', type: 'select', options: LANGUAGE_OPTIONS, hint: 'Used when a person has not chosen one, or no template is written in theirs' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name', type: 'search' },
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' } },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Create the first institution of your group.',
      }}
    />
  );
}
