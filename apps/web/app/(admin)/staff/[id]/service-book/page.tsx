'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

const KIND = {
  appointment: 'Appointment', probation: 'Probation', confirmation: 'Confirmation', promotion: 'Promotion', increment: 'Increment',
  pay_revision: 'Pay revision', transfer: 'Transfer', deputation: 'Deputation', suspension: 'Suspension', reinstatement: 'Reinstatement',
  penalty: 'Penalty', award: 'Award', other: 'Other',
} as const;
type Kind = keyof typeof KIND | 'correction';
interface Entry {
  source: 'entry' | 'record';
  id: string;
  version?: number;
  kind?: Kind;
  title: string;
  effectiveOn: string;
  orderRef: string | null;
  orderDate: string | null;
  particulars: string;
  correctsId?: string | null;
  attestedAt: string | null;
  attestedBy: string | null;
  writtenBy?: string;
  writtenByMe?: boolean;
}
interface Book {
  staff: { id: string; name: string; employeeCode: string; designation: string; departmentName: string | null; institutionName: string; joinedOn: string };
  timeline: Entry[];
  qualifications: { degree: string; subject: string | null; awardedBy: string; year: number }[];
  leave: { leaveYear: number; typeName: string; days: number }[];
  canManage: boolean;
}

export default function ServiceBookPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Book>(`/staff/${id}/service-book`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const [correcting, setCorrecting] = useState<Entry | null>(null);
  const b = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!b) return <p className="text-sm text-muted">Loading…</p>;
  const run = async (fn: () => Promise<Book>) => {
    setBusy(true);
    setError(null);
    try {
      r.setData(await fn());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const s = b.staff;
  const titleOf = (eid: string) => b.timeline.find((e) => e.id === eid);
  return (
    <div className="space-y-6">
      <PageHeader
        title={`Service book: ${s.name}`}
        description={`${s.employeeCode} · ${s.designation}${s.departmentName ? `, ${s.departmentName}` : ''} · ${s.institutionName}`}
        actions={b.canManage ? <Button onClick={() => setEditing('new')}>Add an entry</Button> : undefined}
      />
      <p className="text-sm">
        <Link href={`/staff/${id}`} className="text-brand underline">
          Back to {s.name}
        </Link>
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <p className="text-sm text-muted">
        Another member of the HR office attests each entry, as the head of office signs a paper service book. An attested entry never changes; a mistake in one is put right with a correction entry.
      </p>
      <section aria-label="Service entries" className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="bg-surface text-left text-muted">
            <tr>
              <th className="px-4 py-2">With effect from</th>
              <th className="px-4 py-2">Entry</th>
              <th className="px-4 py-2">Order</th>
              <th className="px-4 py-2">Particulars</th>
              <th className="px-4 py-2">Attested</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {b.timeline.map((e) => (
              <tr key={e.id} aria-label={`${e.title} ${e.effectiveOn}`}>
                <td className="px-4 py-2 whitespace-nowrap">{e.effectiveOn}</td>
                <td className="px-4 py-2">
                  {e.title}
                  {e.correctsId ? <p className="text-muted">of the {titleOf(e.correctsId)?.title.toLowerCase()} entry of {titleOf(e.correctsId)?.effectiveOn}</p> : null}
                </td>
                <td className="px-4 py-2">
                  {e.orderRef ?? '—'}
                  {e.orderDate ? <p className="text-muted">dated {e.orderDate}</p> : null}
                </td>
                <td className="px-4 py-2 whitespace-pre-line">{e.particulars}</td>
                <td className="px-4 py-2">
                  {e.source === 'record' ? (
                    <span className="text-muted">From the staff record</span>
                  ) : e.attestedAt ? (
                    <>
                      <Badge tone="good">Attested</Badge>
                      <p className="text-muted">
                        {e.attestedBy}, {new Date(e.attestedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                      </p>
                    </>
                  ) : (
                    <>
                      <Badge tone="warn">Not attested</Badge>
                      {e.writtenBy ? <p className="text-muted">written by {e.writtenBy}</p> : null}
                    </>
                  )}
                </td>
                <td className="px-4 py-2 text-right whitespace-nowrap">
                  {b.canManage && e.source === 'entry' && !e.attestedAt ? (
                    <>
                      {e.writtenByMe ? (
                        <span className="mr-2 text-muted">Someone else attests</span>
                      ) : (
                        <Button busy={busy} onClick={() => run(() => api<Book>('POST', `/service-entries/${e.id}/attest`, { ifMatch: e.version }))}>
                          Attest
                        </Button>
                      )}
                      <Button variant="ghost" onClick={() => setEditing(e)}>
                        Edit
                      </Button>
                      <Button variant="ghost" disabled={busy} onClick={() => run(() => api<Book>('DELETE', `/service-entries/${e.id}`, { ifMatch: e.version }))}>
                        Remove
                      </Button>
                    </>
                  ) : null}
                  {b.canManage && e.source === 'entry' && e.attestedAt && e.kind !== 'correction' ? (
                    <Button variant="ghost" onClick={() => setCorrecting(e)}>
                      Correct
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section aria-label="Qualifications and leave" className="grid gap-4 text-sm md:grid-cols-2">
        <div className="rounded-lg border border-line bg-white p-4">
          <h2 className="mb-1 font-semibold text-navy">Verified qualifications</h2>
          {b.qualifications.length ? (
            <ul className="list-disc pl-5">
              {b.qualifications.map((q, i) => (
                <li key={i}>
                  {q.degree}
                  {q.subject ? ` (${q.subject})` : ''}, {q.awardedBy}, {q.year}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">None verified yet.</p>
          )}
        </div>
        <div className="rounded-lg border border-line bg-white p-4">
          <h2 className="mb-1 font-semibold text-navy">Leave taken</h2>
          {b.leave.length ? (
            <ul className="list-disc pl-5">
              {b.leave.map((l, i) => (
                <li key={i}>
                  {l.leaveYear}: {l.days} days {l.typeName}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">No approved leave.</p>
          )}
        </div>
      </section>
      <div className="flex gap-3 text-sm">
        {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
          <a key={f} className="font-medium text-brand underline" href={`/api/v1/staff/${id}/service-book?format=${f}`}>
            Download {f.toUpperCase()}
          </a>
        ))}
      </div>
      <EntryDialog
        entry={editing ?? (correcting ? 'new' : null)}
        corrects={correcting}
        onClose={() => (setEditing(null), setCorrecting(null))}
        onSave={(v) =>
          (editing && editing !== 'new'
            ? api<Book>('PATCH', `/service-entries/${editing.id}`, { body: { effectiveOn: v.effectiveOn, orderRef: v.orderRef, orderDate: v.orderDate, particulars: v.particulars }, ifMatch: editing.version })
            : api<Book>('POST', `/staff/${id}/service-book`, { body: { ...v, correctsId: correcting?.id ?? null, kind: correcting ? 'correction' : v.kind } })
          ).then((next) => (r.setData(next), setEditing(null), setCorrecting(null)))
        }
      />
    </div>
  );
}

function EntryDialog({
  entry,
  corrects,
  onClose,
  onSave,
}: {
  entry: Entry | 'new' | null;
  corrects: Entry | null;
  onClose: () => void;
  onSave: (v: { kind: Kind; effectiveOn: string; orderRef: string | null; orderDate: string | null; particulars: string }) => Promise<unknown>;
}) {
  const open = entry !== null;
  const blank = () =>
    entry && entry !== 'new'
      ? { kind: entry.kind ?? 'other', effectiveOn: entry.effectiveOn, orderRef: entry.orderRef ?? '', orderDate: entry.orderDate ?? '', particulars: entry.particulars }
      : { kind: 'appointment' as Kind, effectiveOn: corrects?.effectiveOn ?? '', orderRef: '', orderDate: '', particulars: '' };
  const [v, setV] = useState(blank);
  const [was, setWas] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = open ? (entry === 'new' ? `new:${corrects?.id ?? ''}` : entry.id) : null;
  if (key !== was) {
    setWas(key);
    if (open) {
      setV(blank());
      setError(null);
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave({ kind: v.kind, effectiveOn: v.effectiveOn, orderRef: v.orderRef.trim() || null, orderDate: v.orderDate || null, particulars: v.particulars.trim() });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const title = corrects ? `Correct the ${corrects.title.toLowerCase()} entry` : entry && entry !== 'new' ? 'Edit the entry' : 'Add an entry';
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {corrects ? <p className="text-sm text-muted">The attested entry stays as it is; this entry records what is right.</p> : null}
        <div className="grid grid-cols-2 gap-3">
          {!corrects && entry === 'new' ? (
            <Field label="Kind" required>
              {(id) => (
                <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as Kind })}>
                  {Object.entries(KIND).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          <Field label="With effect from" required>
            {(id) => <Input id={id} type="date" required value={v.effectiveOn} onChange={(e) => setV({ ...v, effectiveOn: e.target.value })} />}
          </Field>
          <Field label="Order number">{(id) => <Input id={id} maxLength={100} value={v.orderRef} onChange={(e) => setV({ ...v, orderRef: e.target.value })} />}</Field>
          <Field label="Order date">{(id) => <Input id={id} type="date" value={v.orderDate} onChange={(e) => setV({ ...v, orderDate: e.target.value })} />}</Field>
        </div>
        <Field label="Particulars" required>
          {(id) => <Textarea id={id} rows={3} required minLength={3} maxLength={2000} value={v.particulars} onChange={(e) => setV({ ...v, particulars: e.target.value })} />}
        </Field>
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
