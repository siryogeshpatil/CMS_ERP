'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';

interface VisitRow {
  id: string;
  title: string;
  frameworkName: string;
  body: string;
  startsOn: string;
  endsOn: string;
  status: 'planned' | 'completed' | 'cancelled';
  members: number;
  sessions: number;
}
const VISIT_STATUS: Record<VisitRow['status'], string> = { planned: 'Planned', completed: 'Completed', cancelled: 'Cancelled' };

export default function PeerVisitsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const list = useResource<{ data: VisitRow[]; canManage: boolean }>(institutionId ? `/accreditation/visits?institutionId=${institutionId}` : null);
  const [creating, setCreating] = useState(false);
  const rows = list.data?.data ?? [];
  return (
    <div>
      <PageHeader
        title="Peer-team visits"
        description="Plan the visit of an accrediting body's peer or expert team: the team, and the day-wise schedule of presentations, meetings and department visits that goes to them and to departments."
        actions={
          list.data?.canManage ? (
            <Button onClick={() => setCreating(true)} disabled={!institutionId}>
              New visit
            </Button>
          ) : null
        }
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No peer-team visits planned yet" /> : null}
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Visit</th>
                <th className="px-4 py-2">Dates</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Team</th>
                <th className="px-4 py-2">Sessions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((v) => (
                <tr key={v.id} aria-label={v.title}>
                  <td className="px-4 py-2">
                    <Link href={`/peer-visits/${v.id}`} className="font-medium text-brand underline">
                      {v.title}
                    </Link>
                    <p className="text-muted">
                      {v.frameworkName} ({v.body})
                    </p>
                  </td>
                  <td className="px-4 py-2">{v.startsOn === v.endsOn ? v.startsOn : `${v.startsOn} to ${v.endsOn}`}</td>
                  <td className="px-4 py-2">
                    <Badge tone={v.status === 'completed' ? 'good' : 'neutral'}>{VISIT_STATUS[v.status]}</Badge>
                  </td>
                  <td className="px-4 py-2">{v.members}</td>
                  <td className="px-4 py-2">{v.sessions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <NewVisitDialog open={creating} institutionId={institutionId} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewVisitDialog({ open, institutionId, onClose }: { open: boolean; institutionId: string; onClose: () => void }) {
  const router = useRouter();
  const frameworks = useResource<{ data: { id: string; name: string; body: string }[] }>(open && institutionId ? `/accreditation/frameworks?institutionId=${institutionId}` : null);
  const [v, setV] = useState({ frameworkId: '', title: '', startsOn: '', endsOn: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const x = await api<{ id: string }>('POST', '/accreditation/visits', { body: { institutionId, ...v, title: v.title.trim(), endsOn: v.endsOn || v.startsOn } });
      router.push(`/peer-visits/${x.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New peer-team visit" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Framework" required>
          {(id) => (
            <Select id={id} required value={v.frameworkId} onChange={(e) => setV({ ...v, frameworkId: e.target.value })}>
              <option value="">Select…</option>
              {(frameworks.data?.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.body})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={3} maxLength={200} placeholder="For example: NAAC cycle 3 peer team visit" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" required>
            {(id) => <Input id={id} type="date" required value={v.startsOn} onChange={(e) => setV({ ...v, startsOn: e.target.value })} />}
          </Field>
          <Field label="To" hint="Leave empty for a one-day visit.">
            {(id) => <Input id={id} type="date" min={v.startsOn} value={v.endsOn} onChange={(e) => setV({ ...v, endsOn: e.target.value })} />}
          </Field>
        </div>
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
