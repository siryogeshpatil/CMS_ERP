'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

interface Line {
  code: string;
  name: string;
  kind: 'earning' | 'deduction';
  amount: number;
  basis?: string;
}
interface Payslip {
  id: string;
  staffId: string;
  name: string;
  employeeCode: string;
  departmentName: string | null;
  daysInMonth: number;
  payableDays: number;
  lopDays: number;
  gross: number;
  deductions: number;
  net: number;
  lines: Line[];
}
interface Detail {
  id: string;
  version: number;
  institutionName: string;
  month: string;
  status: 'draft' | 'finalised' | 'cancelled';
  note: string | null;
  finalisedAt: string | null;
  finalisedBy: string | null;
  payslips: Payslip[];
  missing: { staffId: string; name: string; employeeCode: string }[];
  totals: { gross: number; deductions: number; net: number };
  canFinalise: boolean;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function PayrollRunPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Detail>(`/payroll/runs/${id}`);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = r.data;
  const act = async (path: string, ok: string, body?: unknown) => {
    setBusy(true);
    setMsg(null);
    try {
      await api('POST', `/payroll/runs/${id}/${path}`, { ifMatch: d.version, body });
      setMsg({ tone: 'success', text: ok });
      setConfirming(false);
      setCancelling(false);
      r.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const draft = d.status === 'draft';
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/payroll" className="text-brand hover:underline">
          Payroll
        </Link>
      </p>
      <PageHeader
        title={`Payroll for ${d.month}`}
        description={`${d.institutionName}${d.finalisedAt ? ` · finalised ${new Date(d.finalisedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} by ${d.finalisedBy}` : ''}`}
        actions={<Badge tone={d.status === 'finalised' ? 'good' : draft ? 'warn' : 'neutral'}>{d.status === 'finalised' ? 'Finalised' : draft ? 'Draft' : 'Cancelled'}</Badge>}
      />
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {d.note && d.status === 'cancelled' ? <Alert tone="info">Cancelled: {d.note}</Alert> : null}
      <section aria-label="Totals" className="flex flex-wrap items-center gap-6 rounded-lg border border-line bg-white p-4 text-sm">
        <span>{d.payslips.length} payslips</span>
        <span>Gross {inr(d.totals.gross)}</span>
        <span>Deductions {inr(d.totals.deductions)}</span>
        <span className="font-semibold">Net pay {inr(d.totals.net)}</span>
        <span className="ml-auto flex gap-3">
          <a className="text-brand underline" href={`/api/v1/payroll/runs/${id}/register?format=csv`}>
            Register (CSV)
          </a>
          <a className="text-brand underline" href={`/api/v1/payroll/runs/${id}/register?format=xlsx`}>
            Register (Excel)
          </a>
        </span>
      </section>
      {d.missing.length ? (
        <Alert tone="warning">No salary structure, so left out: {d.missing.map((m) => `${m.name} (${m.employeeCode})`).join(', ')}.</Alert>
      ) : null}
      {draft ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" busy={busy} onClick={() => act('recalculate', 'Worked out again from the structures and attendance.')}>
            Recalculate
          </Button>
          {d.canFinalise ? (
            confirming ? (
              <span className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-2 text-sm">
                Finalised payroll cannot change, and staff are told their payslips are ready.
                <Button variant="secondary" onClick={() => setConfirming(false)}>
                  Back
                </Button>
                <Button busy={busy} onClick={() => act('finalise', 'Finalised. Staff can download their payslips.')}>
                  Finalise and issue payslips
                </Button>
              </span>
            ) : (
              <Button onClick={() => setConfirming(true)}>Finalise</Button>
            )
          ) : null}
          {cancelling ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act('cancel', 'Cancelled.', { reason });
              }}
            >
              <Field label="Why cancel?" required>
                {(fid) => <Input id={fid} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Button type="submit" variant="secondary" busy={busy}>
                Cancel this payroll
              </Button>
            </form>
          ) : (
            <Button variant="secondary" onClick={() => setCancelling(true)}>
              Cancel…
            </Button>
          )}
        </div>
      ) : null}
      <section aria-label="Payslips" className="space-y-3">
        {d.payslips.map((p) => (
          <article key={p.id} aria-label={p.name} className="rounded-lg border border-line bg-white p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="font-semibold text-navy">
                  {p.name} <span className="font-normal text-muted">· {p.employeeCode}</span>
                </h2>
                <p className="text-muted">
                  {p.payableDays} paid of {p.daysInMonth} days{p.lopDays ? ` · ${p.lopDays} loss of pay` : ''}
                </p>
              </div>
              <a className="text-brand underline" href={`/api/v1/payroll/payslips/${p.id}/pdf`}>
                Payslip (PDF)
              </a>
            </div>
            <table className="mt-2 w-full">
              <tbody>
                {p.lines.map((l) => (
                  <tr key={l.code} className="border-t border-line">
                    <td className="py-1 pr-3">
                      {l.name}
                      {l.basis ? <span className="block text-xs text-muted">{l.basis}</span> : null}
                    </td>
                    <td className="py-1 pr-3 text-muted">{l.kind === 'earning' ? 'Earning' : 'Deduction'}</td>
                    <td className="py-1 text-right">{inr(l.amount)}</td>
                  </tr>
                ))}
                <tr className="border-t border-line font-semibold">
                  <td className="py-1" colSpan={2}>
                    Net pay (gross {inr(p.gross)} less {inr(p.deductions)})
                  </td>
                  <td className="py-1 text-right">{inr(p.net)}</td>
                </tr>
              </tbody>
            </table>
          </article>
        ))}
      </section>
    </div>
  );
}
