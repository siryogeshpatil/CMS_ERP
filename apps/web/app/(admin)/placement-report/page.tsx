'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Field, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';

interface Report {
  institutionId: string;
  summary: { students: number; applied: number; placed: number; placedPct: number; acceptedOffers: number; highest: number | null; average: number | null; median: number | null };
  byBatch: { id: string; code: string; students: number; applied: number; placed: number; placedPct: number; highest: number | null; average: number | null; median: number | null }[];
  byEmployer: { id: string; name: string; drives: number; offers: number; accepted: number; highestCtc: number | null }[];
  internships: { total: number; ongoing: number; completed: number; dropped: number; averageStipend: number };
}

const money = (n: number | null) => (n === null ? '—' : rupees(Math.round(n)));

export default function PlacementReportPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const [batchId, setBatchId] = useState('');
  const batches = useResource<Page<{ id: string; code: string }>>(institutionId ? `/batches?institutionId=${institutionId}&limit=200` : null);
  const r = useResource<Report>(institutionId ? `/placements/report${query({ institutionId, batchId: batchId || undefined })}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  return (
    <div>
      <PageHeader title="Placement report" description="Students placed, pay offered and accepted, employers and internships. Figures count accepted placement offers; CTC is per year." />
      <div className="print:hidden">{picker}</div>
      {batches.data?.data.length ? (
        <div className="mb-4 max-w-xs print:hidden">
          <Field label="Batch">
            {(id) => (
              <Select id={id} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                <option value="">All batches</option>
                {batches.data!.data.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-6">
          <section aria-label="Summary" className="grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              ['Students', d.summary.students],
              ['Applied', d.summary.applied],
              ['Placed', `${d.summary.placed} (${d.summary.placedPct}%)`],
              ['Highest CTC', money(d.summary.highest)],
              ['Average CTC', money(d.summary.average)],
              ['Median CTC', money(d.summary.median)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-xl font-semibold">{v}</p>
              </div>
            ))}
          </section>
          <section aria-label="By batch" className="overflow-x-auto rounded-lg border border-line bg-white">
            <h2 className="px-4 pt-3 font-semibold text-navy">By batch</h2>
            <table className="w-full text-sm">
              <thead className="text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Batch</th>
                  <th className="px-4 py-2">Students</th>
                  <th className="px-4 py-2">Applied</th>
                  <th className="px-4 py-2">Placed</th>
                  <th className="px-4 py-2">Highest</th>
                  <th className="px-4 py-2">Average</th>
                  <th className="px-4 py-2">Median</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.byBatch.map((b) => (
                  <tr key={b.id} aria-label={b.code}>
                    <td className="px-4 py-2">{b.code}</td>
                    <td className="px-4 py-2">{b.students}</td>
                    <td className="px-4 py-2">{b.applied}</td>
                    <td className="px-4 py-2">
                      {b.placed} ({b.placedPct}%)
                    </td>
                    <td className="px-4 py-2">{money(b.highest)}</td>
                    <td className="px-4 py-2">{money(b.average)}</td>
                    <td className="px-4 py-2">{money(b.median)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-label="By employer" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">By employer</h2>
              {d.byEmployer.length ? (
                <table className="w-full">
                  <thead className="text-left text-muted">
                    <tr>
                      <th className="py-1">Employer</th>
                      <th className="py-1">Drives</th>
                      <th className="py-1">Offers</th>
                      <th className="py-1">Accepted</th>
                      <th className="py-1">Highest CTC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.byEmployer.map((m) => (
                      <tr key={m.id} aria-label={m.name}>
                        <td className="py-1">{m.name}</td>
                        <td className="py-1">{m.drives}</td>
                        <td className="py-1">{m.offers}</td>
                        <td className="py-1">{m.accepted}</td>
                        <td className="py-1">{money(m.highestCtc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-muted">No published drives yet.</p>
              )}
            </section>
            <section aria-label="Internships" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Internships</h2>
              <p>
                {d.internships.total} in all: {d.internships.ongoing} ongoing, {d.internships.completed} completed, {d.internships.dropped} dropped.
              </p>
              {d.internships.averageStipend ? <p className="mt-1">Average paid stipend {money(d.internships.averageStipend)} a month.</p> : null}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
