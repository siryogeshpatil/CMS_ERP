'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InstitutionPicker, KIND_LABELS, RequestBadge, type RequestKind, type RequestStatus, useInstitution, when } from '@/components/privacy';
import { Alert, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';

export interface PrivacyRequest {
  id: string;
  version: number;
  kind: RequestKind;
  details: string;
  status: RequestStatus;
  dueAt: string;
  overdue: boolean;
  resolution: string | null;
  erased: string[];
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  subject: 'student' | 'staff' | 'applicant';
  studentName: string;
  enrolmentNo: string | null;
  employeeCode: string | null;
  applicationNo: string | null;
}

export default function PrivacyRequestsPage() {
  const [chosen, setChosen] = useState('');
  const [status, setStatus] = useState('open');
  const { list, institutionId } = useInstitution(chosen);
  const r = useResource<{ data: PrivacyRequest[] }>(institutionId ? `/privacy-requests${query({ institutionId, status })}` : null);
  return (
    <div>
      <PageHeader
        title="Privacy requests"
        description="Requests from students under the DPDP Act: a copy of their data, corrections, erasure, nominees and privacy grievances. Each is due by the date shown."
      />
      <div className="mb-4 grid gap-4 md:grid-cols-3">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              <option value="open">Open</option>
              <option value="completed">Completed</option>
              <option value="rejected">Declined</option>
            </Select>
          )}
        </Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data && !r.data.data.length ? <EmptyState title="No requests">Nothing matches these filters.</EmptyState> : null}
      {r.data?.data.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Privacy requests" className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                {['Student', 'Request', 'Received', 'Due', 'Status'].map((h) => (
                  <th key={h} className="px-4 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.data.data.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    {x.studentName}
                    <span className="block font-mono text-xs text-muted">{x.subject === 'staff' ? `Staff ${x.employeeCode}` : x.subject === 'applicant' ? `Applicant ${x.applicationNo}` : x.enrolmentNo}</span>
                  </td>
                  <td className="px-4 py-2">
                    <Link href={`/privacy-requests/${x.id}`} className="font-medium text-brand hover:underline">
                      {KIND_LABELS[x.kind]}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{when(x.createdAt)}</td>
                  <td className="px-4 py-2">{x.status === 'open' ? when(x.dueAt) : '—'}</td>
                  <td className="px-4 py-2">
                    <RequestBadge status={x.status} overdue={x.overdue} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
