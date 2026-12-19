'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { CATEGORY, DEV_KIND, EMPLOYMENT, RESEARCH_KIND } from '@/components/hr';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Field, Input, PageHeader } from '@/components/ui';
import { query } from '@/lib/api';

interface Report {
  institutionId: string;
  fromYear: number;
  toYear: number;
  leaveYear: number;
  staff: { category: string; employment: string; n: number }[];
  teaching: { total: number; doctorates: number; eligibilityTests: number; permanent: number; averageExperienceYears: number };
  byDesignation: { designation: string; n: number }[];
  research: { year: number; kind: string; n: number; scopus: number; webOfScience: number; ugcCare: number; amount: number }[];
  development: { year: number; kind: string; n: number; staff: number; days: number }[];
  leave: { code: string; name: string; requests: number; days: number }[];
}

/** Staff figures for the institution and for accreditation: qualifications, research and programmes (verified entries only). */
export default function HrReportPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const y = new Date().getFullYear();
  const [f, setF] = useState({ fromYear: String(y - 4), toYear: String(y) });
  const r = useResource<Report>(institutionId ? `/hr/report${query({ institutionId, fromYear: f.fromYear, toYear: f.toYear })}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  return (
    <div>
      <PageHeader title="HR report" description="Staff strength, qualifications, research and development programmes (verified entries only), and leave taken this leave year." />
      <div className="print:hidden">{picker}</div>
      <div className="mb-4 grid max-w-xs grid-cols-2 gap-3 print:hidden">
        <Field label="From year">{(id) => <Input id={id} type="number" min={1950} max={2100} value={f.fromYear} onChange={(e) => setF({ ...f, fromYear: e.target.value })} />}</Field>
        <Field label="To year">{(id) => <Input id={id} type="number" min={1950} max={2100} value={f.toYear} onChange={(e) => setF({ ...f, toYear: e.target.value })} />}</Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-6">
          <section aria-label="Teaching staff" className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ['Teaching staff', d.teaching.total],
              ['Permanent', d.teaching.permanent],
              ['With a doctorate', d.teaching.doctorates],
              ['With NET / SET', d.teaching.eligibilityTests],
              ['Average experience (years)', d.teaching.averageExperienceYears],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-xl font-semibold">{v}</p>
              </div>
            ))}
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Table
              label="Staff by employment"
              head={['Category', 'Employment', 'Staff']}
              rows={d.staff.map((s) => [CATEGORY[s.category], EMPLOYMENT[s.employment], s.n])}
            />
            <Table label="Staff by designation" head={['Designation', 'Staff']} rows={d.byDesignation.map((s) => [s.designation, s.n])} />
            <Table
              label="Research"
              head={['Year', 'Kind', 'Entries', 'Scopus', 'Web of Science', 'UGC-CARE', 'Funding']}
              rows={d.research.map((x) => [x.year, RESEARCH_KIND[x.kind], x.n, x.scopus, x.webOfScience, x.ugcCare, x.amount ? rupees(x.amount) : '—'])}
            />
            <Table
              label="Development programmes"
              head={['Year', 'Kind', 'Programmes', 'Staff', 'Days']}
              rows={d.development.map((x) => [x.year, DEV_KIND[x.kind], x.n, x.staff, x.days])}
            />
            <Table label={`Leave taken in ${d.leaveYear}`} head={['Leave', 'Requests', 'Days']} rows={d.leave.map((x) => [`${x.name} (${x.code})`, x.requests, x.days])} />
          </div>
        </div>
      )}
    </div>
  );
}

function Table({ label, head, rows }: { label: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <section aria-label={label} className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-2 font-semibold text-navy">{label}</h2>
      {rows.length ? (
        <table className="w-full">
          <thead className="text-left text-muted">
            <tr>
              {head.map((h) => (
                <th key={h} className="py-1">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j} className="py-1">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-muted">Nothing recorded.</p>
      )}
    </section>
  );
}
