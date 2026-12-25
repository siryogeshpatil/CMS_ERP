'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { classLabel, kindLabels } from '@/components/teaching';
import { PlanBadge, type PlanProgress, type PlanStatus, progressText } from '@/components/teaching-plans';
import { Alert, Badge, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { useSession } from '@/lib/session';

interface PlanRow {
  assignmentId: string;
  termLabel: string;
  batchCode: string;
  divisionCode: string | null;
  subjectCode: string;
  subjectName: string;
  kind: string;
  facultyUserId: string;
  facultyName: string;
  planId: string | null;
  status: PlanStatus;
  progress: PlanProgress | null;
  canApprove: boolean;
}

const views = [
  { value: 'mine', label: 'My classes' },
  { value: 'all', label: 'All classes' },
  { value: 'submitted', label: 'Waiting for approval' },
  { value: 'behind', label: 'Behind schedule' },
  { value: 'none', label: 'No plan yet' },
];

export default function TeachingPlansPage() {
  const { can } = useSession();
  const approver = can('tt.plan.approve');
  const { institutionId, picker } = useInstitutionChoice();
  const [view, setView] = useState('');
  const shown = view || (approver ? 'all' : 'mine');
  const query = shown === 'mine' ? '&mine=true' : shown === 'behind' ? '&behind=true' : shown === 'all' ? '' : `&status=${shown}`;
  const list = useResource<{ data: PlanRow[] }>(institutionId ? `/teaching-plans?institutionId=${institutionId}${query}` : null);
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Teaching plans"
        description="Each teacher plans what they will teach in each class and when. The head of department approves the plan, and progress comes from the lectures taken."
      />
      {picker}
      <div className="mb-4 max-w-xs">
        <Field label="Show">
          {(id) => (
            <Select id={id} value={shown} onChange={(e) => setView(e.target.value)}>
              {views.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {institutionId && list.data && !rows.length ? <EmptyState title="No classes to show" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Class</th>
                <th className="px-4 py-2">Term</th>
                <th className="px-4 py-2">Teacher</th>
                <th className="px-4 py-2">Plan</th>
                <th className="px-4 py-2">Progress</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.assignmentId}>
                  <td className="px-4 py-2">
                    <Link className="font-medium text-brand hover:underline" href={`/teaching-plans/${r.assignmentId}`}>
                      {r.subjectCode} {kindLabels[r.kind] ?? r.kind} · {r.subjectName}
                    </Link>
                    <p className="text-muted">{classLabel(r)}</p>
                  </td>
                  <td className="px-4 py-2">{r.termLabel}</td>
                  <td className="px-4 py-2">{r.facultyName}</td>
                  <td className="px-4 py-2">
                    <span className="flex flex-wrap gap-1">
                      <PlanBadge status={r.status} />
                      {r.canApprove ? <Badge tone="warn">Needs your decision</Badge> : null}
                    </span>
                  </td>
                  <td className={`px-4 py-2 ${r.progress?.behind ? 'text-danger' : ''}`}>{progressText(r.progress)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
