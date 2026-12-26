'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog, numOrNull, orNull } from '@/components/form-dialog';
import { classLabel, kindLabels } from '@/components/teaching';
import { PlanBadge, type PlanProgress, type PlanStatus, progressText } from '@/components/teaching-plans';
import { Alert, Badge, Button, Dialog, EmptyState, Field, PageHeader, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Item {
  id: string;
  version: number;
  seq: number;
  topicId: string | null;
  topicTitle: string | null;
  unitNo: number | null;
  unitTitle: string | null;
  title: string;
  plannedOn: string;
  lectures: number;
  method: string;
  notes: string;
  lecturesTaken: number;
  coveredOn: string | null;
  lastOn: string | null;
}

interface Detail {
  assignment: {
    id: string;
    subjectCode: string;
    subjectName: string;
    kind: string;
    batchCode: string;
    divisionCode: string | null;
    termLabel: string;
    facultyName: string;
    termStartDate: string;
    termEndDate: string;
  };
  plan: { id: string; version: number; status: PlanStatus; submittedAt: string | null; decidedAt: string | null; decidedBy: string | null; decisionNote: string | null } | null;
  items: Item[];
  progress: (PlanProgress & { unplannedLectures: number }) | null;
  syllabus: { id: string; seqNo: number; title: string; topics: { id: string; seqNo: number; title: string }[] }[];
  /** Earlier plans of the subject this one can start from, while it has no entries. */
  copySources: { id: string; term: string; termStartDate: string; batch: string; teacher: string | null; status: PlanStatus; entries: number }[];
  canEdit: boolean;
  canSubmit: boolean;
  canRevise: boolean;
  canApprove: boolean;
}

const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const today = () => new Date().toLocaleDateString('en-CA');

export default function TeachingPlanPage() {
  const { assignmentId } = useParams<{ assignmentId: string }>();
  const r = useResource<Detail>(`/teaching-assignments/${assignmentId}/plan`);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const [returning, setReturning] = useState(false);
  const d = r.data;
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (r.error) return <Alert>{r.error.status === 404 ? 'This class does not exist or is outside your access.' : errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const a = d.assignment;
  const p = d.plan;
  const topics = d.syllabus.flatMap((u) => u.topics.map((t) => ({ value: t.id, label: `Unit ${u.seqNo} · ${t.title}` })));
  const editItem = editing && editing !== 'new' ? editing : null;
  const now = today();
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/teaching-plans" className="text-brand hover:underline">
          Teaching plans
        </Link>
      </p>
      <PageHeader
        title={`${a.subjectCode} ${kindLabels[a.kind] ?? a.kind} · ${a.subjectName}`}
        description={`${classLabel(a)} · ${a.termLabel} (${fmt(a.termStartDate)} to ${fmt(a.termEndDate)}) · ${a.facultyName}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <PlanBadge status={p?.status ?? 'none'} />
            {!p && d.canEdit ? <Button onClick={() => void act(() => api('POST', `/teaching-assignments/${assignmentId}/plan`, { body: {} }))}>Start the plan</Button> : null}
            {d.canSubmit ? <Button onClick={() => void act(() => api('POST', `/teaching-plans/${p!.id}/submit`, { ifMatch: p!.version }))}>Submit for approval</Button> : null}
            {d.canRevise ? (
              <Button variant="secondary" onClick={() => void act(() => api('POST', `/teaching-plans/${p!.id}/revise`, { ifMatch: p!.version }))}>
                Revise
              </Button>
            ) : null}
            {d.canApprove ? (
              <>
                <Button onClick={() => void act(() => api('POST', `/teaching-plans/${p!.id}/approve`, { ifMatch: p!.version }))}>Approve</Button>
                <Button variant="secondary" onClick={() => setReturning(true)}>
                  Return for changes
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {p?.status === 'returned' && p.decisionNote ? (
        <div className="mb-4">
          <Alert tone="warning">
            Returned by {p.decidedBy}: {p.decisionNote}
          </Alert>
        </div>
      ) : null}
      {p?.status === 'approved' ? (
        <p className="mb-4 text-sm text-muted">
          Approved by {p.decidedBy} on {new Date(p.decidedAt!).toLocaleDateString('en-IN', { dateStyle: 'medium' })}. Revise it to make changes; it then needs approving again.
        </p>
      ) : null}
      {!p ? <EmptyState title={d.canEdit ? 'No plan yet. Start it, then add what you will teach and when.' : 'The teacher has not started a plan for this class yet.'} /> : null}
      {d.copySources.length ? (
        <section aria-label="Start from an earlier plan" className="mb-4 rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="font-semibold text-navy">Start from an earlier plan</h2>
          <p className="mb-2 text-muted">Copies its entries, topics, lectures, methods and notes. Each date moves by the gap between the two terms and stays within this term; change anything afterwards.</p>
          <ul className="divide-y divide-line">
            {d.copySources.map((src) => (
              <li key={src.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {src.term} (from {fmt(src.termStartDate)}) · {src.batch} · {src.teacher ?? 'no teacher'} · {src.entries} {src.entries === 1 ? 'entry' : 'entries'}
                </span>
                <Button variant="secondary" onClick={() => void act(() => api('POST', `/teaching-assignments/${assignmentId}/plan/copy`, { body: { fromPlanId: src.id } }))}>
                  Copy this plan
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {p ? (
        <section aria-label="Progress" className="mb-4 rounded-lg border border-line bg-white px-4 py-3 text-sm">
          <p className={d.progress?.behind ? 'font-medium text-danger' : 'font-medium text-navy'}>{progressText(d.progress)}</p>
          <p className="text-muted">
            {d.progress?.lecturesPlanned ?? 0} lectures planned.
            {d.progress?.unplannedLectures ? ` ${d.progress.unplannedLectures} lectures taken are not marked against an entry.` : ''} Mark a lecture against an entry when you take its attendance.
          </p>
        </section>
      ) : null}
      {p ? (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">#</th>
                <th className="px-4 py-2">What</th>
                <th className="px-4 py-2">Planned for</th>
                <th className="px-4 py-2">Lectures</th>
                <th className="px-4 py-2">How</th>
                <th className="px-4 py-2">Covered</th>
                {d.canEdit ? <th className="px-4 py-2"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.items.map((i, n) => (
                <tr key={i.id} aria-label={`Entry ${i.seq}: ${i.title}`}>
                  <td className="px-4 py-2">{i.seq}</td>
                  <td className="px-4 py-2">
                    <p className="font-medium">{i.title}</p>
                    {i.unitNo ? <p className="text-muted">Unit {i.unitNo} · {i.unitTitle}{i.topicTitle !== i.title ? ` · ${i.topicTitle}` : ''}</p> : null}
                    {i.notes ? <p className="whitespace-pre-line text-muted">{i.notes}</p> : null}
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">{fmt(i.plannedOn)}</td>
                  <td className="px-4 py-2">{i.lectures}</td>
                  <td className="px-4 py-2">{i.method}</td>
                  <td className="px-4 py-2">
                    {i.coveredOn ? (
                      <span>
                        <Badge tone="good">Covered</Badge> {fmt(i.coveredOn)}
                        {i.lecturesTaken > 1 ? ` (${i.lecturesTaken} lectures)` : ''}
                      </span>
                    ) : i.plannedOn <= now ? (
                      <Badge tone="bad">Behind</Badge>
                    ) : (
                      <span className="text-muted">Due later</span>
                    )}
                  </td>
                  {d.canEdit ? (
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button variant="ghost" aria-label={`Move entry ${i.seq} up`} disabled={n === 0} onClick={() => void act(() => api('PATCH', `/teaching-plan-items/${i.id}`, { ifMatch: i.version, body: { seq: i.seq - 1 } }))}>
                          ↑
                        </Button>
                        <Button variant="ghost" aria-label={`Move entry ${i.seq} down`} disabled={n === d.items.length - 1} onClick={() => void act(() => api('PATCH', `/teaching-plan-items/${i.id}`, { ifMatch: i.version, body: { seq: i.seq + 1 } }))}>
                          ↓
                        </Button>
                        <Button variant="ghost" onClick={() => setEditing(i)}>
                          Edit
                        </Button>
                        <Button variant="ghost" onClick={() => void act(() => api('DELETE', `/teaching-plan-items/${i.id}`, { ifMatch: i.version }))}>
                          Remove
                        </Button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
              {!d.items.length ? (
                <tr>
                  <td colSpan={7} className="px-4 py-3 text-muted">
                    No entries yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {d.canEdit ? (
            <div className="border-t border-line px-4 py-3">
              <Button variant="secondary" onClick={() => setEditing('new')}>
                Add entry
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <FormDialog
        open={editing !== null}
        title={editItem ? `Edit entry ${editItem.seq}` : 'Add entry'}
        initial={
          editItem
            ? { topicId: editItem.topicId ?? '', title: editItem.title, plannedOn: editItem.plannedOn, lectures: String(editItem.lectures), method: editItem.method, notes: editItem.notes }
            : { lectures: '1' }
        }
        fields={[
          ...(topics.length ? [{ name: 'topicId', label: 'Syllabus topic', type: 'select' as const, options: [{ value: '', label: 'None (give a title)' }, ...topics] }] : []),
          { name: 'title', label: 'What will be taught', hint: topics.length ? "Leave blank to use the topic's title" : undefined },
          { name: 'plannedOn', label: 'Planned for', type: 'date', required: true, hint: `Within the term, ${fmt(a.termStartDate)} to ${fmt(a.termEndDate)}` },
          { name: 'lectures', label: 'Lectures', type: 'number', required: true },
          { name: 'method', label: 'How (lecture, tutorial, demonstration…)' },
          { name: 'notes', label: 'Notes', type: 'textarea' },
        ]}
        submit={(v) => {
          const body = {
            topicId: orNull(v.topicId),
            title: orNull(v.title) ?? undefined,
            plannedOn: v.plannedOn,
            lectures: numOrNull(v.lectures) ?? 1,
            method: (v.method ?? '').trim(),
            notes: (v.notes ?? '').trim(),
          };
          return editItem
            ? api('PATCH', `/teaching-plan-items/${editItem.id}`, { ifMatch: editItem.version, body })
            : api('POST', `/teaching-plans/${p!.id}/items`, { body });
        }}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          r.reload();
        }}
      />
      {p ? <ReturnDialog open={returning} planId={p.id} version={p.version} onClose={() => setReturning(false)} onDone={() => { setReturning(false); r.reload(); }} /> : null}
    </div>
  );
}

function ReturnDialog({ open, planId, version, onClose, onDone }: { open: boolean; planId: string; version: number; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/teaching-plans/${planId}/return`, { ifMatch: version, body: { note: note.trim() } });
      setNote('');
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Return for changes" onClose={onClose}>
      <div className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="What should change" required>
          {(id) => <Textarea id={id} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={note.trim().length < 2} onClick={() => void send()}>
            Return the plan
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
