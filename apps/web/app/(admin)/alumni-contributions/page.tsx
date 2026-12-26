'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type Contribution, CONTRIBUTION_KIND, CONTRIBUTION_STATUS, ReceiveDialog } from '@/components/alumni';
import { rupees } from '@/components/fees';
import { StatusBadge } from '@/components/placements';
import { ReceiptSettings } from '@/components/receipt-settings';
import { Alert, Button, EmptyState, Field, PageHeader, Select } from '@/components/ui';
import { api, query } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AlumniContributionsPage() {
  const { can } = useSession();
  const [status, setStatus] = useState('');
  const [receiving, setReceiving] = useState<Contribution | null>(null);
  const list = useResource<{ data: Contribution[] }>(`/alumni-contributions${query({ status: status || undefined })}`);
  const manage = can('alu.contribution.manage');
  return (
    <div>
      <PageHeader
        title="Alumni contributions"
        description="Money, things and time that alumni give. A contribution gets a receipt number when it is received, and is final from then on. To record a new one, open the alumnus's record."
      />
      <div className="mb-4 max-w-xs">
        <Field label="Status">
          {(id) => (
            <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(CONTRIBUTION_STATUS).map(([k, [, l]]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No contributions to show" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Alumnus</th>
                <th className="px-4 py-2">Purpose</th>
                <th className="px-4 py-2">Given</th>
                <th className="px-4 py-2">Receipt</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((c) => (
                <tr key={c.id} aria-label={`${c.alumniName}: ${c.purpose}`}>
                  <td className="px-4 py-2">
                    <Link className="text-brand underline" href={`/alumni-records/${c.alumniId}`}>
                      {c.alumniName}
                    </Link>
                    <p className="text-muted">Class of {c.graduationYear}</p>
                  </td>
                  <td className="px-4 py-2">
                    {c.purpose}
                    {c.startedOnline ? <p className="text-muted">Given online in the alumni portal</p> : c.pledgedBySelf ? <p className="text-muted">Pledged in the alumni portal</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    {CONTRIBUTION_KIND[c.kind]}: {c.amount !== null ? rupees(c.amount) : c.description}
                  </td>
                  <td className="px-4 py-2">
                    {c.receiptNo ?? '—'}
                    {c.status === 'received' ? (
                      <a className="block text-brand underline" href={`/api/v1/alumni-contributions/${c.id}/receipt`} download>
                        Download receipt
                      </a>
                    ) : null}
                    {c.receivedOn ? <p className="text-muted">{[c.receivedOn, c.paymentMode, c.paymentRef].filter(Boolean).join(' · ')}</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge map={CONTRIBUTION_STATUS} status={c.status} />
                    {c.cancelReason ? <p className="text-muted">{c.cancelReason}</p> : null}
                    {c.online?.status === 'paid' ? <p className="text-muted">Paid online</p> : null}
                    {c.online?.status === 'created' ? <p className="text-muted">Payment started online</p> : null}
                    {c.online?.status === 'review' ? <p className="text-danger">{c.online.note}</p> : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {manage && c.status === 'pledged' ? (
                      <div className="flex justify-end gap-2">
                        <Button onClick={() => setReceiving(c)}>Receive</Button>
                        <ConfirmAction
                          label="Cancel"
                          danger
                          title="Cancel this pledge"
                          message="Give a reason of at least 5 characters."
                          run={(reason) => api('POST', `/alumni-contributions/${c.id}/cancel`, { body: { reason }, ifMatch: c.version })}
                          onDone={list.reload}
                        />
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ReceiptSettings canEdit={manage} />
      <ReceiveDialog
        c={receiving}
        open={receiving !== null}
        onClose={() => setReceiving(null)}
        onDone={() => {
          setReceiving(null);
          list.reload();
        }}
      />
    </div>
  );
}
