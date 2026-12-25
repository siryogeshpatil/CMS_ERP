'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { feeText } from '@/components/exam-fees';

interface Revaluation {
  id: string;
  version: number;
  studentName: string;
  enrolmentNo: string;
  batchCode: string;
  periodSeq: number;
  subjectCode: string;
  subjectName: string;
  componentName: string;
  status: 'requested' | 'decided' | 'rejected' | 'withdrawn';
  reason: string | null;
  originalMarks: number;
  maxMarks: number;
  revaluedMarks: number | null;
  finalMarks: number | null;
  rule: string | null;
  note: string | null;
  requestedAt: string;
  decidedBy: string | null;
  enteredBy: string | null;
  enteredByMe: boolean;
  inResult: boolean;
  fee: { number: string; amount: number; balance: number; status: string; settled: boolean } | null;
}
const STATUS: Record<Revaluation['status'], ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  requested: ['warn', 'Waiting'],
  decided: ['good', 'Revalued'],
  rejected: ['bad', 'Turned down'],
  withdrawn: ['neutral', 'Withdrawn'],
};
const RULE: Record<string, string> = { higher_of: 'higher of the two', latest: 'revalued marks', average: 'average of the two' };
const when = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });

/** Students' revaluation requests: someone other than the original evaluator records the revalued marks. */
export default function RevaluationsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const [status, setStatus] = useState('requested');
  const list = useResource<{ data: Revaluation[] }>(institutionId ? `/revaluations?institutionId=${institutionId}${status ? `&status=${status}` : ''}` : null);
  const [open, setOpen] = useState<{ id: string; mode: 'decide' | 'reject'; marks: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = list.data?.data ?? [];
  const waitingForResult = rows.filter((r) => r.status === 'decided' && !r.inResult && r.finalMarks !== r.originalMarks).length;

  const submit = async (r: Revaluation) => {
    if (!open) return;
    setBusy(true);
    setError(null);
    try {
      if (open.mode === 'decide') {
        await api('POST', `/revaluations/${r.id}/decide`, {
          body: { revaluedMarks: Number(open.marks), ...(open.note.trim() ? { note: open.note.trim() } : {}) },
          ifMatch: r.version,
        });
      } else {
        await api('POST', `/revaluations/${r.id}/reject`, { body: { note: open.note.trim() }, ifMatch: r.version });
      }
      setOpen(null);
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Revaluations"
        description="Students ask for revaluation from the portal within the window their regulation allows. Someone other than the person who entered the marks records the revalued marks, and the regulation decides the final marks. Then revise the period's results to publish them."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {picker}
        <label className="text-sm">
          <span className="mb-1 block text-muted">Show</span>
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="requested">Waiting</option>
            <option value="decided">Revalued</option>
            <option value="rejected">Turned down</option>
            <option value="">All</option>
          </Select>
        </label>
      </div>
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {waitingForResult ? (
        <div className="mb-4">
          <Alert tone="warning">
            {waitingForResult} revaluation{waitingForResult === 1 ? '' : 's'} changed marks that are not in a published result yet. Revise the period&apos;s results under Results.
          </Alert>
        </div>
      ) : null}
      {institutionId && list.data && !rows.length ? <p className="text-sm text-muted">No revaluation requests.</p> : null}
      <ul aria-label="Revaluation requests" className="space-y-3">
        {rows.map((r) => (
          <li key={r.id} aria-label={`${r.studentName} ${r.subjectCode}`} className="rounded-lg border border-line bg-white p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-medium">
                  {r.studentName} · {r.enrolmentNo} · {r.batchCode}
                </p>
                <p className="text-muted">
                  Period {r.periodSeq} · {r.subjectCode} {r.subjectName} · {r.componentName} · asked {when(r.requestedAt)}
                </p>
              </div>
              <Badge tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Badge>
            </div>
            <p className="mt-2">
              Original marks: {r.originalMarks}/{r.maxMarks}
              {r.enteredBy ? ` (entered by ${r.enteredBy})` : ''}
              {r.status === 'decided'
                ? ` · revalued: ${r.revaluedMarks} · final: ${r.finalMarks} (${RULE[r.rule ?? ''] ?? r.rule})${r.decidedBy ? ` by ${r.decidedBy}` : ''}${
                    r.inResult ? ' · in the published result' : r.finalMarks !== r.originalMarks ? ' · result not revised yet' : ''
                  }`
                : ''}
            </p>
            {r.fee ? <p className={r.fee.settled || r.fee.status === 'cancelled' ? 'text-muted' : 'text-danger'}>{feeText(r.fee)}</p> : null}
            {r.reason ? <p className="text-muted">Student&apos;s reason: {r.reason}</p> : null}
            {r.note ? <p className="text-muted">Note: {r.note}</p> : null}
            {r.status === 'requested' && open?.id !== r.id ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {r.enteredByMe ? (
                  <p className="text-muted">You entered these marks, so someone else must revalue them.</p>
                ) : (
                  <Button onClick={() => setOpen({ id: r.id, mode: 'decide', marks: '', note: '' })}>Record revalued marks</Button>
                )}
                <Button variant="secondary" onClick={() => setOpen({ id: r.id, mode: 'reject', marks: '', note: '' })}>
                  Turn down
                </Button>
              </div>
            ) : null}
            {open?.id === r.id ? (
              <form
                className="mt-3 flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit(r);
                }}
              >
                {open.mode === 'decide' ? (
                  <Field label={`Revalued marks (out of ${r.maxMarks})`} required>
                    {(id) => (
                      <Input id={id} type="number" min={0} max={r.maxMarks} step="0.01" required value={open.marks} onChange={(e) => setOpen({ ...open, marks: e.target.value })} className="w-32" />
                    )}
                  </Field>
                ) : null}
                <Field label={open.mode === 'decide' ? 'Note (optional)' : 'Reason for turning it down'} required={open.mode === 'reject'}>
                  {(id) => (
                    <Input id={id} value={open.note} required={open.mode === 'reject'} minLength={open.mode === 'reject' ? 5 : undefined} maxLength={1000}
                      onChange={(e) => setOpen({ ...open, note: e.target.value })} className="w-72" />
                  )}
                </Field>
                <Button type="submit" busy={busy}>
                  {open.mode === 'decide' ? 'Save revaluation' : 'Turn down'}
                </Button>
                <Button variant="secondary" onClick={() => setOpen(null)}>
                  Cancel
                </Button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
