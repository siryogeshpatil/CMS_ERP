'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { ClaimBadge, type ClaimTotals, DecisionBadge, rupees } from '@/components/fee-claims';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

interface Line {
  id: string;
  version: number;
  concessionId: string;
  amount: number;
  decision: string;
  sanctioned: number | null;
  reason: string | null;
  decidedOn: string | null;
  concessionReference: string | null;
  invoiceNo: string;
  enrolmentNo: string;
  name: string;
  batch: string;
  /** What the government did not reimburse. */
  shortfall: number;
  recovery: { id: string; number: string; status: string; dueDate: string; amount: number; balance: number } | null;
}
interface Claim extends ClaimTotals {
  id: string;
  version: number;
  claimNo: string;
  status: 'draft' | 'submitted' | 'closed';
  reference: string | null;
  submittedOn: string | null;
  note: string;
  schemeCode: string;
  schemeName: string;
  yearLabel: string;
  lines: Line[];
  receipts: { id: string; version: number; receivedOn: string; amount: number; reference: string; note: string; cancelReason: string | null; recordedBy: string | null }[];
  candidates: { concessionId: string; amount: number; invoiceNo: string; enrolmentNo: string; name: string; batch: string; rejectedBefore: number }[];
  canManage: boolean;
  canRecover: boolean;
  feeHeads: { id: string; code: string; name: string }[];
}

type Dialog = { kind: 'submit' } | { kind: 'receipt' } | { kind: 'sanction'; line: Line } | { kind: 'reject'; line: Line } | { kind: 'recover'; line: Line } | null;
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA');
const today = () => new Date().toLocaleDateString('en-CA');

export default function FeeClaimPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Claim>(`/fee-claims/${id}`);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (r.error) return <Alert>{r.error.status === 404 ? 'This claim does not exist or is outside your access.' : errorText(r.error)}</Alert>;
  const c = r.data;
  if (!c) return <p className="text-sm text-muted">Loading…</p>;
  const manage = c.canManage;
  const done = () => {
    setDialog(null);
    r.reload();
  };
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/fee-claims" className="text-brand hover:underline">
          Government reimbursements
        </Link>
      </p>
      <PageHeader
        title={`Claim ${c.claimNo}`}
        description={`${c.schemeCode} · ${c.schemeName} · ${c.yearLabel}${c.reference ? ` · submitted ${c.submittedOn} as ${c.reference}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ClaimBadge status={c.status} />
            {manage && c.status === 'draft' ? (
              <>
                <Button disabled={!c.lines.length} onClick={() => setDialog({ kind: 'submit' })}>
                  Submit to the government
                </Button>
                <ConfirmAction
                  label="Delete claim"
                  title="Delete this draft claim"
                  danger
                  message="The concessions go back to the list still to claim."
                  run={() => api('DELETE', `/fee-claims/${c.id}`, { ifMatch: c.version })}
                  onDone={() => router.push('/fee-claims')}
                />
              </>
            ) : null}
            {manage && c.status === 'submitted' ? (
              <>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'receipt' })}>
                  Record money received
                </Button>
                <Button variant="secondary" disabled={c.pending > 0} onClick={() => void act(() => api('POST', `/fee-claims/${c.id}/close`, { ifMatch: c.version }))}>
                  Close claim
                </Button>
              </>
            ) : null}
            {manage && c.status === 'closed' ? (
              <Button variant="secondary" onClick={() => void act(() => api('POST', `/fee-claims/${c.id}/reopen`, { ifMatch: c.version }))}>
                Reopen
              </Button>
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      <section aria-label="Totals" className="mb-4 grid gap-3 sm:grid-cols-5">
        {[
          ['Claimed', c.claimed, `${c.students} students`],
          ['Sanctioned', c.sanctioned, c.pending ? `${c.pending} awaiting decision` : 'all decided'],
          ['Turned down', c.rejected, ''],
          ['Received', c.received, ''],
          ['Outstanding', c.outstanding, 'sanctioned, not yet received'],
        ].map(([label, value, note]) => (
          <div key={label as string} className="rounded-lg border border-line bg-white px-4 py-3">
            <p className="text-sm text-muted">{label}</p>
            <p className={`text-lg font-semibold ${label === 'Outstanding' && (value as number) > 0 ? 'text-danger' : 'text-navy'}`}>{rupees(value as number)}</p>
            {note ? <p className="text-xs text-muted">{note}</p> : null}
          </div>
        ))}
      </section>

      <section aria-label="Students in the claim" className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-navy">Students in the claim</h2>
          {manage && c.status === 'submitted' && c.pending > 0 ? (
            <ConfirmAction
              label="Sanction the rest in full"
              title="Sanction every student still awaiting a decision"
              message={`The ${c.pending} students awaiting a decision are recorded as sanctioned in full today, as on a government order that passes the whole claim.`}
              run={() => api('POST', `/fee-claims/${c.id}/sanction-rest`, { body: { decidedOn: today() } })}
              onDone={r.reload}
            />
          ) : null}
        </div>
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Student</th>
                <th className="px-4 py-2">Invoice</th>
                <th className="px-4 py-2">Claimed</th>
                <th className="px-4 py-2">Decision</th>
                <th className="px-4 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {c.lines.map((l) => (
                <tr key={l.id} aria-label={l.name}>
                  <td className="px-4 py-2">
                    <p className="font-medium">{l.name}</p>
                    <p className="text-muted">
                      {l.enrolmentNo} · {l.batch}
                      {l.concessionReference ? ` · ${l.concessionReference}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">{l.invoiceNo}</td>
                  <td className="px-4 py-2">{rupees(l.amount)}</td>
                  <td className="px-4 py-2">
                    <DecisionBadge decision={l.decision} />
                    {l.decision === 'sanctioned' ? <span> {rupees(l.sanctioned)}</span> : null}
                    {l.reason ? <p className="text-muted">{l.reason}</p> : null}
                    {l.recovery && l.recovery.status === 'issued' ? (
                      <p className="text-muted">
                        Recovering {rupees(l.recovery.amount)} from the student on{' '}
                        <Link href={`/fee-invoices/${l.recovery.id}`} className="text-brand hover:underline">
                          {l.recovery.number}
                        </Link>
                        {l.recovery.balance <= 0 ? ' · paid' : ` · ${rupees(l.recovery.balance)} due by ${l.recovery.dueDate}`}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {manage && c.status === 'draft' ? (
                      <Button variant="ghost" onClick={() => void act(() => api('DELETE', `/fee-claim-lines/${l.id}`, { ifMatch: l.version }))}>
                        Remove
                      </Button>
                    ) : null}
                    {manage && c.status === 'submitted' ? (
                      <span className="flex flex-wrap justify-end gap-1">
                        <Button variant="ghost" onClick={() => setDialog({ kind: 'sanction', line: l })}>
                          {l.decision === 'pending' ? 'Sanctioned' : 'Change'}
                        </Button>
                        {l.decision !== 'rejected' ? (
                          <Button variant="ghost" onClick={() => setDialog({ kind: 'reject', line: l })}>
                            Turned down
                          </Button>
                        ) : null}
                      </span>
                    ) : null}
                    {c.canRecover && l.decision !== 'pending' && l.shortfall > 0 && l.recovery?.status !== 'issued' ? (
                      <Button variant="ghost" onClick={() => setDialog({ kind: 'recover', line: l })}>
                        Recover from student
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!c.lines.length ? (
                <tr>
                  <td colSpan={5} className="px-4 py-3 text-muted">
                    No students in the claim yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {manage && c.status === 'draft' && c.candidates.length ? (
        <section aria-label="Not yet claimed" className="mb-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-navy">Not yet claimed</h2>
            <Button variant="secondary" onClick={() => void act(() => api('POST', `/fee-claims/${c.id}/lines`, { body: { concessionIds: c.candidates.map((k) => k.concessionId) } }))}>
              Add all
            </Button>
          </div>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {c.candidates.map((k) => (
              <li key={k.concessionId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <span>
                  {k.name} · {k.enrolmentNo} · {rupees(k.amount)}
                  {k.rejectedBefore ? <span className="text-muted"> (turned down before)</span> : null}
                </span>
                <Button variant="ghost" onClick={() => void act(() => api('POST', `/fee-claims/${c.id}/lines`, { body: { concessionIds: [k.concessionId] } }))}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {c.status !== 'draft' ? (
        <section aria-label="Money received">
          <h2 className="mb-2 text-lg font-semibold text-navy">Money received</h2>
          {c.receipts.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
              {c.receipts.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span className={x.cancelReason ? 'text-muted line-through' : ''}>
                    {x.receivedOn} · {rupees(x.amount)} · {x.reference}
                    {x.note ? ` · ${x.note}` : ''}
                  </span>
                  {x.cancelReason ? (
                    <span className="text-muted">Cancelled: {x.cancelReason}</span>
                  ) : manage && c.status === 'submitted' ? (
                    <ConfirmAction
                      label="Cancel"
                      title="Cancel this receipt"
                      danger
                      message="It stops counting as received. Record it again if it was entered wrongly."
                      run={(reason) => api('POST', `/fee-claim-receipts/${x.id}/cancel`, { ifMatch: x.version, body: { reason } })}
                      onDone={r.reload}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing received yet.</p>
          )}
        </section>
      ) : null}

      <FormDialog
        open={dialog?.kind === 'submit'}
        title="Submit to the government"
        initial={{ submittedOn: today() }}
        fields={[
          { name: 'reference', label: 'Portal reference', required: true, hint: 'The batch, application or bill number the portal gave' },
          { name: 'submittedOn', label: 'Submitted on', type: 'date', required: true },
        ]}
        submit={(v) => api('POST', `/fee-claims/${c.id}/submit`, { ifMatch: c.version, body: { reference: v.reference?.trim(), submittedOn: v.submittedOn } })}
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'receipt'}
        title="Record money received"
        initial={{ receivedOn: today(), amount: String(c.outstanding) }}
        fields={[
          { name: 'receivedOn', label: 'Received on', type: 'date', required: true },
          { name: 'amount', label: 'Amount (₹)', type: 'number', required: true },
          { name: 'reference', label: 'Bank reference (UTR)', required: true },
          { name: 'note', label: 'Note' },
        ]}
        submit={(v) => api('POST', `/fee-claims/${c.id}/receipts`, { body: { receivedOn: v.receivedOn, amount: Number(v.amount), reference: v.reference?.trim(), note: (v.note ?? '').trim() } })}
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'sanction'}
        title={dialog?.kind === 'sanction' ? `Sanctioned for ${dialog.line.name}` : ''}
        initial={dialog?.kind === 'sanction' ? { amount: String(dialog.line.sanctioned ?? dialog.line.amount), decidedOn: dialog.line.decidedOn ?? today() } : {}}
        fields={[
          { name: 'amount', label: 'Amount sanctioned (₹)', type: 'number', required: true },
          { name: 'decidedOn', label: 'Sanctioned on', type: 'date', required: true },
        ]}
        submit={(v) =>
          dialog?.kind === 'sanction'
            ? api('POST', `/fee-claim-lines/${dialog.line.id}/decision`, { ifMatch: dialog.line.version, body: { decision: 'sanctioned', amount: Number(v.amount), decidedOn: v.decidedOn } })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'reject'}
        title={dialog?.kind === 'reject' ? `Turned down for ${dialog.line.name}` : ''}
        initial={{ decidedOn: today() }}
        fields={[
          { name: 'reason', label: "The government's reason", required: true },
          { name: 'decidedOn', label: 'Decided on', type: 'date', required: true },
        ]}
        submit={(v) =>
          dialog?.kind === 'reject'
            ? api('POST', `/fee-claim-lines/${dialog.line.id}/decision`, { ifMatch: dialog.line.version, body: { decision: 'rejected', reason: v.reason?.trim(), decidedOn: v.decidedOn } })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
      <FormDialog
        open={dialog?.kind === 'recover'}
        title={dialog?.kind === 'recover' ? `Recover ${rupees(dialog.line.shortfall)} from ${dialog.line.name}` : ''}
        initial={{ headId: c.feeHeads[0]?.id ?? '', dueDate: inDays(15) }}
        fields={[
          { name: 'headId', label: 'Fee head', type: 'select', required: true, options: c.feeHeads.map((h) => ({ value: h.id, label: `${h.code} · ${h.name}` })) },
          { name: 'dueDate', label: 'Due by', type: 'date', required: true },
          { name: 'note', label: 'Note to the student', hint: 'Sent with the invoice, such as how to pay' },
        ]}
        submit={(v) =>
          dialog?.kind === 'recover'
            ? api('POST', `/fee-claim-lines/${dialog.line.id}/recover`, { body: { headId: v.headId, dueDate: v.dueDate, note: (v.note ?? '').trim() } })
            : Promise.resolve()
        }
        onClose={() => setDialog(null)}
        onDone={done}
      />
    </div>
  );
}
