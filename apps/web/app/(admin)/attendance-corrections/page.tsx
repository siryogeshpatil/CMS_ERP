'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, EmptyState, PageHeader, Select } from '@/components/ui';
import { api, type Page, query } from '@/lib/api';

interface Correction {
  id: string;
  version: number;
  status: string;
  reason: string;
  requestedAt: string;
  requestedByName: string;
  decidedByName: string | null;
  decisionNote: string | null;
  lectureId: string;
  lectureNo: string;
  lectureDate: string;
  subjectCode: string;
  studentName: string;
  enrolmentNo: string;
  fromCode: string | null;
  toCode: string;
  canDecide: boolean;
  /** Set when the correction goes through an approval workflow. */
  workflowRequestId: string | null;
  workflowStatus: string | null;
  workflowStep: string | null;
}

export default function CorrectionsPage() {
  const [status, setStatus] = useState('pending');
  const list = useResource<Page<Correction>>(`/attendance-corrections${query({ status, limit: 200 })}`);
  const [deciding, setDeciding] = useState<null | { c: Correction; decision: 'approve' | 'reject' }>(null);

  return (
    <div>
      <PageHeader
        title="Attendance corrections"
        description="Changes to attendance after the marking window. Someone other than the person who asked must approve them."
        actions={
          <Select aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)} className="w-40">
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="">All</option>
          </Select>
        }
      />
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && list.data.data.length === 0 ? <EmptyState title="Nothing here">No correction requests{status ? ` are ${status}` : ''}.</EmptyState> : null}
      {list.data?.data.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Student</th>
                <th className="px-4 py-2 font-medium">Lecture</th>
                <th className="px-4 py-2 font-medium">Change</th>
                <th className="px-4 py-2 font-medium">Reason</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((c) => (
                <tr key={c.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <span className="font-medium">{c.studentName}</span>
                    <div className="font-mono text-xs text-muted">{c.enrolmentNo}</div>
                  </td>
                  <td className="px-4 py-2">
                    <Link href={`/lectures/${c.lectureId}`} className="text-brand hover:underline">
                      {c.subjectCode} on {c.lectureDate}
                    </Link>
                    <div className="font-mono text-xs text-muted">{c.lectureNo}</div>
                  </td>
                  <td className="px-4 py-2">
                    {c.fromCode ?? 'Not marked'} → {c.toCode}
                  </td>
                  <td className="px-4 py-2">
                    {c.reason}
                    <div className="text-xs text-muted">by {c.requestedByName}</div>
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={c.status === 'approved' ? 'good' : c.status === 'rejected' ? 'bad' : 'warn'}>
                      {c.status.charAt(0).toUpperCase() + c.status.slice(1)}
                    </Badge>
                    {c.decidedByName ? <div className="text-xs text-muted">by {c.decidedByName}{c.decisionNote ? `: ${c.decisionNote}` : ''}</div> : null}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {c.status === 'pending' && c.workflowStatus === 'in_progress' ? (
                      <Link href={`/approvals/${c.workflowRequestId}`} className="text-brand hover:underline">
                        In approvals: {c.workflowStep}
                      </Link>
                    ) : c.canDecide ? (
                      <>
                        <Button variant="secondary" onClick={() => setDeciding({ c, decision: 'approve' })}>
                          Approve
                        </Button>{' '}
                        <Button variant="ghost" onClick={() => setDeciding({ c, decision: 'reject' })}>
                          Reject
                        </Button>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <FormDialog
        open={!!deciding}
        title={deciding?.decision === 'approve' ? 'Approve correction' : 'Reject correction'}
        intro={
          deciding ? (
            <p className="text-sm">
              {deciding.c.studentName}, {deciding.c.subjectCode} on {deciding.c.lectureDate}: {deciding.c.fromCode ?? 'Not marked'} → {deciding.c.toCode}
            </p>
          ) : null
        }
        fields={[{ name: 'note', label: 'Note (saved in the audit log)' }]}
        submitLabel={deciding?.decision === 'approve' ? 'Approve' : 'Reject'}
        submit={(v) =>
          deciding
            ? api('POST', `/attendance-corrections/${deciding.c.id}/decision`, {
                ifMatch: deciding.c.version,
                body: { decision: deciding.decision, note: v.note?.trim() || undefined },
              })
            : Promise.resolve()
        }
        onClose={() => setDeciding(null)}
        onDone={() => {
          setDeciding(null);
          list.reload();
        }}
      />
    </div>
  );
}
