'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource, VersionBadge } from '@/components/academics';
import { rupees } from '@/components/fees';
import { Alert, Button, Input, PageHeader, Select } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

interface Line {
  headId: string;
  headName: string;
  categoryId: string | null;
  categoryCode: string | null;
  amount: number;
}
interface Structure {
  id: string;
  version: number;
  institutionId: string;
  code: string;
  name: string;
  batchCode: string;
  academicYear: string;
  dueDate: string;
  status: string;
  invoiceCount: number;
  studentCount: number;
  lines: Line[];
  lateFee: LateFee;
  instalments: { seq: number; dueDate: string; percent: number }[];
}
interface LateFee {
  basis: 'none' | 'fixed' | 'per_day';
  amount: number | null;
  graceDays: number;
  cap: number | null;
}
type Draft = { headId: string; categoryId: string; amount: string };

export default function FeeStructurePage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Structure>(`/fee-structures/${id}`);
  const s = r.data;
  const heads = useResource<{ data: { id: string; name: string; active: boolean }[] }>(s ? `/fee-heads?institutionId=${s.institutionId}` : null);
  const cats = useResource<Page<{ id: string; code: string; name: string }>>('/reservation-categories?status=active&limit=200');
  const [draft, setDraft] = useState<Draft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!s) return <p className="text-sm text-muted">Loading…</p>;
  const rows: Draft[] = draft ?? s.lines.map((l) => ({ headId: l.headId, categoryId: l.categoryId ?? '', amount: String(l.amount) }));
  const editable = s.status === 'draft';
  const general = rows.filter((x) => !x.categoryId).reduce((t, x) => t + (Number(x.amount) || 0), 0);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
      setDraft(null);
      if (done) setNote(done);
      r.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const set = (i: number, patch: Partial<Draft>) => setDraft(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/fee-structures" className="text-brand hover:underline">
          Fee structures
        </Link>
      </p>
      <PageHeader
        title={s.name}
        description={`${s.code} · ${s.batchCode} · ${s.academicYear} · due ${s.dueDate} · ${s.invoiceCount} of ${s.studentCount} students invoiced`}
        actions={<VersionBadge status={s.status} />}
      />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {note ? (
        <div className="mb-4">
          <Alert tone="success">{note}</Alert>
        </div>
      ) : null}
      <section aria-label="Fee lines" className="mb-4 rounded-lg border border-line bg-white p-4">
        <h2 className="mb-1 font-semibold text-navy">Amounts</h2>
        <p className="mb-3 text-sm text-muted">
          A line without a category is what every student pays for that head. A line for a category replaces it for students of that category.
        </p>
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 pr-2">Fee head</th>
              <th className="py-1 pr-2">For</th>
              <th className="py-1 pr-2">Amount (₹)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => (
              <tr key={i}>
                <td className="py-1 pr-2">
                  <Select aria-label={`Line ${i + 1} fee head`} disabled={!editable} value={x.headId} onChange={(e) => set(i, { headId: e.target.value })}>
                    <option value="">Select…</option>
                    {heads.data?.data.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="py-1 pr-2">
                  <Select aria-label={`Line ${i + 1} category`} disabled={!editable} value={x.categoryId} onChange={(e) => set(i, { categoryId: e.target.value })}>
                    <option value="">Every student</option>
                    {cats.data?.data.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} only
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="py-1 pr-2">
                  <Input
                    aria-label={`Line ${i + 1} amount`}
                    type="number"
                    min={0}
                    step="0.01"
                    disabled={!editable}
                    value={x.amount}
                    onChange={(e) => set(i, { amount: e.target.value })}
                  />
                </td>
                <td className="py-1 text-right">
                  {editable ? (
                    <Button variant="secondary" onClick={() => setDraft(rows.filter((_, j) => j !== i))}>
                      Remove
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-sm">Total for a student with no category line: {rupees(general)}</p>
        {editable ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setDraft([...rows, { headId: '', categoryId: '', amount: '' }])}>
              Add line
            </Button>
            <Button
              busy={busy}
              disabled={!draft}
              onClick={() =>
                run(
                  () =>
                    api('POST', `/fee-structures/${id}/lines`, {
                      body: { lines: rows.map((x) => ({ headId: x.headId, categoryId: x.categoryId || null, amount: Number(x.amount) })) },
                      ifMatch: s.version,
                    }),
                  'Amounts saved.',
                )
              }
            >
              Save amounts
            </Button>
            <Button busy={busy} disabled={!!draft} onClick={() => run(() => api('POST', `/fee-structures/${id}/publish`, { body: {}, ifMatch: s.version }), 'Published.')}>
              Publish
            </Button>
          </div>
        ) : null}
      </section>
      <InstalmentsSection s={s} busy={busy} run={run} />
      <LateFeeSection s={s} busy={busy} run={run} />
      {s.status === 'published' ? (
        <div className="flex flex-wrap gap-2">
          <Button
            busy={busy}
            onClick={() =>
              run(async () => {
                const x = await post<{ raised: number }>(`/fee-structures/${id}/invoices`);
                setNote(x.raised ? `Raised ${x.raised} invoice${x.raised === 1 ? '' : 's'}.` : 'Every current student already has an invoice.');
              })
            }
          >
            Raise invoices
          </Button>
          <Link href={`/fee-invoices?structureId=${id}`} className="inline-flex items-center rounded-md border border-line px-3 py-2 text-sm text-brand hover:bg-surface">
            See invoices
          </Link>
          <Button variant="secondary" busy={busy} onClick={() => run(() => api('POST', `/fee-structures/${id}/archive`, { body: {}, ifMatch: s.version }), 'Archived.')}>
            Archive
          </Button>
        </div>
      ) : null}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, done?: string) => Promise<void>;

/** How the bill is split into dated instalments; none means one payment by the due date. */
function InstalmentsSection({ s, busy, run }: { s: Structure; busy: boolean; run: Run }) {
  const [rows, setRows] = useState<{ dueDate: string; percent: string }[] | null>(null);
  const editable = s.status === 'draft';
  const list = rows ?? s.instalments.map((x) => ({ dueDate: x.dueDate, percent: String(x.percent) }));
  const sum = list.reduce((t, x) => t + (Number(x.percent) || 0), 0);
  const set = (i: number, patch: Partial<{ dueDate: string; percent: string }>) => setRows(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <section aria-label="Instalments" className="mb-4 rounded-lg border border-line bg-white p-4">
      <h2 className="mb-1 font-semibold text-navy">Instalments</h2>
      <p className="mb-3 text-sm text-muted">
        {list.length
          ? 'Each instalment is a share of the student’s bill, so the plan fits every category. The due date of the structure is the last instalment’s.'
          : 'No instalments: the whole bill is due by the due date.'}
      </p>
      {list.length ? (
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 pr-2">Instalment</th>
              <th className="py-1 pr-2">Due by</th>
              <th className="py-1 pr-2">Share of the bill (%)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((x, i) => (
              <tr key={i}>
                <td className="py-1 pr-2">{i + 1}</td>
                <td className="py-1 pr-2">
                  <Input aria-label={`Instalment ${i + 1} due date`} type="date" disabled={!editable} value={x.dueDate} onChange={(e) => set(i, { dueDate: e.target.value })} />
                </td>
                <td className="py-1 pr-2">
                  <Input
                    aria-label={`Instalment ${i + 1} percent`}
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    disabled={!editable}
                    value={x.percent}
                    onChange={(e) => set(i, { percent: e.target.value })}
                  />
                </td>
                <td className="py-1 text-right">
                  {editable ? (
                    <Button variant="secondary" onClick={() => setRows(list.filter((_, j) => j !== i))}>
                      Remove
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {list.length ? <p className="mt-2 text-sm">Adds up to {Math.round(sum * 100) / 100}%{Math.abs(sum - 100) > 1e-9 ? ' (must be 100%)' : ''}</p> : null}
      {editable ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setRows([...list, { dueDate: '', percent: '' }])}>
            Add instalment
          </Button>
          <Button
            busy={busy}
            disabled={!rows}
            onClick={() =>
              run(async () => {
                await api('PUT', `/fee-structures/${s.id}/instalments`, {
                  body: { instalments: list.map((x) => ({ dueDate: x.dueDate, percent: Number(x.percent) })) },
                  ifMatch: s.version,
                });
                setRows(null);
              }, 'Instalments saved.')
            }
          >
            Save instalments
          </Button>
        </div>
      ) : null}
    </section>
  );
}

const BASIS: Record<LateFee['basis'], string> = { none: 'No late fee', fixed: 'A fixed fine', per_day: 'A fine for each day late' };

/** The fine for paying late, charged once for each instalment (or the whole invoice) still unpaid after the grace days. */
function LateFeeSection({ s, busy, run }: { s: Structure; busy: boolean; run: Run }) {
  const [f, setF] = useState<{ basis: LateFee['basis']; amount: string; graceDays: string; cap: string } | null>(null);
  const editable = s.status === 'draft';
  const v = f ?? {
    basis: s.lateFee.basis,
    amount: s.lateFee.amount === null ? '' : String(s.lateFee.amount),
    graceDays: String(s.lateFee.graceDays),
    cap: s.lateFee.cap === null ? '' : String(s.lateFee.cap),
  };
  const set = (patch: Partial<typeof v>) => setF({ ...v, ...patch });
  const summary =
    s.lateFee.basis === 'none'
      ? 'No late fee.'
      : s.lateFee.basis === 'fixed'
        ? `${rupees(s.lateFee.amount ?? 0)} once, if unpaid ${s.lateFee.graceDays} day${s.lateFee.graceDays === 1 ? '' : 's'} after the due date.`
        : `${rupees(s.lateFee.amount ?? 0)} a day after ${s.lateFee.graceDays} grace day${s.lateFee.graceDays === 1 ? '' : 's'}${s.lateFee.cap !== null ? `, at most ${rupees(s.lateFee.cap)}` : ''}.`;
  return (
    <section aria-label="Late fee" className="mb-4 rounded-lg border border-line bg-white p-4">
      <h2 className="mb-1 font-semibold text-navy">Late fee</h2>
      <p className="mb-3 text-sm text-muted">
        Charged for each instalment still unpaid after the grace days, at most once per instalment. A fine for each day stops growing once the instalment is paid. {summary}
      </p>
      {editable ? (
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="text-sm">
            <span className="mb-1 block text-muted">Late fee</span>
            <Select aria-label="Late fee" value={v.basis} onChange={(e) => set({ basis: e.target.value as LateFee['basis'] })}>
              {Object.entries(BASIS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
          {v.basis !== 'none' ? (
            <>
              <label className="text-sm">
                <span className="mb-1 block text-muted">{v.basis === 'fixed' ? 'Fine (₹)' : 'Fine per day (₹)'}</span>
                <Input aria-label="Late fee amount" type="number" min={0} step="0.01" value={v.amount} onChange={(e) => set({ amount: e.target.value })} />
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-muted">Grace days</span>
                <Input aria-label="Grace days" type="number" min={0} max={365} value={v.graceDays} onChange={(e) => set({ graceDays: e.target.value })} />
              </label>
              {v.basis === 'per_day' ? (
                <label className="text-sm">
                  <span className="mb-1 block text-muted">At most (₹, optional)</span>
                  <Input aria-label="Late fee cap" type="number" min={0} step="0.01" value={v.cap} onChange={(e) => set({ cap: e.target.value })} />
                </label>
              ) : null}
            </>
          ) : null}
          <div className="sm:col-span-4">
            <Button
              busy={busy}
              disabled={!f}
              onClick={() =>
                run(async () => {
                  const none = v.basis === 'none';
                  await api('PATCH', `/fee-structures/${s.id}`, {
                    body: {
                      lateFee: {
                        basis: v.basis,
                        amount: none || v.amount === '' ? null : Number(v.amount),
                        graceDays: none ? 0 : Number(v.graceDays) || 0,
                        cap: v.basis !== 'per_day' || v.cap === '' ? null : Number(v.cap),
                      },
                    },
                    ifMatch: s.version,
                  });
                  setF(null);
                }, 'Late fee saved.')
              }
            >
              Save late fee
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
