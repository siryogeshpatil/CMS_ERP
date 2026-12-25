'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { todayIn } from '@/lib/dates';
import { post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Delegation {
  id: string;
  delegatorId: string;
  delegatorName: string;
  delegateId: string;
  delegateName: string;
  startsOn: string;
  endsOn: string;
  note: string;
  status: 'active' | 'upcoming' | 'over' | 'ended';
}
const STATUS: Record<Delegation['status'], ['good' | 'warn' | 'neutral', string]> = {
  active: ['good', 'In effect'],
  upcoming: ['warn', 'Upcoming'],
  over: ['neutral', 'Over'],
  ended: ['neutral', 'Ended early'],
};

/** Hand approval steps to a colleague while away; they decide them on your behalf until the end date. */
export default function StandInsPage() {
  const { me, can } = useSession();
  const { institutionId, timezone, picker } = useInstitutionChoice();
  const list = useResource<{ data: Delegation[] }>(institutionId ? `/delegations?institutionId=${institutionId}` : null);
  const staff = useResource<{ data: { id: string; name: string }[] }>(institutionId ? `/delegations/staff?institutionId=${institutionId}` : null);
  const manage = can('wfl.workflow.manage');
  const today = todayIn(timezone);
  const [v, setV] = useState({ delegatorId: '', delegateId: '', startsOn: '', endsOn: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const d = await post<Delegation>('/delegations', {
        institutionId,
        ...(manage && v.delegatorId ? { delegatorId: v.delegatorId } : {}),
        delegateId: v.delegateId,
        startsOn: v.startsOn || today,
        endsOn: v.endsOn,
        note: v.note.trim(),
      });
      setNotice(`${d.delegateName} will decide ${d.delegatorId === me.user.id ? 'your' : `${d.delegatorName}'s`} approval steps from ${d.startsOn} to ${d.endsOn}.`);
      setV({ delegatorId: '', delegateId: '', startsOn: '', endsOn: '', note: '' });
      list.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const end = async (d: Delegation) => {
    setError(null);
    try {
      await post(`/delegations/${d.id}/end`);
      list.reload();
    } catch (err) {
      setError(errorText(err));
    }
  };
  const people = staff.data?.data ?? [];

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Stand-ins"
        description="Away for a while? Name a colleague to decide your approval steps until you are back. You can still decide them yourself, and each decision they take is recorded as on your behalf."
      />
      {picker}
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {institutionId ? (
        <form onSubmit={save} aria-label="New stand-in" className="mb-6 grid gap-3 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-2">
          {manage ? (
            <Field label="Whose approvals" hint="Leave as yourself, or choose someone who is suddenly away">
              {(id) => (
                <Select id={id} value={v.delegatorId} onChange={(e) => setV({ ...v, delegatorId: e.target.value })}>
                  <option value="">Mine</option>
                  {people
                    .filter((p) => p.id !== me.user.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          ) : null}
          <Field label="Stand-in" required>
            {(id) => (
              <Select id={id} required value={v.delegateId} onChange={(e) => setV({ ...v, delegateId: e.target.value })}>
                <option value="">Choose a colleague…</option>
                {people
                  .filter((p) => p.id !== (v.delegatorId || me.user.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="From" hint="Today if left empty">
            {(id) => <Input id={id} type="date" min={today} value={v.startsOn} onChange={(e) => setV({ ...v, startsOn: e.target.value })} />}
          </Field>
          <Field label="Until" required>
            {(id) => <Input id={id} type="date" required min={v.startsOn || today} value={v.endsOn} onChange={(e) => setV({ ...v, endsOn: e.target.value })} />}
          </Field>
          <div className="md:col-span-2">
            <Field label="Note">{(id) => <Textarea id={id} rows={2} maxLength={500} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
          </div>
          <div>
            <Button type="submit" busy={busy}>
              Hand over
            </Button>
          </div>
        </form>
      ) : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !institutionId ? null : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No stand-ins" />
      ) : (
        <ul aria-label="Stand-ins" className="divide-y divide-line rounded-lg border border-line bg-white">
          {list.data.data.map((d) => (
            <li key={d.id} aria-label={`${d.delegateName} for ${d.delegatorName}`} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
              <div>
                <p className="font-medium">
                  {d.delegateName} stands in for {d.delegatorName} <Badge tone={STATUS[d.status][0]}>{STATUS[d.status][1]}</Badge>
                </p>
                <p className="text-muted">
                  {d.startsOn} to {d.endsOn}
                  {d.note ? ` · ${d.note}` : ''}
                </p>
              </div>
              {d.status === 'active' || d.status === 'upcoming' ? (
                <Button variant="secondary" onClick={() => end(d)}>
                  End now
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
