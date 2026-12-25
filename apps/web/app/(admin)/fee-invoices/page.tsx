'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InvoiceBadge, rupees } from '@/components/fees';
import { Alert, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, query } from '@/lib/api';

interface InvoiceRow {
  id: string;
  overdue: boolean;
  number: string;
  enrolmentNo: string;
  studentName: string;
  batchCode: string;
  categoryCode: string | null;
  title: string;
  dueDate: string;
  status: string;
  total: number;
  concession: number;
  paid: number;
  refunded: number;
  balance: number;
}

export default function FeeInvoicesPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <Invoices />
    </Suspense>
  );
}

function Invoices() {
  const params = useSearchParams();
  const [f, setF] = useState({ status: '', batchId: '', q: '', structureId: params.get('structureId') ?? '' });
  const batches = useResource<Page<{ id: string; code: string }>>('/batches?limit=200');
  const list = useResource<{ data: InvoiceRow[] }>(
    `/fee-invoices${query({ status: f.status || undefined, batchId: f.batchId || undefined, q: f.q.trim() || undefined, structureId: f.structureId || undefined })}`,
  );
  const rows = list.data?.data ?? [];
  const sum = (k: keyof InvoiceRow) => rows.reduce((t, r) => t + (r.status === 'cancelled' && k !== 'paid' && k !== 'refunded' ? 0 : Number(r[k])), 0);
  return (
    <div>
      <PageHeader title="Invoices" description="Each student's fees, what has been paid, schemes applied and what is still due. Open one to record a payment." />
      <div className="mb-4 grid gap-4 md:grid-cols-3">
        <Field label="Search">{(id) => <Input id={id} placeholder="Name, enrolment or invoice number" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />}</Field>
        <Field label="Status">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="">All</option>
              <option value="due">Due</option>
              <option value="overdue">Overdue</option>
              <option value="paid">Paid</option>
              <option value="credit">In credit (refund due)</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          )}
        </Field>
        <Field label="Batch">
          {(id) => (
            <Select id={id} value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
              <option value="">All</option>
              {batches.data?.data.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {f.structureId ? (
        <p className="mb-2 text-sm text-muted">
          Showing one fee structure.{' '}
          <button className="text-brand underline" onClick={() => setF({ ...f, structureId: '' })}>
            Show all
          </button>
        </p>
      ) : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !rows.length ? (
        <EmptyState title="No invoices match" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Invoices" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                {['Invoice', 'Student', 'Fees', 'Due', 'Billed', 'Schemes', 'Paid', 'Balance', ''].map((h) => (
                  <th key={h} className="px-3 py-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} aria-label={`${r.studentName} ${r.number}`}>
                  <td className="px-3 py-2">
                    <Link href={`/fee-invoices/${r.id}`} className="text-brand hover:underline">
                      {r.number}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    {r.studentName}
                    <p className="text-muted">
                      {r.enrolmentNo} · {r.batchCode}
                      {r.categoryCode ? ` · ${r.categoryCode}` : ''}
                    </p>
                  </td>
                  <td className="px-3 py-2">{r.title}</td>
                  <td className="px-3 py-2">{r.dueDate}</td>
                  <td className="px-3 py-2 text-right">{rupees(r.total)}</td>
                  <td className="px-3 py-2 text-right">{rupees(r.concession)}</td>
                  <td className="px-3 py-2 text-right">{rupees(r.paid - r.refunded)}</td>
                  <td className="px-3 py-2 text-right font-medium">{rupees(r.balance)}</td>
                  <td className="px-3 py-2">
                    <InvoiceBadge status={r.status} balance={r.balance} dueDate={r.dueDate} overdue={r.overdue} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-surface font-medium">
              <tr>
                <td className="px-3 py-2" colSpan={4}>
                  {rows.length} invoice{rows.length === 1 ? '' : 's'}
                </td>
                <td className="px-3 py-2 text-right">{rupees(sum('total'))}</td>
                <td className="px-3 py-2 text-right">{rupees(sum('concession'))}</td>
                <td className="px-3 py-2 text-right">{rupees(sum('paid') - sum('refunded'))}</td>
                <td className="px-3 py-2 text-right">{rupees(sum('balance'))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
