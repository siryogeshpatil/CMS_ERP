'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FUNDED, InvoiceBadge, KIND, MODE, rupees } from '@/components/fees';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, get, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Request {
  id: string;
  version: number;
  amount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedBy: string;
  decidedBy: string | null;
  decisionNote: string | null;
}
interface Invoice {
  id: string;
  version: number;
  groupId: string;
  institutionId: string;
  number: string;
  studentName: string;
  enrolmentNo: string;
  batchCode: string;
  categoryCode: string | null;
  title: string;
  academicYear: string;
  issuedOn: string;
  dueDate: string;
  status: string;
  total: number;
  concession: number;
  paid: number;
  refunded: number;
  balance: number;
  lateFee: number;
  overdue: boolean;
  overdueAmount: number;
  cancelReason: string | null;
  instalments: { seq: number; dueDate: string; amount: number; state: 'paid' | 'due' | 'overdue'; outstanding: number }[];
  lateFees: { id: string; seq: number; dueDate: string; basis: string; daysLate: number; amount: number; status: 'charged' | 'waived'; waiveReason: string | null; waivedBy: string | null }[];
  lines: { headId: string; head: string; refundable: boolean; amount: number }[];
  payments: { id: string; receiptNo: string; amount: number; mode: string; reference: string | null; paidOn: string; status: string; cancelReason: string | null; receivedBy: string | null }[];
  concessions: (Request & { schemeName: string; kind: string; fundedBy: string; reference: string | null })[];
  refunds: (Request & { refundNo: string | null; mode: string | null; reference: string | null })[];
}

type Mode = 'pay' | 'scheme' | 'refund' | 'cancel' | null;
const today = () => new Date().toISOString().slice(0, 10);
const DECISION: Record<string, ['warn' | 'good' | 'bad', string]> = { pending: ['warn', 'Waiting for approval'], approved: ['good', 'Approved'], rejected: ['bad', 'Rejected'] };

export default function FeeInvoicePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<Invoice>(`/fee-invoices/${id}`);
  const inv = r.data;
  const schemes = useResource<{ data: { id: string; name: string; kind: string; active: boolean }[] }>(inv ? `/fee-schemes?institutionId=${inv.institutionId}` : null);
  const [mode, setMode] = useState<Mode>(null);
  const [pay, setPay] = useState({ amount: '', mode: 'cash', reference: '', paidOn: today() });
  const [sch, setSch] = useState({ schemeId: '', amount: '', reference: '', reason: '', worth: null as number | null });
  const [text, setText] = useState({ amount: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!inv) return <p className="text-sm text-muted">Loading…</p>;
  const issued = inv.status === 'issued';

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setMode(null);
      r.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'pay')
      void run(async () => {
        const x = await post<{ id: string }>(`/fee-invoices/${id}/payments`, {
          amount: Number(pay.amount), mode: pay.mode, paidOn: pay.paidOn, ...(pay.reference.trim() ? { reference: pay.reference.trim() } : {}),
        });
        setLastReceipt(x.id);
        setPay({ amount: '', mode: 'cash', reference: '', paidOn: today() });
      });
    else if (mode === 'scheme')
      void run(() =>
        post(`/fee-invoices/${id}/concessions`, {
          schemeId: sch.schemeId, reason: sch.reason, ...(sch.amount ? { amount: Number(sch.amount) } : {}), ...(sch.reference.trim() ? { reference: sch.reference.trim() } : {}),
        }),
      );
    else if (mode === 'refund') void run(() => post(`/fee-invoices/${id}/refunds`, { amount: Number(text.amount), reason: text.reason }));
    else if (mode === 'cancel') void run(() => api('POST', `/fee-invoices/${id}/cancel`, { body: { reason: text.reason }, ifMatch: inv.version }));
  };
  const chooseScheme = async (schemeId: string) => {
    setSch({ ...sch, schemeId, worth: null, amount: '' });
    if (!schemeId) return;
    try {
      const w = await get<{ amount: number }>(`/fee-invoices/${id}/scheme-amount?schemeId=${schemeId}`);
      setSch((s) => ({ ...s, schemeId, worth: w.amount }));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/fee-invoices" className="text-brand hover:underline">
          Invoices
        </Link>
      </p>
      <PageHeader
        title={`${inv.studentName} · ${inv.number}`}
        description={`${inv.enrolmentNo} · ${inv.batchCode}${inv.categoryCode ? ` · ${inv.categoryCode}` : ''} · ${inv.title} (${inv.academicYear}) · issued ${inv.issuedOn}, due ${inv.dueDate}`}
        actions={<InvoiceBadge status={inv.status} balance={inv.balance} dueDate={inv.dueDate} overdue={inv.overdue} />}
      />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {lastReceipt ? (
        <div className="mb-4">
          <Alert tone="success">
            Payment recorded.{' '}
            <Link href={`/fee-receipts/${lastReceipt}`} className="underline">
              Open the receipt
            </Link>
          </Alert>
        </div>
      ) : null}
      {inv.status === 'cancelled' ? (
        <div className="mb-4">
          <Alert tone="warning">Cancelled: {inv.cancelReason}</Alert>
        </div>
      ) : null}

      <section aria-label="Summary" className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          [inv.lateFee ? `Billed, with ${rupees(inv.lateFee)} late fees` : 'Billed', inv.total],
          ['Scholarships and discounts', inv.concession],
          ['Paid', inv.paid],
          ['Refunded', inv.refunded],
          [inv.balance < 0 ? 'In credit' : 'Balance due', Math.abs(inv.balance)],
        ].map(([k, v]) => (
          <div key={k as string} className="rounded-lg border border-line bg-white p-3">
            <p className="text-xs text-muted">{k}</p>
            <p className="text-lg font-semibold text-navy">{rupees(v as number)}</p>
          </div>
        ))}
      </section>

      <div className="mb-4 flex flex-wrap gap-2">
        {issued && inv.balance > 0 && can('fin.payment.record') ? <Button onClick={() => setMode('pay')}>Record payment</Button> : null}
        {issued && can('fin.concession.request') ? (
          <Button variant="secondary" onClick={() => setMode('scheme')}>
            Apply scholarship or discount
          </Button>
        ) : null}
        {can('fin.refund.request') && (inv.balance < 0 || (!issued && inv.paid > inv.refunded)) ? (
          <Button variant="secondary" onClick={() => setMode('refund')}>
            Request refund
          </Button>
        ) : null}
        {issued && can('fin.invoice.manage') ? (
          <Button variant="secondary" onClick={() => setMode('cancel')}>
            Cancel invoice
          </Button>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label="Fee heads" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Fee heads</h2>
          <table className="w-full">
            <tbody className="divide-y divide-line">
              {inv.lines.map((l) => (
                <tr key={l.headId}>
                  <td className="py-1">
                    {l.head}
                    {!l.refundable ? <span className="text-muted"> (non-refundable)</span> : null}
                  </td>
                  <td className="py-1 text-right">{rupees(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {inv.instalments.length || inv.lateFees.length ? (
          <PlanSection inv={inv} busy={busy} run={run} canMove={issued && can('fin.invoice.manage')} canWaive={can('fin.concession.approve')} />
        ) : null}

        <section aria-label="Payments" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Payments</h2>
          {!inv.payments.length ? <p className="text-muted">None yet.</p> : null}
          <ul className="divide-y divide-line">
            {inv.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <Link href={`/fee-receipts/${p.id}`} className="text-brand hover:underline">
                    {p.receiptNo}
                  </Link>
                  <p className="text-muted">
                    {p.paidOn} · {MODE[p.mode]}
                    {p.reference ? ` · ${p.reference}` : ''}
                    {p.receivedBy ? ` · ${p.receivedBy}` : ''}
                  </p>
                  {p.cancelReason ? <p className="text-danger">Cancelled: {p.cancelReason}</p> : null}
                </div>
                <span className={p.status === 'cancelled' ? 'text-muted line-through' : 'font-medium'}>{rupees(p.amount)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Scholarships and discounts" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Scholarships, freeships and discounts</h2>
          {!inv.concessions.length ? <p className="text-muted">None.</p> : null}
          <ul className="divide-y divide-line">
            {inv.concessions.map((c) => (
              <li key={c.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {c.schemeName} · {rupees(c.amount)}
                  </span>
                  <Badge tone={DECISION[c.status][0]}>{DECISION[c.status][1]}</Badge>
                </div>
                <p className="text-muted">
                  {KIND[c.kind]}, funded by {FUNDED[c.fundedBy].toLowerCase()}
                  {c.reference ? ` · ${c.reference}` : ''} · asked by {c.requestedBy}
                  {c.decidedBy ? ` · decided by ${c.decidedBy}` : ''}
                </p>
                <p>{c.reason}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Refunds" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Refunds</h2>
          {!inv.refunds.length ? <p className="text-muted">None.</p> : null}
          <ul className="divide-y divide-line">
            {inv.refunds.map((f) => (
              <li key={f.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {f.refundNo ?? 'Refund'} · {rupees(f.amount)}
                  </span>
                  <Badge tone={DECISION[f.status][0]}>{DECISION[f.status][1]}</Badge>
                </div>
                <p className="text-muted">
                  {f.mode ? `${MODE[f.mode]}${f.reference ? ` · ${f.reference}` : ''} · ` : ''}asked by {f.requestedBy}
                  {f.decidedBy ? ` · decided by ${f.decidedBy}` : ''}
                </p>
                <p>{f.reason}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <Dialog
        open={mode !== null}
        title={mode === 'pay' ? 'Record payment' : mode === 'scheme' ? 'Apply scholarship or discount' : mode === 'refund' ? 'Request refund' : 'Cancel invoice'}
        onClose={() => setMode(null)}
      >
        <form onSubmit={submit} className="space-y-4">
          {mode === 'pay' ? (
            <>
              <p className="text-sm text-muted">Balance due: {rupees(inv.balance)}</p>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Amount (₹)" required>
                  {(fid) => <Input id={fid} type="number" required min={0.01} max={inv.balance} step="0.01" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />}
                </Field>
                <Field label="Paid on" required>
                  {(fid) => <Input id={fid} type="date" required max={today()} value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} />}
                </Field>
                <Field label="Mode" required>
                  {(fid) => (
                    <Select id={fid} value={pay.mode} onChange={(e) => setPay({ ...pay, mode: e.target.value })}>
                      {Object.entries(MODE).map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {pay.mode !== 'cash' ? (
                  <Field label="Reference" required hint="Cheque or draft number, UPI or bank reference.">
                    {(fid, d) => <Input id={fid} aria-describedby={d} required maxLength={100} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />}
                  </Field>
                ) : null}
              </div>
            </>
          ) : mode === 'scheme' ? (
            <>
              <Field label="Scheme" required>
                {(fid) => (
                  <Select id={fid} required value={sch.schemeId} onChange={(e) => void chooseScheme(e.target.value)}>
                    <option value="">Select…</option>
                    {schemes.data?.data
                      .filter((s) => s.active)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({KIND[s.kind]})
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              {sch.worth !== null ? <p className="text-sm">Worth on this invoice: {rupees(sch.worth)}</p> : null}
              <Field label="Amount (₹)" hint="Leave empty to use what the scheme is worth.">
                {(fid, d) => <Input id={fid} aria-describedby={d} type="number" min={0.01} step="0.01" value={sch.amount} onChange={(e) => setSch({ ...sch, amount: e.target.value })} />}
              </Field>
              <Field label="Sanction or application number">
                {(fid) => <Input id={fid} maxLength={100} value={sch.reference} onChange={(e) => setSch({ ...sch, reference: e.target.value })} />}
              </Field>
              <Field label="Reason" required>
                {(fid) => <Textarea id={fid} required minLength={5} maxLength={1000} rows={3} value={sch.reason} onChange={(e) => setSch({ ...sch, reason: e.target.value })} />}
              </Field>
              <p className="text-sm text-muted">Someone else must approve it before it reduces the bill.</p>
            </>
          ) : (
            <>
              {mode === 'refund' ? (
                <Field label="Amount (₹)" required>
                  {(fid) => <Input id={fid} type="number" required min={0.01} step="0.01" value={text.amount} onChange={(e) => setText({ ...text, amount: e.target.value })} />}
                </Field>
              ) : null}
              <Field label="Reason" required>
                {(fid) => <Textarea id={fid} required minLength={5} maxLength={500} rows={3} value={text.reason} onChange={(e) => setText({ ...text, reason: e.target.value })} />}
              </Field>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setMode(null)}>
              Close
            </Button>
            <Button type="submit" busy={busy}>
              {mode === 'pay' ? 'Record and issue receipt' : mode === 'scheme' ? 'Send for approval' : mode === 'refund' ? 'Send for approval' : 'Cancel invoice'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

const STATE: Record<string, ['warn' | 'good' | 'bad', string]> = { paid: ['good', 'Paid'], due: ['warn', 'Due'], overdue: ['bad', 'Overdue'] };

/** The instalments of this invoice, with their dates the office may move, and the late fees charged, which may be waived. */
function PlanSection({ inv, busy, run, canMove, canWaive }: { inv: Invoice; busy: boolean; run: (fn: () => Promise<unknown>) => Promise<void>; canMove: boolean; canWaive: boolean }) {
  const [dates, setDates] = useState<Record<number, string>>({});
  const [waive, setWaive] = useState<{ id: string; reason: string } | null>(null);
  return (
    <section aria-label="Instalments and late fees" className="rounded-lg border border-line bg-white p-4 text-sm">
      {inv.instalments.length ? (
        <>
          <h2 className="mb-2 font-semibold text-navy">Instalments</h2>
          {inv.overdueAmount > 0 ? <p className="mb-2 text-danger">Overdue now: {rupees(inv.overdueAmount)}</p> : null}
          <ul className="mb-4 divide-y divide-line">
            {inv.instalments.map((x) => (
              <li key={x.seq} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <span className="font-medium">
                    Instalment {x.seq} · {rupees(x.amount)}
                  </span>
                  <p className="text-muted">
                    Due by {x.dueDate}
                    {x.state !== 'paid' && x.outstanding < x.amount ? ` · ${rupees(x.outstanding)} left` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={STATE[x.state][0]}>{STATE[x.state][1]}</Badge>
                  {canMove && x.state !== 'paid' ? (
                    <>
                      <Input
                        aria-label={`Instalment ${x.seq} new date`}
                        type="date"
                        className="w-40"
                        value={dates[x.seq] ?? x.dueDate}
                        onChange={(e) => setDates({ ...dates, [x.seq]: e.target.value })}
                      />
                      <Button
                        variant="secondary"
                        busy={busy}
                        disabled={!dates[x.seq] || dates[x.seq] === x.dueDate}
                        onClick={() =>
                          run(async () => {
                            await api('PUT', `/fee-invoices/${inv.id}/instalments/${x.seq}`, { body: { dueDate: dates[x.seq] } });
                            setDates({});
                          })
                        }
                      >
                        Move date
                      </Button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h2 className="mb-2 font-semibold text-navy">Late fees</h2>
      {!inv.lateFees.length ? <p className="text-muted">None.</p> : null}
      <ul className="divide-y divide-line">
        {inv.lateFees.map((f) => (
          <li key={f.id} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={f.status === 'waived' ? 'text-muted line-through' : 'font-medium'}>
                {inv.instalments.length ? `Instalment ${f.seq}` : 'Invoice'} · {rupees(f.amount)}
              </span>
              {f.status === 'waived' ? (
                <Badge>Waived</Badge>
              ) : canWaive ? (
                <Button variant="secondary" onClick={() => setWaive({ id: f.id, reason: '' })}>
                  Waive
                </Button>
              ) : null}
            </div>
            <p className="text-muted">
              Due {f.dueDate}, {f.daysLate} day{f.daysLate === 1 ? '' : 's'} past the grace days · {f.basis === 'fixed' ? 'fixed fine' : 'fine per day'}
              {f.waivedBy ? ` · waived by ${f.waivedBy}: ${f.waiveReason}` : ''}
            </p>
            {waive?.id === f.id ? (
              <form
                className="mt-2 flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await post(`/fee-late-fees/${f.id}/waive`, { reason: waive.reason });
                    setWaive(null);
                  });
                }}
              >
                <Field label="Reason for waiving">
                  {(fid) => (
                    <Input id={fid} value={waive.reason} onChange={(e) => setWaive({ id: f.id, reason: e.target.value })} required minLength={5} maxLength={500} />
                  )}
                </Field>
                <Button type="submit" busy={busy}>
                  Waive late fee
                </Button>
                <Button variant="secondary" onClick={() => setWaive(null)}>
                  Keep it
                </Button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
