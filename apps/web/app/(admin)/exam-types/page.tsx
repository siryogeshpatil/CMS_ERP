'use client';

import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

const modes = [
  { value: 'offline', label: 'Offline (paper or practical)' },
  { value: 'online', label: 'Online' },
];

export default function ExamTypesPage() {
  return (
    <ResourcePage
      config={{
        title: 'Exam types',
        singular: 'Exam type',
        description:
          'The kinds of assessment the group uses, such as unit test, assignment or end-semester exam. Each counts towards a head that the regulation sets a passing rule for, such as internal or external.',
        path: '/exam-types',
        permissions: { create: 'exm.config.manage', update: 'exm.config.manage' },
        lookups: { groups: '/groups' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'head', label: 'Counts towards' },
          { key: 'mode', label: 'Mode', render: (r) => (r.mode === 'online' ? 'Online' : 'Offline') },
          { key: 'revaluable', label: 'Revaluation', render: (r) => (r.revaluable ? 'Students may ask' : '—') },
          { key: 'reattemptable', label: 'Re-exams', render: (r) => (r.reattemptable ? 'Can be taken again' : '—') },
          { key: 'groupId', label: 'Group', render: (r, l) => l.groups?.get(String(r.groupId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        fields: [
          { name: 'groupId', label: 'Group', type: 'ref', ref: { path: '/groups' }, required: true, createOnly: true },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: 'Short: UT, ASSN, ESE' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          {
            name: 'head', label: 'Counts towards (head)', type: 'text', required: true, createOnly: true,
            hint: 'As named in the regulation passing rules, in lower case: internal, external, practical',
          },
          { name: 'mode', label: 'Mode', type: 'select', options: modes, required: true, createOnly: true },
          {
            name: 'revaluable', label: 'Students may ask for revaluation', type: 'boolean',
            hint: 'Usually yes for university papers. The regulation sets the window and how revalued marks count.',
          },
          {
            name: 'reattemptable', label: 'Students may take this again', type: 'boolean',
            hint: 'A re-exam after failing the subject, or an improvement attempt where the regulation allows one.',
          },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [{ name: 'status', label: 'Status', type: 'select', options: statusOptions }],
        emptyHint: 'Add the exam types before building assessment schemes.',
      }}
    />
  );
}
