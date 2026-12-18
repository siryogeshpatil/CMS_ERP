'use client';

import Link from 'next/link';
import { subjectTypes } from '@/components/academics';
import { ResourcePage, statusOptions, StatusBadge } from '@/components/resource';

const typeLabel = new Map(subjectTypes.map((t) => [t.value, t.label]));

export default function SubjectsPage() {
  return (
    <ResourcePage
      config={{
        title: 'Subjects',
        singular: 'Subject',
        description: 'Courses an institution teaches. Place them in programme versions to build a curriculum.',
        path: '/subjects',
        permissions: { create: 'acad.subject.manage', update: 'acad.subject.manage' },
        lookups: { institutions: '/institutions', departments: '/departments' },
        columns: [
          { key: 'code', label: 'Code' },
          { key: 'name', label: 'Name' },
          { key: 'subjectType', label: 'Type', render: (r) => typeLabel.get(String(r.subjectType)) ?? String(r.subjectType) },
          { key: 'credits', label: 'Credits' },
          { key: 'departmentId', label: 'Department', render: (r, l) => (r.departmentId ? (l.departments?.get(String(r.departmentId)) ?? '—') : '—') },
          { key: 'institutionId', label: 'Institution', render: (r, l) => l.institutions?.get(String(r.institutionId)) ?? '—' },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> },
        ],
        rowActions: (r) => (
          <Link className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10" href={`/subjects/${r.id}`}>
            Syllabus
          </Link>
        ),
        fields: [
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' }, required: true, createOnly: true },
          {
            name: 'departmentId',
            label: 'Department',
            type: 'ref',
            ref: { path: '/departments', dependsOn: { field: 'institutionId', param: 'institutionId' } },
            createOnly: true,
          },
          { name: 'code', label: 'Code', type: 'text', required: true, createOnly: true, hint: 'As printed on the syllabus, e.g. COM101' },
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'subjectType', label: 'Type', type: 'select', options: subjectTypes, required: true },
          { name: 'credits', label: 'Credits', type: 'number', hint: '0 for programmes that do not use credits' },
          { name: 'ltpHours.lecture', label: 'Lecture hours per week', type: 'number' },
          { name: 'ltpHours.tutorial', label: 'Tutorial hours per week', type: 'number' },
          { name: 'ltpHours.practical', label: 'Practical hours per week', type: 'number' },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions, required: true, editOnly: true },
        ],
        filters: [
          { name: 'q', label: 'Search by name or code', type: 'search' },
          { name: 'institutionId', label: 'Institution', type: 'ref', ref: { path: '/institutions' } },
          { name: 'subjectType', label: 'Type', type: 'select', options: subjectTypes },
          { name: 'status', label: 'Status', type: 'select', options: statusOptions },
        ],
        emptyHint: 'Add the subjects from your syllabus first, then build programme curricula from them.',
      }}
    />
  );
}
