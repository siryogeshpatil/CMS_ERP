'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { query } from '@/lib/api';

interface LoanRow {
  id: string;
  title: string;
  accessionNo: string;
  borrowerKind: string;
  borrowerName: string;
  borrowerCode: string;
  status: string;
  issuedAt: string;
  dueOn: string;
  renewals: number;
  closedAt: string | null;
  overdue: boolean;
}

export default function LibraryLoansPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <Loans />
    </Suspense>
  );
}

function Loans() {
  const params = useSearchParams();
  const [f, setF] = useState({ status: params.get('status') ?? 'on_loan', q: '' });
  const list = useResource<{ data: LoanRow[] }>(`/library-loans${query({ status: f.status, q: f.q.trim().length >= 2 ? f.q.trim() : undefined })}`);
  return (
    <div>
      <PageHeader title="Loans" description="Everything on loan, overdue, returned or lost." />
      <div className="mb-4 grid max-w-2xl grid-cols-2 gap-3">
        <Field label="Show">
          {(id) => (
            <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="on_loan">On loan</option>
              <option value="overdue">Overdue</option>
              <option value="returned">Returned</option>
              <option value="lost">Lost</option>
            </Select>
          )}
        </Field>
        <Field label="Search" hint="Title, accession no., borrower">
          {(id) => <Input id={id} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No loans to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Item</th>
                <th className="px-4 py-2">Borrower</th>
                <th className="px-4 py-2">Issued</th>
                <th className="px-4 py-2">Due</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((l) => (
                <tr key={l.id} aria-label={`${l.title} ${l.borrowerName}`}>
                  <td className="px-4 py-2">
                    <p className="font-medium">{l.title}</p>
                    <p className="text-muted">{l.accessionNo}</p>
                  </td>
                  <td className="px-4 py-2">
                    {l.borrowerName}
                    <p className="text-muted">
                      {l.borrowerKind === 'staff' ? 'Staff' : 'Student'} · {l.borrowerCode}
                    </p>
                  </td>
                  <td className="px-4 py-2">{new Date(l.issuedAt).toLocaleDateString('en-IN')}</td>
                  <td className="px-4 py-2">
                    {l.dueOn}
                    {l.renewals ? <p className="text-muted">renewed {l.renewals}×</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    {l.status === 'on_loan' ? (
                      l.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone="warn">On loan</Badge>
                    ) : l.status === 'lost' ? (
                      <Badge tone="bad">Lost</Badge>
                    ) : (
                      <Badge tone="good">Returned</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
