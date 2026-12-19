'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { COPY_STATUS, FINE_KIND, useInstitutionChoice } from '@/components/library';
import { Alert, Field, Input, PageHeader } from '@/components/ui';
import { query } from '@/lib/api';
import { todayIn } from '@/lib/dates';

interface Report {
  catalogue: { printTitles: number; digitalResources: number; copies: Record<string, number> };
  circulation: { issued: number; returned: number; lost: number; onLoanNow: number; overdueNow: number; openReservations: number };
  byBorrower: { borrowerKind: string; issued: number }[];
  topTitles: { id: string; title: string; issued: number }[];
  fines: { kind: string; raised: number; collected: number; waived: number; outstanding: number }[];
  overdue: { id: string; title: string; accessionNo: string; borrowerName: string; borrowerCode: string; dueOn: string }[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function LibraryReportPage() {
  const { institutionId, timezone, picker } = useInstitutionChoice();
  const now = new Date();
  const [f, setF] = useState({ from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: '' });
  // An empty "to" means today in the institution's own time zone.
  const to = f.to || todayIn(timezone);
  const r = useResource<Report>(institutionId && f.from ? `/library/report${query({ institutionId, from: f.from, to })}` : null);
  const d = r.data;
  return (
    <div>
      <PageHeader title="Library report" description="The collection today, what was issued and returned in the period, fines, and what is overdue now." />
      <div className="print:hidden">{picker}</div>
      <div className="mb-4 grid max-w-md grid-cols-2 gap-3 print:hidden">
        <Field label="From">{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
        <Field label="To">{(id) => <Input id={id} type="date" value={to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-6">
          <section aria-label="Circulation" className="grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              ['Issued', d.circulation.issued],
              ['Returned', d.circulation.returned],
              ['Lost', d.circulation.lost],
              ['On loan now', d.circulation.onLoanNow],
              ['Overdue now', d.circulation.overdueNow],
              ['Reservations open', d.circulation.openReservations],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-xl font-semibold">{v}</p>
              </div>
            ))}
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-label="Collection" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Collection</h2>
              <p>
                {d.catalogue.printTitles} titles in print, {d.catalogue.digitalResources} digital resources
              </p>
              <ul className="mt-2">
                {Object.entries(d.catalogue.copies).map(([s, n]) => (
                  <li key={s}>
                    {COPY_STATUS[s]?.[1] ?? s}: {n}
                  </li>
                ))}
              </ul>
              {d.byBorrower.length ? (
                <p className="mt-2 text-muted">Issued in the period: {d.byBorrower.map((b) => `${b.issued} to ${b.borrowerKind}s`).join(', ')}</p>
              ) : null}
            </section>
            <section aria-label="Fines" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Fines</h2>
              {!d.fines.length ? (
                <p className="text-muted">No fines.</p>
              ) : (
                <table className="w-full">
                  <thead className="text-left text-muted">
                    <tr>
                      <th className="py-1">Kind</th>
                      <th className="py-1 text-right">Charged</th>
                      <th className="py-1 text-right">Collected</th>
                      <th className="py-1 text-right">Waived</th>
                      <th className="py-1 text-right">Unpaid now</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.fines.map((x) => (
                      <tr key={x.kind} aria-label={FINE_KIND[x.kind]}>
                        <td className="py-1">{FINE_KIND[x.kind]}</td>
                        <td className="py-1 text-right">{rupees(x.raised)}</td>
                        <td className="py-1 text-right">{rupees(x.collected)}</td>
                        <td className="py-1 text-right">{rupees(x.waived)}</td>
                        <td className="py-1 text-right">{rupees(x.outstanding)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>
          {d.topTitles.length ? (
            <section aria-label="Most borrowed" className="rounded-lg border border-line bg-white p-4 text-sm">
              <h2 className="mb-2 font-semibold text-navy">Most borrowed in the period</h2>
              <ol className="list-inside list-decimal">
                {d.topTitles.map((t) => (
                  <li key={t.id}>
                    {t.title} ({t.issued})
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          <section aria-label="Overdue now" className="overflow-x-auto rounded-lg border border-line bg-white">
            <h2 className="px-4 pt-3 font-semibold text-navy">Overdue now</h2>
            {!d.overdue.length ? (
              <p className="px-4 py-3 text-sm text-muted">Nothing is overdue.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr>
                    <th className="px-4 py-2">Item</th>
                    <th className="px-4 py-2">Borrower</th>
                    <th className="px-4 py-2">Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.overdue.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-2">
                        {o.title} <span className="text-muted">({o.accessionNo})</span>
                      </td>
                      <td className="px-4 py-2">
                        {o.borrowerName} <span className="text-muted">{o.borrowerCode}</span>
                      </td>
                      <td className="px-4 py-2">{o.dueOn}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
