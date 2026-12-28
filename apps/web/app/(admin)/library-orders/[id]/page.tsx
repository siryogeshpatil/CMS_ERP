'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, query } from '@/lib/api';

interface Line {
  id: string;
  version: number;
  seq: number;
  titleId: string;
  title: string;
  isbn: string | null;
  authors: string;
  quantity: number;
  unitPrice: number;
  discountPct: number;
  netPrice: number;
  amount: number;
  received: number;
}
interface Order {
  id: string;
  version: number;
  institutionId: string;
  orderNo: string;
  vendor: string;
  orderedOn: string;
  status: 'draft' | 'placed' | 'closed' | 'cancelled';
  placedAt: string | null;
  placedBy: string | null;
  cancelReason: string | null;
  note: string;
  lines: Line[];
  receipts: { id: string; lineId: string; receivedOn: string; copies: number; invoiceRef: string | null; receivedBy: string | null }[];
  copies: number;
  received: number;
  amount: number;
  canManage: boolean;
}
const inr = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export default function LibraryOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Order>(`/library-orders/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [receiving, setReceiving] = useState<Line | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const manage = d.canManage;
  const draft = d.status === 'draft';
  const placed = d.status === 'placed';
  const run = async (fn: () => Promise<Order | void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next) r.setData(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const titleOf = (lineId: string) => d.lines.find((l) => l.id === lineId)?.title ?? '';
  return (
    <div className="space-y-6">
      <PageHeader title={`Purchase order ${d.orderNo}`} description={`To ${d.vendor}, ordered on ${d.orderedOn}`} />
      <p className="text-sm">
        <Link href="/library-orders" className="text-brand underline">
          All purchase orders
        </Link>
      </p>
      {error ? <Alert>{error}</Alert> : null}
      {d.status === 'placed' ? <Alert tone="info">Placed{d.placedBy ? ` by ${d.placedBy}` : ''}. The titles are fixed; receive copies as they arrive.</Alert> : null}
      {d.status === 'closed' ? <Alert tone="success">Closed: {d.received} of {d.copies} copies received.</Alert> : null}
      {d.status === 'cancelled' ? <Alert tone="info">Cancelled: {d.cancelReason}</Alert> : null}
      <section aria-label="Titles ordered">
        <h2 className="mb-1 text-lg font-semibold text-navy">Titles ordered</h2>
        {!d.lines.length ? <p className="mb-2 text-sm text-muted">No titles yet.</p> : null}
        {d.lines.length ? (
          <div className="mb-2 overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Title</th>
                  <th className="px-4 py-2">Copies</th>
                  <th className="px-4 py-2">Price</th>
                  <th className="px-4 py-2">Amount</th>
                  <th className="px-4 py-2">Received</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.lines.map((l) => (
                  <tr key={l.id} aria-label={l.title}>
                    <td className="px-4 py-2">
                      {l.seq}.{' '}
                      <Link href={`/library-catalogue/${l.titleId}`} className="text-brand underline">
                        {l.title}
                      </Link>
                      {l.authors ? <span className="text-muted">, {l.authors}</span> : null}
                    </td>
                    <td className="px-4 py-2">{l.quantity}</td>
                    <td className="px-4 py-2">
                      {inr(l.unitPrice)}
                      {l.discountPct ? <p className="text-muted">less {l.discountPct}% = {inr(l.netPrice)}</p> : null}
                    </td>
                    <td className="px-4 py-2">{inr(l.amount)}</td>
                    <td className="px-4 py-2">{l.received === l.quantity ? <Badge tone="good">All {l.received}</Badge> : `${l.received} of ${l.quantity}`}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {manage && draft ? (
                        <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Order>('DELETE', `/library-orders/lines/${l.id}`, { ifMatch: l.version }))}>
                          Remove
                        </Button>
                      ) : null}
                      {manage && placed && l.received < l.quantity ? (
                        <Button variant="secondary" onClick={() => setReceiving(l)}>
                          Receive
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="px-4 py-2">Total</td>
                  <td className="px-4 py-2">{d.copies}</td>
                  <td />
                  <td className="px-4 py-2">{inr(d.amount)}</td>
                  <td className="px-4 py-2">{d.received}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}
        {manage && draft ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add a title
          </Button>
        ) : null}
      </section>
      {d.receipts.length ? (
        <section aria-label="Deliveries" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-1 font-semibold text-navy">Deliveries</h2>
          <ul className="divide-y divide-line">
            {d.receipts.map((x) => (
              <li key={x.id} className="py-1">
                {x.receivedOn}: {x.copies} of {titleOf(x.lineId)}
                {x.invoiceRef ? `, invoice ${x.invoiceRef}` : ''}
                {x.receivedBy ? <span className="text-muted"> · {x.receivedBy}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
          <a key={f} className="font-medium text-brand underline" href={`/api/v1/library-orders/${id}/document${query({ format: f })}`}>
            Download {f.toUpperCase()}
          </a>
        ))}
      </div>
      {manage && (draft || placed) ? (
        <div className="flex gap-2">
          {draft ? (
            <Button busy={busy} onClick={() => run(() => api<Order>('POST', `/library-orders/${id}/place`, { ifMatch: d.version }))}>
              Place the order
            </Button>
          ) : null}
          {placed ? (
            <Button busy={busy} onClick={() => run(() => api<Order>('POST', `/library-orders/${id}/close`, { ifMatch: d.version }))}>
              Close the order
            </Button>
          ) : null}
          {d.received === 0 ? (
            <Button variant="secondary" onClick={() => setCancelling(true)}>
              Cancel the order
            </Button>
          ) : null}
          {draft ? (
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                run(async () => {
                  await api('DELETE', `/library-orders/${id}`, { ifMatch: d.version });
                  router.push('/library-orders');
                })
              }
            >
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      <AddLineDialog open={adding} institutionId={d.institutionId} onClose={() => setAdding(false)} onSave={(v) => api<Order>('POST', `/library-orders/${id}/lines`, { body: v }).then((next) => (r.setData(next), setAdding(false)))} />
      <ReceiveDialog
        line={receiving}
        onClose={() => setReceiving(null)}
        onSave={(v) => api<Order>('POST', `/library-orders/lines/${receiving!.id}/receive`, { body: v, ifMatch: receiving!.version }).then((next) => (r.setData(next), setReceiving(null)))}
      />
      <CancelDialog open={cancelling} onClose={() => setCancelling(false)} onSave={(reason) => api<Order>('POST', `/library-orders/${id}/cancel`, { body: { reason }, ifMatch: d.version }).then((next) => (r.setData(next), setCancelling(false)))} />
    </div>
  );
}

function useForm<T>(key: unknown, initial: () => T) {
  const [v, setV] = useState<T>(initial);
  const [was, setWas] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (key !== was) {
    setWas(key);
    if (key) {
      setV(initial());
      setError(null);
    }
  }
  const submit = (save: () => Promise<unknown>) => async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { v, setV, error, busy, submit };
}

function Buttons({ onClose, busy, label }: { onClose: () => void; busy: boolean; label: string }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onClose}>
        Cancel
      </Button>
      <Button type="submit" busy={busy}>
        {label}
      </Button>
    </div>
  );
}

function AddLineDialog({ open, institutionId, onClose, onSave }: { open: boolean; institutionId: string; onClose: () => void; onSave: (v: { titleId: string; quantity: number; unitPrice: number; discountPct: number }) => Promise<unknown> }) {
  const f = useForm(open, () => ({ q: '', titleId: '', quantity: '1', unitPrice: '', discountPct: '0' }));
  const { v, setV } = f;
  const titles = useResource<{ data: { id: string; title: string; material: string; authors: string[] }[] }>(
    open && v.q.trim().length >= 2 ? `/library-titles${query({ institutionId, q: v.q.trim() })}` : null,
  );
  const printed = (titles.data?.data ?? []).filter((t) => !['ebook', 'ejournal', 'database'].includes(t.material));
  return (
    <Dialog open={open} title="Add a title" onClose={onClose}>
      <form onSubmit={f.submit(() => onSave({ titleId: v.titleId, quantity: Number(v.quantity), unitPrice: Number(v.unitPrice), discountPct: Number(v.discountPct || 0) }))} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <Field label="Find in the catalogue" hint="Catalogue a new title first, then order it.">
          {(id) => <Input id={id} value={v.q} onChange={(e) => setV({ ...v, q: e.target.value, titleId: '' })} />}
        </Field>
        <Field label="Title" required>
          {(id) => (
            <Select id={id} required value={v.titleId} onChange={(e) => setV({ ...v, titleId: e.target.value })}>
              <option value="">{v.q.trim().length >= 2 ? `${printed.length} found` : 'Type at least two letters above'}</option>
              {printed.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.authors?.length ? `, ${t.authors.join(', ')}` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Copies" required>
            {(id) => <Input id={id} type="number" required min={1} max={500} value={v.quantity} onChange={(e) => setV({ ...v, quantity: e.target.value })} />}
          </Field>
          <Field label="Price (₹)" required>
            {(id) => <Input id={id} type="number" required min={0} step="0.01" value={v.unitPrice} onChange={(e) => setV({ ...v, unitPrice: e.target.value })} />}
          </Field>
          <Field label="Discount %">{(id) => <Input id={id} type="number" min={0} max={100} step="0.01" value={v.discountPct} onChange={(e) => setV({ ...v, discountPct: e.target.value })} />}</Field>
        </div>
        <Buttons onClose={onClose} busy={f.busy} label="Add" />
      </form>
    </Dialog>
  );
}

function ReceiveDialog({ line, onClose, onSave }: { line: Line | null; onClose: () => void; onSave: (v: { copies: number; receivedOn: string; invoiceRef: string | null; shelf: string | null }) => Promise<unknown> }) {
  const f = useForm(line?.id ?? null, () => ({ copies: String(line ? line.quantity - line.received : 1), receivedOn: today(), invoiceRef: '', shelf: '' }));
  const { v, setV } = f;
  return (
    <Dialog open={line !== null} title={line ? `Receive ${line.title}` : 'Receive'} onClose={onClose}>
      <form onSubmit={f.submit(() => onSave({ copies: Number(v.copies), receivedOn: v.receivedOn, invoiceRef: v.invoiceRef.trim() || null, shelf: v.shelf.trim() || null }))} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        {line ? <p className="text-sm text-muted">Each copy is added to the catalogue with the next accession number, at {inr(line.netPrice)}.</p> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Copies received" required>
            {(id) => <Input id={id} type="number" required min={1} max={line ? line.quantity - line.received : 1} value={v.copies} onChange={(e) => setV({ ...v, copies: e.target.value })} />}
          </Field>
          <Field label="Received on" required>
            {(id) => <Input id={id} type="date" required max={today()} value={v.receivedOn} onChange={(e) => setV({ ...v, receivedOn: e.target.value })} />}
          </Field>
          <Field label="Invoice number">{(id) => <Input id={id} maxLength={100} value={v.invoiceRef} onChange={(e) => setV({ ...v, invoiceRef: e.target.value })} />}</Field>
          <Field label="Shelf">{(id) => <Input id={id} maxLength={50} value={v.shelf} onChange={(e) => setV({ ...v, shelf: e.target.value })} />}</Field>
        </div>
        <Buttons onClose={onClose} busy={f.busy} label="Receive" />
      </form>
    </Dialog>
  );
}

function CancelDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (reason: string) => Promise<unknown> }) {
  const f = useForm(open, () => '');
  return (
    <Dialog open={open} title="Cancel the order" onClose={onClose}>
      <form onSubmit={f.submit(() => onSave(f.v.trim()))} className="space-y-4">
        {f.error ? <Alert>{f.error}</Alert> : null}
        <Field label="Why" required>
          {(id) => <Textarea id={id} rows={3} required minLength={3} maxLength={500} value={f.v} onChange={(e) => f.setV(e.target.value)} />}
        </Field>
        <Buttons onClose={onClose} busy={f.busy} label="Save" />
      </form>
    </Dialog>
  );
}
