'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

interface MeetingRow {
  id: string;
  meetingDate: string;
  title: string;
  status: 'draft' | 'approved';
  actions: number;
  pending: number;
  overdue: number;
}

export default function IqacMeetingsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const list = useResource<{ data: MeetingRow[]; canManage: boolean }>(institutionId ? `/accreditation/iqac/meetings?institutionId=${institutionId}` : null);
  const [creating, setCreating] = useState(false);
  const [range, setRange] = useState({ from: '', to: '' });
  const rows = list.data?.data ?? [];
  const atrQuery = `institutionId=${institutionId}${range.from ? `&from=${range.from}` : ''}${range.to ? `&to=${range.to}` : ''}`;
  return (
    <div>
      <PageHeader
        title="IQAC meetings"
        description="The Internal Quality Assurance Cell's meetings: agenda, who attended, the minutes and the actions decided, with what was done on each for the action taken report."
        actions={
          list.data?.canManage ? (
            <Button onClick={() => setCreating(true)} disabled={!institutionId}>
              New meeting
            </Button>
          ) : null
        }
      />
      {picker}
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data && !rows.length ? <EmptyState title="No IQAC meetings recorded yet" /> : null}
      {rows.length ? (
        <div className="mb-6 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Date</th>
                <th className="px-4 py-2">Meeting</th>
                <th className="px-4 py-2">Minutes</th>
                <th className="px-4 py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((m) => (
                <tr key={m.id} aria-label={m.title}>
                  <td className="px-4 py-2">{m.meetingDate}</td>
                  <td className="px-4 py-2">
                    <Link href={`/iqac/${m.id}`} className="font-medium text-brand underline">
                      {m.title}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{m.status === 'approved' ? <Badge tone="good">Approved</Badge> : <Badge>Draft</Badge>}</td>
                  <td className="px-4 py-2">
                    {m.actions} ({m.pending} pending{m.overdue ? `, ${m.overdue} overdue` : ''})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {institutionId ? (
        <section aria-label="Action taken report" className="max-w-2xl rounded-lg border border-line bg-white p-4">
          <h2 className="mb-1 text-lg font-semibold text-navy">Action taken report</h2>
          <p className="mb-2 text-sm text-muted">Every action of the meetings with approved minutes in the period, and what was done on it.</p>
          <div className="mb-2 grid grid-cols-2 gap-3">
            <Field label="Meetings from">{(id) => <Input id={id} type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />}</Field>
            <Field label="Meetings to">{(id) => <Input id={id} type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />}</Field>
          </div>
          <div className="flex gap-3 text-sm">
            {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
              <a key={f} className="font-medium text-brand underline" href={`/api/v1/accreditation/iqac/atr?${atrQuery}&format=${f}`}>
                Download {f.toUpperCase()}
              </a>
            ))}
          </div>
        </section>
      ) : null}
      <NewMeetingDialog open={creating} institutionId={institutionId} onClose={() => setCreating(false)} />
    </div>
  );
}

function NewMeetingDialog({ open, institutionId, onClose }: { open: boolean; institutionId: string; onClose: () => void }) {
  const router = useRouter();
  const [v, setV] = useState({ meetingDate: '', title: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const m = await api<{ id: string }>('POST', '/accreditation/iqac/meetings', { body: { institutionId, ...v, title: v.title.trim() } });
      router.push(`/iqac/${m.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New IQAC meeting" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Date" required>
          {(id) => <Input id={id} type="date" required value={v.meetingDate} onChange={(e) => setV({ ...v, meetingDate: e.target.value })} />}
        </Field>
        <Field label="Title" required hint="For example: IQAC meeting 1 of 2026-27">
          {(id) => <Input id={id} required minLength={3} maxLength={200} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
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
