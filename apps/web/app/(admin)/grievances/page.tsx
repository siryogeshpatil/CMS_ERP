'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceStatus, StatusBadge } from '@/components/grievances';
import { Alert, Badge, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';

interface Row {
  id: string;
  ref: string;
  institutionName: string;
  categoryName: string;
  subject: string;
  confidential: boolean;
  status: GrievanceStatus;
  assignedToName: string | null;
  dueAt: string;
  overdue: boolean;
  escalationLevel: number;
  createdAt: string;
  raisedBy: { kind: 'student' | 'staff' | 'applicant'; studentName: string; enrolmentNo: string | null; employeeCode?: string; applicationNo?: string } | null;
  fromStaff: boolean;
  fromApplicant: boolean;
}

export default function GrievancesPage() {
  const [f, setF] = useState({ status: 'active', mine: '', overdue: '', categoryId: '' });
  const cats = useResource<{ data: { id: string; name: string; institutionId: string }[] }>('/grievance-categories');
  const list = useResource<{ data: Row[] }>(
    `/grievances${query({ status: f.status || undefined, mine: f.mine || undefined, overdue: f.overdue || undefined, categoryId: f.categoryId || undefined })}`,
  );
  return (
    <div>
      <PageHeader
        title="Grievances"
        description="Grievances raised by students. Confidential ones never show who raised them. Undecided grievances escalate when they pass their due time."
      />
      <div className="mb-4 grid gap-4 md:grid-cols-4">
        <Field label="Status">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="active">Open or being looked into</option>
              <option value="open">Open</option>
              <option value="in_progress">Being looked into</option>
              <option value="resolved">Resolved</option>
              <option value="rejected">Not upheld</option>
              <option value="closed">Closed</option>
              <option value="">All</option>
            </Select>
          )}
        </Field>
        <Field label="Category">
          {(id) => (
            <Select id={id} value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>
              <option value="">All</option>
              {cats.data?.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={f.mine === 'true'} onChange={(e) => setF({ ...f, mine: e.target.checked ? 'true' : '' })} />
          Assigned to me
        </label>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={f.overdue === 'true'} onChange={(e) => setF({ ...f, overdue: e.target.checked ? 'true' : '' })} />
          Overdue only
        </label>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No grievances match" />
      ) : (
        <ul aria-label="Grievances" className="divide-y divide-line rounded-lg border border-line bg-white">
          {list.data.data.map((g) => (
            <li key={g.id} aria-label={g.subject}>
              <Link href={`/grievances/${g.id}`} className="block p-4 text-sm hover:bg-surface">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-brand">{g.subject}</p>
                    <p className="text-muted">
                      {g.ref} · {g.categoryName} · {g.institutionName} ·{' '}
                      {g.raisedBy
                        ? `${g.raisedBy.studentName} (${
                            g.raisedBy.kind === 'staff' ? `staff ${g.raisedBy.employeeCode}` : g.raisedBy.kind === 'applicant' ? `applicant ${g.raisedBy.applicationNo}` : g.raisedBy.enrolmentNo
                          })`
                        : g.fromStaff
                          ? 'Confidential (staff)'
                          : g.fromApplicant
                            ? 'Confidential (applicant)'
                            : 'Confidential'}
                    </p>
                    <p>
                      Raised {when(g.createdAt)} · {g.assignedToName ? `with ${g.assignedToName}` : 'not assigned'}
                      {g.status === 'open' || g.status === 'in_progress' ? ` · due ${when(g.dueAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {g.overdue ? <Badge tone="bad">Overdue</Badge> : null}
                    {g.escalationLevel > 0 ? <Badge tone="warn">Escalated {g.escalationLevel}</Badge> : null}
                    <StatusBadge status={g.status} />
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
