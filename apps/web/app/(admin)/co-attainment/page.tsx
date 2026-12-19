'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import type { SchemeRow } from '@/components/attainment';
import { Alert, Badge, EmptyState, PageHeader } from '@/components/ui';

export default function CoAttainmentPage() {
  const list = useResource<{ data: SchemeRow[] }>('/attainment/schemes');
  return (
    <div>
      <PageHeader
        title="CO attainment"
        description="For each subject's approved assessment scheme: map each assessment to the course outcomes it assesses, and see how far students attained them. Only approved marks count."
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No approved assessment schemes yet">Attainment is worked out from the marks of approved schemes.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Subject</th>
                <th className="px-4 py-2">Programme</th>
                <th className="px-4 py-2">Year</th>
                <th className="px-4 py-2">Assessments mapped</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((s) => (
                <tr key={s.id} aria-label={`${s.subjectCode} ${s.yearLabel}`}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand underline" href={`/co-attainment/${s.id}`}>
                      {s.subjectCode} · {s.subjectName}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{s.programmeLabel}</td>
                  <td className="px-4 py-2">{s.yearLabel}</td>
                  <td className="px-4 py-2">
                    {s.mappedComponents} of {s.components}{' '}
                    {s.mappedComponents < s.components ? <Badge tone="warn">Needs mapping</Badge> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
