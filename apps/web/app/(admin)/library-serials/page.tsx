'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

const FREQUENCY: Record<string, string> = {
  weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', bimonthly: 'Every two months', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly',
};
interface Row {
  id: string;
  title: string;
  issn: string | null;
  vendor: string;
  frequency: string;
  startsOn: string;
  endsOn: string;
  status: 'active' | 'cancelled';
  cost: number;
  issues: number;
  received: number;
  dueForClaim: number;
  renewalDue: boolean;
}
interface Claim {
  id: string;
  subscriptionId: string;
  vendor: string;
  title: string;
  label: string;
  expectedOn: string;
  daysLate: number;
  claims: number;
}
const inr = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

export default function LibrarySerialsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const list = useResource<{ data: Row[]; canManage: boolean }>(institutionId ? `/library-serials?institutionId=${institutionId}` : null);
  const claims = useResource<{ data: Claim[] }>(institutionId ? `/library-serials/claims?institutionId=${institutionId}` : null);
  const [creating, setCreating] = useState(false);
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Journal subscriptions"
        description="Journals and magazines the library subscribes to: the issues expected from each, checking them in as they arrive, and claiming late ones from the vendor."
        actions={
          list.data?.canManage ? (
            <Button onClick={() => setCreating(true)} disabled={!institutionId}>
              New subscription
            </Button>
          ) : null
        }
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No journal subscriptions yet" /> : null}
      {rows.length ? (
        <div className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Journal</th>
                <th className="px-4 py-2">Vendor</th>
                <th className="px-4 py-2">Period</th>
                <th className="px-4 py-2">Issues received</th>
                <th className="px-4 py-2">Cost</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} aria-label={`${r.title} ${r.startsOn}`}>
                  <td className="px-4 py-2">
                    <Link href={`/library-serials/${r.id}`} className="font-medium text-brand underline">
                      {r.title}
                    </Link>
                    <p className="text-muted">
                      {FREQUENCY[r.frequency]}
                      {r.issn ? ` · ISSN ${r.issn}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">{r.vendor}</td>
                  <td className="px-4 py-2">
                    {r.startsOn} to {r.endsOn}
                  </td>
                  <td className="px-4 py-2">
                    {r.received} of {r.issues}
                    {r.dueForClaim ? <span className="ml-1 text-muted">({r.dueForClaim} to claim)</span> : null}
                  </td>
                  <td className="px-4 py-2">{inr(r.cost)}</td>
                  <td className="px-4 py-2">
                    {r.status === 'cancelled' ? <Badge>Cancelled</Badge> : r.renewalDue ? <Badge tone="warn">Renew soon</Badge> : <Badge tone="good">Active</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {institutionId ? (
        <section aria-label="Issues to claim" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-1 text-lg font-semibold text-navy">Issues to claim</h2>
          <p className="mb-2 text-muted">Issues not received some days after they were due (each subscription sets how many), to claim from the vendor.</p>
          {claims.data && !claims.data.data.length ? <p className="text-muted">Nothing to claim.</p> : null}
          {claims.data?.data.length ? (
            <ul className="mb-2 divide-y divide-line">
              {claims.data.data.map((c) => (
                <li key={c.id} className="py-1">
                  <Link href={`/library-serials/${c.subscriptionId}`} className="text-brand underline">
                    {c.title}
                  </Link>
                  , {c.label}: due {c.expectedOn}, {c.daysLate} days late, from {c.vendor}
                  {c.claims ? ` (claimed ${c.claims} time${c.claims > 1 ? 's' : ''})` : ''}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex gap-3">
            {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
              <a key={f} className="font-medium text-brand underline" href={`/api/v1/library-serials/claims?institutionId=${institutionId}&format=${f}`}>
                Download {f.toUpperCase()}
              </a>
            ))}
          </div>
        </section>
      ) : null}
      <NewSubscriptionDialog open={creating} institutionId={institutionId} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewSubscriptionDialog({ open, institutionId, onClose }: { open: boolean; institutionId: string; onClose: () => void }) {
  const router = useRouter();
  const journals = useResource<{ data: { id: string; title: string; material: string }[] }>(open && institutionId ? `/library-titles?institutionId=${institutionId}&material=journal` : null);
  const magazines = useResource<{ data: { id: string; title: string; material: string }[] }>(open && institutionId ? `/library-titles?institutionId=${institutionId}&material=magazine` : null);
  const [v, setV] = useState({ titleId: '', vendor: '', orderRef: '', startsOn: '', endsOn: '', frequency: 'monthly', firstIssueOn: '', copies: '1', cost: '', graceDays: '30', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titles = [...(journals.data?.data ?? []), ...(magazines.data?.data ?? [])];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api<{ id: string }>('POST', '/library-serials', {
        body: {
          institutionId, titleId: v.titleId, vendor: v.vendor.trim(), orderRef: v.orderRef.trim() || null, startsOn: v.startsOn, endsOn: v.endsOn, frequency: v.frequency,
          firstIssueOn: v.firstIssueOn || undefined, copies: Number(v.copies), cost: Number(v.cost || 0), graceDays: Number(v.graceDays), note: v.note,
        },
      });
      router.push(`/library-serials/${s.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New journal subscription" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Journal or magazine" required hint="Catalogue it first as a journal or magazine.">
          {(id) => (
            <Select id={id} required value={v.titleId} onChange={(e) => setV({ ...v, titleId: e.target.value })}>
              <option value="">Select…</option>
              {titles.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Vendor" required>
            {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.vendor} onChange={(e) => setV({ ...v, vendor: e.target.value })} />}
          </Field>
          <Field label="Order number">{(id) => <Input id={id} maxLength={100} value={v.orderRef} onChange={(e) => setV({ ...v, orderRef: e.target.value })} />}</Field>
          <Field label="From" required>
            {(id) => <Input id={id} type="date" required value={v.startsOn} onChange={(e) => setV({ ...v, startsOn: e.target.value })} />}
          </Field>
          <Field label="To" required>
            {(id) => <Input id={id} type="date" required min={v.startsOn} value={v.endsOn} onChange={(e) => setV({ ...v, endsOn: e.target.value })} />}
          </Field>
          <Field label="Frequency" required>
            {(id) => (
              <Select id={id} value={v.frequency} onChange={(e) => setV({ ...v, frequency: e.target.value })}>
                {Object.entries(FREQUENCY).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="First issue due" hint="The start of the period if left empty.">
            {(id) => <Input id={id} type="date" min={v.startsOn} max={v.endsOn} value={v.firstIssueOn} onChange={(e) => setV({ ...v, firstIssueOn: e.target.value })} />}
          </Field>
          <Field label="Copies">{(id) => <Input id={id} type="number" min={1} max={50} value={v.copies} onChange={(e) => setV({ ...v, copies: e.target.value })} />}</Field>
          <Field label="Cost (₹)">{(id) => <Input id={id} type="number" min={0} step="0.01" value={v.cost} onChange={(e) => setV({ ...v, cost: e.target.value })} />}</Field>
          <Field label="Claim after (days)" hint="Days after an issue was due before it is claimed.">
            {(id) => <Input id={id} type="number" min={0} max={365} value={v.graceDays} onChange={(e) => setV({ ...v, graceDays: e.target.value })} />}
          </Field>
        </div>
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
