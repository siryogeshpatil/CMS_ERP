'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

const FREQUENCY: Record<string, string> = {
  weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', bimonthly: 'Every two months', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly',
};
interface Issue {
  id: string;
  version: number;
  expectedOn: string;
  label: string;
  special: boolean;
  status: 'expected' | 'received' | 'claimed';
  receivedOn: string | null;
  claims: number;
  lastClaimedOn: string | null;
  note: string | null;
  dueForClaim: boolean;
}
interface Sub {
  id: string;
  version: number;
  title: string;
  issn: string | null;
  vendor: string;
  orderRef: string | null;
  startsOn: string;
  endsOn: string;
  frequency: string;
  copies: number;
  cost: number;
  graceDays: number;
  status: 'active' | 'cancelled';
  cancelReason: string | null;
  note: string;
  issues: Issue[];
  received: number;
  dueForClaim: number;
  canManage: boolean;
}

export default function LibrarySerialPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<Sub>(`/library-serials/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [receiving, setReceiving] = useState<Issue | null>(null);
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const active = d.status === 'active';
  const manage = d.canManage;
  const run = async (fn: () => Promise<Sub | void>) => {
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
  return (
    <div className="space-y-6">
      <PageHeader
        title={d.title}
        description={`${FREQUENCY[d.frequency]} from ${d.vendor}, ${d.startsOn} to ${d.endsOn}${d.issn ? ` · ISSN ${d.issn}` : ''}`}
      />
      <p className="text-sm">
        <Link href="/library-serials" className="text-brand underline">
          All journal subscriptions
        </Link>
      </p>
      {error ? <Alert>{error}</Alert> : null}
      {!active ? <Alert tone="info">Subscription cancelled: {d.cancelReason}. Issues that still arrive can be checked in.</Alert> : null}
      <section aria-label="Subscription" className="grid gap-2 rounded-lg border border-line bg-white p-4 text-sm sm:grid-cols-4">
        <p>
          <span className="block text-muted">Order</span>
          {d.orderRef ?? '—'}
        </p>
        <p>
          <span className="block text-muted">Copies and cost</span>
          {d.copies} · {d.cost.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}
        </p>
        <p>
          <span className="block text-muted">Claimed after</span>
          {d.graceDays} days late
        </p>
        <p>
          <span className="block text-muted">Received</span>
          {d.received} of {d.issues.length} issues
        </p>
        {d.note ? <p className="whitespace-pre-line sm:col-span-4">{d.note}</p> : null}
      </section>
      <section aria-label="Issues">
        <h2 className="mb-1 text-lg font-semibold text-navy">Issues</h2>
        <div className="mb-2 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Due</th>
                <th className="px-4 py-2">Issue</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.issues.map((i) => (
                <tr key={i.id} aria-label={`${i.label} due ${i.expectedOn}`}>
                  <td className="px-4 py-2 whitespace-nowrap">{i.expectedOn}</td>
                  <td className="px-4 py-2">
                    {i.label}
                    {i.special ? <span className="ml-1 text-muted">(special)</span> : null}
                    {i.note ? <p className="text-muted">{i.note}</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    {i.status === 'received' ? (
                      <Badge tone="good">Received {i.receivedOn}</Badge>
                    ) : i.dueForClaim ? (
                      <Badge tone="bad">To claim</Badge>
                    ) : (
                      <Badge>{i.status === 'claimed' ? 'Claimed' : 'Expected'}</Badge>
                    )}
                    {i.claims ? (
                      <p className="text-muted">
                        claimed {i.claims} time{i.claims > 1 ? 's' : ''}, last {i.lastClaimedOn}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {manage && i.status !== 'received' ? (
                      <>
                        <Button variant="secondary" onClick={() => setReceiving(i)}>
                          Check in
                        </Button>
                        {active && i.dueForClaim ? (
                          <Button variant="ghost" busy={busy} onClick={() => run(() => api<Sub>('POST', `/library-serials/issues/${i.id}/claim`, { ifMatch: i.version }))}>
                            Claim
                          </Button>
                        ) : null}
                        {active ? (
                          <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Sub>('DELETE', `/library-serials/issues/${i.id}`, { ifMatch: i.version }))}>
                            Remove
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                    {manage && i.status === 'received' ? (
                      <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Sub>('POST', `/library-serials/issues/${i.id}/undo`, { ifMatch: i.version }))}>
                        Undo
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {manage && active ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add a special issue
          </Button>
        ) : null}
      </section>
      {manage && active ? (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setCancelling(true)}>
            Cancel the subscription
          </Button>
          {d.received === 0 ? (
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                run(async () => {
                  await api('DELETE', `/library-serials/${id}`, { ifMatch: d.version });
                  router.push('/library-serials');
                })
              }
            >
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      <SmallDialog
        open={receiving !== null}
        title={receiving ? `Check in ${receiving.label}` : 'Check in'}
        fields={[
          { key: 'receivedOn', label: 'Received on', type: 'date', initial: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), required: true },
          { key: 'label', label: 'Issue as printed', initial: receiving?.label ?? '', required: true, hint: 'For example Vol. 12, No. 3.' },
          { key: 'note', label: 'Note', initial: receiving?.note ?? '' },
        ]}
        onClose={() => setReceiving(null)}
        onSave={(v) =>
          api<Sub>('POST', `/library-serials/issues/${receiving!.id}/receive`, { body: { receivedOn: v.receivedOn, label: v.label, note: v.note || null }, ifMatch: receiving!.version }).then(
            (next) => (r.setData(next), setReceiving(null)),
          )
        }
      />
      <SmallDialog
        open={adding}
        title="Add a special issue"
        fields={[
          { key: 'label', label: 'Issue', initial: '', required: true },
          { key: 'expectedOn', label: 'Due on', type: 'date', initial: '', required: true },
        ]}
        onClose={() => setAdding(false)}
        onSave={(v) => api<Sub>('POST', `/library-serials/${id}/issues`, { body: v }).then((next) => (r.setData(next), setAdding(false)))}
      />
      <SmallDialog
        open={cancelling}
        title="Cancel the subscription"
        fields={[{ key: 'reason', label: 'Why', initial: '', required: true, long: true }]}
        onClose={() => setCancelling(false)}
        onSave={(v) => api<Sub>('POST', `/library-serials/${id}/cancel`, { body: v, ifMatch: d.version }).then((next) => (r.setData(next), setCancelling(false)))}
      />
    </div>
  );
}

interface FieldSpec {
  key: string;
  label: string;
  initial: string;
  type?: string;
  required?: boolean;
  hint?: string;
  long?: boolean;
}

function SmallDialog({ open, title, fields, onClose, onSave }: { open: boolean; title: string; fields: FieldSpec[]; onClose: () => void; onSave: (v: Record<string, string>) => Promise<unknown> }) {
  const initial = () => Object.fromEntries(fields.map((f) => [f.key, f.initial]));
  const [v, setV] = useState<Record<string, string>>(initial);
  const [was, setWas] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = open ? title : null;
  if (key !== was) {
    setWas(key);
    if (open) {
      setV(initial());
      setError(null);
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()])));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {fields.map((f) => (
          <Field key={f.key} label={f.label} required={f.required} hint={f.hint}>
            {(id) =>
              f.long ? (
                <Textarea id={id} rows={3} required={f.required} maxLength={500} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
              ) : (
                <Input id={id} type={f.type ?? 'text'} required={f.required} maxLength={f.type ? undefined : 100} value={v[f.key] ?? ''} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
              )
            }
          </Field>
        ))}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
