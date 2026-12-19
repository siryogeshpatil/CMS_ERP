'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FUNDED, KIND, MODE, rupees } from '@/components/fees';
import { Alert, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';
import { todayIn } from '@/lib/dates';

interface Dues {
  invoices: number;
  billed: number;
  relief: number;
  netPaid: number;
  outstanding: number;
  overdue: number;
  overdueInvoices: number;
}
interface Report {
  summary: Dues;
  byBatch: (Dues & { id: string; code: string; name: string })[];
  relief: { kind: string; fundedBy: string; count: number; amount: number }[];
  collections: { mode: string; count: number; amount: number }[];
  collected: number;
  refunds: { count: number; amount: number };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function FeeReportPage() {
  const institutions = useResource<Page<{ id: string; name: string; timezone?: string }>>('/institutions?limit=200');
  const now = new Date();
  const [f, setF] = useState({ institutionId: '', from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: '' });
  const insts = institutions.data?.data ?? [];
  const institutionId = f.institutionId || (insts.length === 1 ? insts[0].id : '');
  // An empty "to" means today in the institution's own time zone.
  const to = f.to || todayIn(insts.find((i) => i.id === institutionId)?.timezone);
  const r = useResource<Report>(institutionId && f.from ? `/fees/report${query({ institutionId, from: f.from, to })}` : null);
  const d = r.data;
  return (
    <div>
      <PageHeader title="Fee report" description="Dues as of today across all issued invoices, and money collected and refunded in the chosen period." />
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
        <Field label="Collected from">{(id) => <Input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />}</Field>
        <Field label="Collected to">{(id) => <Input id={id} type="date" value={to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <section aria-label="Dues" className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              ['Billed', rupees(d.summary.billed)],
              ['Scholarships and discounts', rupees(d.summary.relief)],
              ['Paid (net of refunds)', rupees(d.summary.netPaid)],
              ['Outstanding', rupees(d.summary.outstanding)],
              ['Overdue', rupees(d.summary.overdue)],
              ['Overdue invoices', d.summary.overdueInvoices],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <p className="text-xs text-muted">{k}</p>
                <p className="text-lg font-semibold text-navy">{v}</p>
              </div>
            ))}
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-label="Collections">
              <h2 className="mb-2 font-semibold text-navy">Collected in the period: {rupees(d.collected)}</h2>
              <table className="w-full rounded-lg border border-line bg-white text-sm">
                <tbody className="divide-y divide-line">
                  {d.collections.map((c) => (
                    <tr key={c.mode}>
                      <td className="px-3 py-2">{MODE[c.mode]}</td>
                      <td className="px-3 py-2 text-right">{c.count}</td>
                      <td className="px-3 py-2 text-right">{rupees(c.amount)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td className="px-3 py-2">Refunds paid</td>
                    <td className="px-3 py-2 text-right">{d.refunds.count}</td>
                    <td className="px-3 py-2 text-right">−{rupees(d.refunds.amount)}</td>
                  </tr>
                </tbody>
              </table>
            </section>
            <section aria-label="Relief">
              <h2 className="mb-2 font-semibold text-navy">Scholarships, freeships and discounts</h2>
              <table className="w-full rounded-lg border border-line bg-white text-sm">
                <tbody className="divide-y divide-line">
                  {d.relief.map((x) => (
                    <tr key={`${x.kind}-${x.fundedBy}`}>
                      <td className="px-3 py-2">
                        {KIND[x.kind]} · {FUNDED[x.fundedBy]}
                      </td>
                      <td className="px-3 py-2 text-right">{x.count}</td>
                      <td className="px-3 py-2 text-right">{rupees(x.amount)}</td>
                    </tr>
                  ))}
                  {!d.relief.length ? (
                    <tr>
                      <td className="px-3 py-2 text-muted">None approved.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </section>
          </div>
          <h2 className="mb-2 mt-6 font-semibold text-navy">Dues by batch</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Dues by batch" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Batch', 'Invoices', 'Billed', 'Schemes', 'Paid', 'Outstanding', 'Overdue'].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.byBatch.map((b) => (
                  <tr key={b.id}>
                    <td className="px-3 py-2 font-medium">{b.code}</td>
                    <td className="px-3 py-2">{b.invoices}</td>
                    <td className="px-3 py-2">{rupees(b.billed)}</td>
                    <td className="px-3 py-2">{rupees(b.relief)}</td>
                    <td className="px-3 py-2">{rupees(b.netPaid)}</td>
                    <td className="px-3 py-2">{rupees(b.outstanding)}</td>
                    <td className="px-3 py-2">{rupees(b.overdue)}</td>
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
