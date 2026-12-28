'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Row {
  id: string;
  orderNo: string;
  vendor: string;
  orderedOn: string;
  status: 'draft' | 'placed' | 'closed' | 'cancelled';
  titles: number;
  copies: number;
  received: number;
  amount: number;
}
const STATUS: Record<Row['status'], [string, 'good' | 'warn' | 'neutral']> = { draft: ['Draft', 'neutral'], placed: ['Placed', 'warn'], closed: ['Closed', 'good'], cancelled: ['Cancelled', 'neutral'] };
const inr = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

export default function LibraryOrdersPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const list = useResource<{ data: Row[]; canManage: boolean }>(institutionId ? `/library-orders?institutionId=${institutionId}` : null);
  const [creating, setCreating] = useState(false);
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Purchase orders"
        description="Books ordered from vendors. Copies received against an order go straight into the catalogue, numbered and priced."
        actions={
          list.data?.canManage ? (
            <Button onClick={() => setCreating(true)} disabled={!institutionId}>
              New order
            </Button>
          ) : null
        }
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No purchase orders yet" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Order</th>
                <th className="px-4 py-2">Vendor</th>
                <th className="px-4 py-2">Date</th>
                <th className="px-4 py-2">Copies received</th>
                <th className="px-4 py-2">Amount</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} aria-label={r.orderNo}>
                  <td className="px-4 py-2">
                    <Link href={`/library-orders/${r.id}`} className="font-medium text-brand underline">
                      {r.orderNo}
                    </Link>
                    <p className="text-muted">{r.titles} titles</p>
                  </td>
                  <td className="px-4 py-2">{r.vendor}</td>
                  <td className="px-4 py-2">{r.orderedOn}</td>
                  <td className="px-4 py-2">
                    {r.received} of {r.copies}
                  </td>
                  <td className="px-4 py-2">{inr(r.amount)}</td>
                  <td className="px-4 py-2">
                    <Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <NewOrderDialog open={creating} institutionId={institutionId} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewOrderDialog({ open, institutionId, onClose }: { open: boolean; institutionId: string; onClose: () => void }) {
  const router = useRouter();
  const [v, setV] = useState({ orderNo: '', vendor: '', orderedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const o = await api<{ id: string }>('POST', '/library-orders', { body: { institutionId, ...v, orderNo: v.orderNo.trim(), vendor: v.vendor.trim() } });
      router.push(`/library-orders/${o.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New purchase order" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Order number" required>
            {(id) => <Input id={id} required maxLength={40} pattern="[A-Za-z0-9/_\-]{1,40}" value={v.orderNo} onChange={(e) => setV({ ...v, orderNo: e.target.value })} />}
          </Field>
          <Field label="Order date" required>
            {(id) => <Input id={id} type="date" required value={v.orderedOn} onChange={(e) => setV({ ...v, orderedOn: e.target.value })} />}
          </Field>
        </div>
        <Field label="Vendor" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.vendor} onChange={(e) => setV({ ...v, vendor: e.target.value })} />}
        </Field>
        <Field label="Note">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
