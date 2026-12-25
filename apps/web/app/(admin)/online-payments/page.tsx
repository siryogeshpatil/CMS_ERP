'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, PageHeader, Select } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Online {
  id: string;
  invoiceNumber: string;
  enrolmentNo: string;
  studentName: string;
  amount: number;
  gateway: string;
  gatewayRef: string | null;
  status: 'created' | 'paid' | 'review' | 'failed' | 'expired' | 'cancelled';
  gatewayPaymentId: string | null;
  receiptNo: string | null;
  note: string | null;
  createdAt: string;
}
interface Settings {
  institutionId: string;
  version: number | null;
  concessionWorkflowId: string | null;
  onlinePayments: boolean;
  gateway: string | null;
}
const STATUS: Record<Online['status'], ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  created: ['neutral', 'Waiting'],
  paid: ['good', 'Paid'],
  review: ['warn', 'Needs the office'],
  failed: ['bad', 'Failed'],
  expired: ['neutral', 'Expired'],
  cancelled: ['neutral', 'Cancelled'],
};
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** Fees students paid online through the gateway, and the switch that lets them. */
export default function OnlinePaymentsPage() {
  const { can } = useSession();
  const { institutionId, picker } = useInstitutionChoice();
  const [status, setStatus] = useState('');
  const settings = useResource<Settings>(institutionId ? `/fee-settings?institutionId=${institutionId}` : null);
  const list = useResource<{ data: Online[] }>(institutionId ? `/online-payments?institutionId=${institutionId}${status ? `&status=${status}` : ''}` : null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const s = settings.data?.institutionId === institutionId ? settings.data : null;

  const toggle = async () => {
    if (!s) return;
    setError(null);
    setNotice(null);
    try {
      const r = await api<Settings>('PUT', '/fee-settings', {
        body: { institutionId, concessionWorkflowId: s.concessionWorkflowId, onlinePayments: !s.onlinePayments },
        ifMatch: s.version ?? undefined,
      });
      setNotice(r.onlinePayments ? 'Students can now pay fees online from the portal.' : 'Online payments are turned off.');
      settings.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const check = async (o: Online) => {
    setError(null);
    setNotice(null);
    try {
      const r = await post<Online>(`/online-payments/${o.id}/check`);
      setNotice(r.status === 'paid' ? `Paid: receipt ${r.receiptNo} issued.` : `The gateway says it is still ${r.status === 'created' ? 'waiting' : r.status}.`);
      list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Online payments"
        description="Fees students pay on the payment gateway's own page. A receipt is issued once the gateway confirms the payment; anything that no longer fits its invoice waits here for you."
      />
      {picker}
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {s ? (
        <section aria-label="Online payments setting" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-white p-4 text-sm">
          {s.gateway ? (
            <>
              <span>
                {s.onlinePayments ? 'Students can pay online' : 'Students cannot pay online yet'} (gateway: {s.gateway === 'dev' ? 'pretend gateway for testing' : s.gateway}).
              </span>
              {can('fin.config.manage') ? (
                <Button variant="secondary" onClick={() => void toggle()}>
                  {s.onlinePayments ? 'Turn off online payments' : 'Let students pay online'}
                </Button>
              ) : null}
            </>
          ) : (
            <span>No payment gateway is set up on this server. Whoever runs it adds the gateway&apos;s keys to the server settings first.</span>
          )}
        </section>
      ) : null}
      {institutionId ? (
        <div className="mb-3 max-w-xs">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Every status</option>
            {Object.entries(STATUS).map(([k, [, label]]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {list.data ? (
        list.data.data.length ? (
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Online payments" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Started', 'Student', 'Invoice', 'Amount', 'Status', 'Receipt', ''].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {list.data.data.map((o) => (
                  <tr key={o.id}>
                    <td className="px-3 py-2">{when(o.createdAt)}</td>
                    <td className="px-3 py-2">
                      {o.studentName} <span className="text-muted">({o.enrolmentNo})</span>
                    </td>
                    <td className="px-3 py-2">{o.invoiceNumber}</td>
                    <td className="px-3 py-2 tabular-nums">{rupees(o.amount)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={STATUS[o.status][0]}>{STATUS[o.status][1]}</Badge>
                      {o.note ? <span className="block text-xs text-muted">{o.note}</span> : null}
                      {o.gatewayPaymentId ? <span className="block text-xs text-muted">Gateway payment {o.gatewayPaymentId}</span> : null}
                    </td>
                    <td className="px-3 py-2">{o.receiptNo ?? ''}</td>
                    <td className="px-3 py-2">
                      {o.status === 'created' && o.gateway !== 'dev' && can('fin.payment.record') ? (
                        <button type="button" className="text-brand underline" onClick={() => void check(o)}>
                          Check with gateway
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted">No online payments yet.</p>
        )
      ) : null}
    </div>
  );
}
