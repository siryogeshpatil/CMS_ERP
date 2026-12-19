'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InstitutionPicker, useInstitution, when } from '@/components/privacy';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Breach {
  id: string;
  version: number;
  title: string;
  description: string;
  discoveredAt: string;
  occurredFrom: string | null;
  occurredTo: string | null;
  dataCategories: string[];
  affectedCount: number | null;
  severity: 'low' | 'medium' | 'high';
  status: 'open' | 'contained' | 'closed';
  actionsTaken: string;
  boardNotifiedAt: string | null;
  principalsNotifiedAt: string | null;
  boardDueAt: string;
  boardOverdue: boolean;
  recordedBy: string | null;
}

/** A date-time input's value (local time) from an ISO time, and back. */
const local = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const iso = (v: string) => (v ? new Date(v).toISOString() : null);
const STATUS = { open: ['Open', 'bad'], contained: ['Contained', 'warn'], closed: ['Closed', 'good'] } as const;

export default function BreachesPage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const r = useResource<{ data: Breach[]; canManage: boolean }>(institutionId ? `/privacy-breaches?institutionId=${institutionId}` : null);
  const [editing, setEditing] = useState<Breach | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Personal data breaches"
        description="Every personal data breach: what happened, whose data, what was done, and when the Data Protection Board and the people affected were told. The Board is to be told within 72 hours of the breach becoming known."
        actions={r.data?.canManage ? <Button onClick={() => setEditing('new')}>Record a breach</Button> : null}
      />
      <div className="mb-4 max-w-md">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data && !r.data.data.length ? <EmptyState title="No breaches recorded" /> : null}
      {r.data?.data.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Breaches" className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                {['Breach', 'Found', 'People', 'Board told', 'Status', ''].map((h) => (
                  <th key={h} className="px-4 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.data.data.map((b) => (
                <tr key={b.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <span className="font-medium">{b.title}</span>
                    <span className="block text-xs text-muted">
                      {b.severity} severity · {b.dataCategories.join(', ')}
                    </span>
                  </td>
                  <td className="px-4 py-2">{when(b.discoveredAt)}</td>
                  <td className="px-4 py-2">{b.affectedCount ?? '—'}</td>
                  <td className="px-4 py-2">
                    {b.boardNotifiedAt ? when(b.boardNotifiedAt) : b.boardOverdue ? <Badge tone="bad">Overdue since {when(b.boardDueAt)}</Badge> : `Due by ${when(b.boardDueAt)}`}
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={STATUS[b.status][1]}>{STATUS[b.status][0]}</Badge>
                  </td>
                  <td className="px-4 py-2 text-right">
                    {r.data?.canManage && b.status !== 'closed' ? (
                      <Button variant="secondary" aria-label={`Update ${b.title}`} onClick={() => setEditing(b)}>
                        Update
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {editing ? (
        <BreachDialog
          institutionId={institutionId}
          breach={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            r.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function BreachDialog({ institutionId, breach, onClose, onSaved }: { institutionId: string; breach: Breach | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({
    title: breach?.title ?? '',
    description: breach?.description ?? '',
    discoveredAt: local(breach?.discoveredAt ?? null),
    occurredFrom: local(breach?.occurredFrom ?? null),
    occurredTo: local(breach?.occurredTo ?? null),
    dataCategories: breach?.dataCategories.join(', ') ?? '',
    affectedCount: breach?.affectedCount === null || breach?.affectedCount === undefined ? '' : String(breach.affectedCount),
    severity: breach?.severity ?? 'medium',
    actionsTaken: breach?.actionsTaken ?? '',
    status: breach?.status ?? 'open',
    boardNotifiedAt: local(breach?.boardNotifiedAt ?? null),
    principalsNotifiedAt: local(breach?.principalsNotifiedAt ?? null),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const base = {
      title: v.title,
      description: v.description,
      discoveredAt: iso(v.discoveredAt),
      occurredFrom: iso(v.occurredFrom),
      occurredTo: iso(v.occurredTo),
      dataCategories: v.dataCategories.split(',').map((x) => x.trim()).filter(Boolean),
      affectedCount: v.affectedCount === '' ? null : Number(v.affectedCount),
      severity: v.severity,
      actionsTaken: v.actionsTaken,
    };
    try {
      if (breach) {
        await api('PATCH', `/privacy-breaches/${breach.id}`, {
          ifMatch: breach.version,
          body: { ...base, status: v.status, boardNotifiedAt: iso(v.boardNotifiedAt), principalsNotifiedAt: iso(v.principalsNotifiedAt) },
        });
      } else {
        await api('POST', '/privacy-breaches', { body: { ...base, institutionId } });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open title={breach ? 'Update breach' : 'Record a breach'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-3">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={5} maxLength={200} value={v.title} onChange={(e) => set({ title: e.target.value })} />}
        </Field>
        <Field label="What happened" required>
          {(id) => <Textarea id={id} required minLength={10} maxLength={5000} rows={3} value={v.description} onChange={(e) => set({ description: e.target.value })} />}
        </Field>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Found at" required>
            {(id) => <Input id={id} type="datetime-local" required value={v.discoveredAt} onChange={(e) => set({ discoveredAt: e.target.value })} />}
          </Field>
          <Field label="Started">{(id) => <Input id={id} type="datetime-local" value={v.occurredFrom} onChange={(e) => set({ occurredFrom: e.target.value })} />}</Field>
          <Field label="Ended">{(id) => <Input id={id} type="datetime-local" value={v.occurredTo} onChange={(e) => set({ occurredTo: e.target.value })} />}</Field>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Data involved" required hint="Separated by commas, such as names, marks">
            {(id, d) => <Input id={id} aria-describedby={d} required value={v.dataCategories} onChange={(e) => set({ dataCategories: e.target.value })} />}
          </Field>
          <Field label="People affected">
            {(id) => <Input id={id} type="number" min={0} value={v.affectedCount} onChange={(e) => set({ affectedCount: e.target.value })} />}
          </Field>
          <Field label="Severity" required>
            {(id) => (
              <Select id={id} value={v.severity} onChange={(e) => set({ severity: e.target.value as Breach['severity'] })}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Actions taken">
          {(id) => <Textarea id={id} maxLength={5000} rows={3} value={v.actionsTaken} onChange={(e) => set({ actionsTaken: e.target.value })} />}
        </Field>
        {breach ? (
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Status" required hint="Closing needs the Board notification time and the actions taken.">
              {(id, d) => (
                <Select id={id} aria-describedby={d} value={v.status} onChange={(e) => set({ status: e.target.value as Breach['status'] })}>
                  <option value="open">Open</option>
                  <option value="contained">Contained</option>
                  <option value="closed">Closed</option>
                </Select>
              )}
            </Field>
            <Field label="Board told at">{(id) => <Input id={id} type="datetime-local" value={v.boardNotifiedAt} onChange={(e) => set({ boardNotifiedAt: e.target.value })} />}</Field>
            <Field label="People affected told at">
              {(id) => <Input id={id} type="datetime-local" value={v.principalsNotifiedAt} onChange={(e) => set({ principalsNotifiedAt: e.target.value })} />}
            </Field>
          </div>
        ) : null}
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
