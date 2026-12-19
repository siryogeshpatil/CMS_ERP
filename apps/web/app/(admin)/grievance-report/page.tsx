'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceStatus, hoursLabel, StatusBadge } from '@/components/grievances';
import { Alert, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';
import { todayIn } from '@/lib/dates';

interface Measures {
  total: number;
  pending: number;
  overdue: number;
  resolved: number;
  rejected: number;
  withdrawn: number;
  withinSla: number;
  escalated: number;
  avgHoursToDecide: number | null;
  avgSatisfaction: number | null;
}
interface Report {
  summary: Measures;
  byCategory: (Measures & { id: string; name: string; slaHours: number })[];
  rows: {
    id: string;
    ref: string;
    categoryName: string;
    subject: string;
    status: GrievanceStatus;
    outcome: GrievanceStatus | null;
    createdAt: string;
    resolvedAt: string | null;
    escalationLevel: number;
    reopenCount: number;
    actionTaken: string | null;
    satisfaction: number | null;
  }[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function GrievanceReportPage() {
  const institutions = useResource<Page<{ id: string; name: string; timezone?: string }>>('/institutions?limit=200');
  const today = new Date();
  // An empty "to" means today in the institution's own time zone.
  const [f, setF] = useState({ institutionId: '', from: iso(new Date(today.getFullYear(), today.getMonth() - 2, 1)), to: '' });
  const insts = institutions.data?.data ?? [];
  const institutionId = f.institutionId || (insts.length === 1 ? insts[0].id : '');
  const to = f.to || todayIn(insts.find((i) => i.id === institutionId)?.timezone);
  const r = useResource<Report>(institutionId && f.from ? `/grievances/report${query({ institutionId, from: f.from, to })}` : null);
  const s = r.data?.summary;
  return (
    <div>
      <PageHeader title="Grievance report" description="Action taken on grievances raised in a period: outcomes, time to decide and SLA compliance. It never names who raised them." />
      <div className="mb-4 grid gap-4 md:grid-cols-3 print:hidden">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => setF({ ...f, institutionId: e.target.value })}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Raised from">{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
        <Field label="Raised to">{(id) => <Input id={id} type="date" value={to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? <p className="text-sm text-muted">Choose an institution.</p> : !s ? <p className="text-sm text-muted">Loading…</p> : (
        <>
          <section aria-label="Summary" className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ['Raised', s.total],
              ['Pending', s.pending],
              ['Overdue', s.overdue],
              ['Resolved', s.resolved],
              ['Not upheld', s.rejected],
              ['Withdrawn', s.withdrawn],
              ['Decided within SLA', s.withinSla],
              ['Escalated', s.escalated],
              ['Average hours to decide', s.avgHoursToDecide ?? '—'],
              ['Average satisfaction', s.avgSatisfaction ?? '—'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-xl font-semibold text-navy">{v}</p>
              </div>
            ))}
          </section>
          <h2 className="mb-2 font-semibold text-navy">By category</h2>
          <div className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="By category" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Category', 'SLA', 'Raised', 'Pending', 'Resolved', 'Not upheld', 'Within SLA', 'Escalated', 'Avg hours'].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.data!.byCategory.map((c) => (
                  <tr key={c.id}>
                    <td className="px-3 py-2 font-medium">{c.name}</td>
                    <td className="px-3 py-2">{hoursLabel(c.slaHours)}</td>
                    <td className="px-3 py-2">{c.total}</td>
                    <td className="px-3 py-2">{c.pending}</td>
                    <td className="px-3 py-2">{c.resolved}</td>
                    <td className="px-3 py-2">{c.rejected}</td>
                    <td className="px-3 py-2">{c.withinSla}</td>
                    <td className="px-3 py-2">{c.escalated}</td>
                    <td className="px-3 py-2">{c.avgHoursToDecide ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h2 className="mb-2 font-semibold text-navy">Action taken</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Action taken" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Reference', 'Category', 'Subject', 'Raised', 'Decided', 'Status', 'Action taken'].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.data!.rows.map((x) => (
                  <tr key={x.id} className="align-top">
                    <td className="px-3 py-2">
                      <Link href={`/grievances/${x.id}`} className="text-brand hover:underline">
                        {x.ref}
                      </Link>
                    </td>
                    <td className="px-3 py-2">{x.categoryName}</td>
                    <td className="px-3 py-2">{x.subject}</td>
                    <td className="px-3 py-2">{when(x.createdAt)}</td>
                    <td className="px-3 py-2">{x.resolvedAt ? when(x.resolvedAt) : '—'}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={x.status === 'closed' && x.outcome ? x.outcome : x.status} />
                      {x.escalationLevel ? <span className="ml-1 text-xs text-muted">escalated</span> : null}
                    </td>
                    <td className="px-3 py-2 whitespace-pre-line">{x.actionTaken ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
