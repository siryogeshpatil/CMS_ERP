'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Assignment, AssignmentBadge, AssignmentDialog, classLabel, when } from '@/components/assignments';
import { Alert, Button, EmptyState, PageHeader, Select } from '@/components/ui';
import type { Page } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AssignmentsPage() {
  const { can } = useSession();
  const router = useRouter();
  const manages = can('asg.assignment.manage_own') || can('asg.assignment.manage_any');
  const [scope, setScope] = useState(can('asg.assignment.manage_any') || can('asg.assignment.view') ? 'all' : 'mine');
  const [status, setStatus] = useState('');
  const list = useResource<Page<Assignment>>(`/assignments?limit=200${scope === 'mine' ? '&mine=true' : ''}${status ? `&status=${status}` : ''}`);
  const [creating, setCreating] = useState(false);

  const rows = [...(list.data?.data ?? [])].sort((a, b) => b.dueAt.localeCompare(a.dueAt));
  return (
    <div>
      <PageHeader
        title="Assignments"
        description="Work set for a class. Students see published assignments in their portal and hand in typed answers or files; marks reach them only when you return them."
        actions={manages ? <Button onClick={() => setCreating(true)}>New assignment</Button> : null}
      />
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Show</span>
          <Select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Show">
            <option value="mine">Classes I teach</option>
            <option value="all">All I can see</option>
          </Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Status</span>
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Any</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="closed">Closed</option>
          </Select>
        </label>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !rows.length ? (
        <EmptyState title="No assignments yet">{manages ? 'Create one for a class you teach.' : null}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Assignment</th>
                <th className="px-4 py-2 font-medium">Class</th>
                <th className="px-4 py-2 font-medium">Due</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Handed in</th>
                <th className="px-4 py-2 font-medium">Returned</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <Link href={`/assignments/${a.id}`} className="font-medium text-brand hover:underline">
                      {a.title}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{classLabel(a)}</td>
                  <td className="px-4 py-2">{when(a.dueAt)}</td>
                  <td className="px-4 py-2">
                    <AssignmentBadge status={a.status} />
                  </td>
                  <td className="px-4 py-2 tabular-nums">
                    {a.submitted}/{a.onRoll}
                  </td>
                  <td className="px-4 py-2 tabular-nums">{a.returned}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AssignmentDialog open={creating} onClose={() => setCreating(false)} onDone={(a) => router.push(`/assignments/${a.id}`)} />
    </div>
  );
}
