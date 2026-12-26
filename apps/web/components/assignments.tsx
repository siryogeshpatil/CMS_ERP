'use client';

import { useState } from 'react';
import { api, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';
import { errorText, useResource } from './academics';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from './ui';

export interface Assignment {
  id: string;
  version: number;
  title: string;
  instructions: string;
  maxMarks: string;
  opensAt: string;
  dueAt: string;
  lateUntil: string | null;
  latePenaltyPercent: string;
  /** Hours before the due time to remind students who have not handed in; null for none. */
  remindHours: number | null;
  reminders: { sentAt: string; dueAt: string; students: number }[];
  /** Files from the teacher. */
  attachments: { id: string; name: string; kind: string; sizeBytes: number }[];
  allowText: boolean;
  maxFiles: number;
  maxFileMb: number;
  fileKinds: string[];
  status: string;
  publishedAt: string | null;
  teachingAssignmentId: string;
  termLabel: string;
  batchCode: string;
  divisionCode: string | null;
  subjectCode: string;
  subjectName: string;
  facultyUserId: string;
  facultyName: string;
  onRoll: number;
  submitted: number;
  marked: number;
  returned: number;
  canManage?: boolean;
}

export const FILE_KINDS: [string, string][] = [
  ['pdf', 'PDF'],
  ['docx', 'Word'],
  ['xlsx', 'Excel'],
  ['pptx', 'PowerPoint'],
  ['odt', 'OpenDocument text'],
  ['png', 'PNG image'],
  ['jpg', 'JPEG image'],
  ['txt', 'Plain text'],
  ['zip', 'Zip'],
];
export const kindName = (k: string) => FILE_KINDS.find(([x]) => x === k)?.[1] ?? k;

export const assignmentLabels: Record<string, [string, 'neutral' | 'good' | 'warn' | 'bad']> = {
  draft: ['Draft', 'warn'],
  published: ['Published', 'good'],
  closed: ['Closed', 'neutral'],
};
export function AssignmentBadge({ status }: { status: string }) {
  const [label, tone] = assignmentLabels[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

export const submissionLabels: Record<string, [string, 'neutral' | 'good' | 'warn' | 'bad']> = {
  submitted: ['Handed in', 'warn'],
  graded: ['Marked', 'neutral'],
  returned: ['Returned', 'good'],
};
export function SubmissionBadge({ status }: { status: string | null }) {
  if (!status) return <Badge tone="bad">Not handed in</Badge>;
  const [label, tone] = submissionLabels[status] ?? [status, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

export const classLabel = (c: { subjectCode: string; subjectName?: string; batchCode: string; divisionCode: string | null; termLabel: string }) =>
  `${c.subjectCode}${c.subjectName ? ` ${c.subjectName}` : ''} · ${c.batchCode}${c.divisionCode ? ` ${c.divisionCode}` : ''} · ${c.termLabel}`;

export const when = (ts: string | null) => (ts ? new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** ISO time to the value of a datetime-local input, in the browser's time zone. */
const toLocal = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

interface TeachingClass {
  id: string;
  termLabel: string;
  batchCode: string;
  divisionCode: string | null;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  status: string;
}

/** New or edit (draft: everything; published: title, instructions, times and penalty). */
export function AssignmentDialog({
  open,
  existing,
  onClose,
  onDone,
}: {
  open: boolean;
  existing?: Assignment;
  onClose: () => void;
  onDone: (a: Assignment) => void;
}) {
  const { can } = useSession();
  const any = can('asg.assignment.manage_any');
  const classes = useResource<Page<TeachingClass>>(open && !existing ? `/teaching-assignments?status=active&limit=200${any ? '' : '&mine=true'}` : null);
  const locked = !!existing && existing.status !== 'draft';
  const [v, setV] = useState<Record<string, string | boolean | string[]>>({});
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(
        existing
          ? {
              title: existing.title, instructions: existing.instructions, maxMarks: String(Number(existing.maxMarks)),
              opensAt: toLocal(existing.opensAt), dueAt: toLocal(existing.dueAt), lateUntil: toLocal(existing.lateUntil),
              latePenaltyPercent: String(Number(existing.latePenaltyPercent)), remindHours: existing.remindHours ? String(existing.remindHours) : '',
              allowText: existing.allowText,
              maxFiles: String(existing.maxFiles), maxFileMb: String(existing.maxFileMb), fileKinds: existing.fileKinds,
            }
          : { teachingAssignmentId: '', title: '', instructions: '', maxMarks: '10', opensAt: toLocal(new Date().toISOString()), dueAt: '', lateUntil: '',
              latePenaltyPercent: '0', remindHours: '24', allowText: true, maxFiles: '1', maxFileMb: '10', fileKinds: ['pdf'] },
      );
    }
  }
  const set = (k: string, x: string | boolean | string[]) => setV((o) => ({ ...o, [k]: x }));
  const s = (k: string) => String(v[k] ?? '');
  const kinds = (v.fileKinds as string[] | undefined) ?? [];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      title: s('title'),
      instructions: s('instructions'),
      dueAt: fromLocal(s('dueAt')),
      lateUntil: fromLocal(s('lateUntil')),
      latePenaltyPercent: Number(s('latePenaltyPercent') || 0),
      remindHours: s('remindHours') ? Number(s('remindHours')) : null,
    };
    if (!locked) {
      const files = Number(s('maxFiles') || 0);
      Object.assign(body, {
        maxMarks: Number(s('maxMarks')),
        opensAt: fromLocal(s('opensAt')),
        allowText: !!v.allowText,
        maxFiles: files,
        maxFileMb: Number(s('maxFileMb') || 10),
        fileKinds: files ? kinds : [],
      });
    }
    try {
      const out = existing
        ? await api<Assignment>('PATCH', `/assignments/${existing.id}`, { body, ifMatch: existing.version })
        : await post<Assignment>('/assignments', { ...body, teachingAssignmentId: s('teachingAssignmentId') });
      onDone(out);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={existing ? 'Edit assignment' : 'New assignment'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {locked ? <Alert tone="info">This assignment is published, so the marks, opening time and what students may hand in stay as they are.</Alert> : null}
        {!existing ? (
          <Field label="Class" required>
            {(id) => (
              <Select id={id} required value={s('teachingAssignmentId')} onChange={(e) => set('teachingAssignmentId', e.target.value)}>
                <option value="">{classes.data ? 'Select a class you teach…' : 'Loading…'}</option>
                {classes.data?.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {classLabel(c)}
                    {any ? ` · ${c.facultyName}` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={s('title')} onChange={(e) => set('title', e.target.value)} />}
        </Field>
        <Field label="Instructions">
          {(id) => <Textarea id={id} rows={5} maxLength={20000} value={s('instructions')} onChange={(e) => set('instructions', e.target.value)} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Maximum marks" required>
            {(id) => <Input id={id} type="number" min={0.01} step={0.01} required disabled={locked} value={s('maxMarks')} onChange={(e) => set('maxMarks', e.target.value)} />}
          </Field>
          <Field label="Opens at" required>
            {(id) => <Input id={id} type="datetime-local" required disabled={locked} value={s('opensAt')} onChange={(e) => set('opensAt', e.target.value)} />}
          </Field>
          <Field label="Due at" required>
            {(id) => <Input id={id} type="datetime-local" required value={s('dueAt')} onChange={(e) => set('dueAt', e.target.value)} />}
          </Field>
          <Field label="Late work accepted until" hint="Leave empty to refuse late work.">
            {(id) => <Input id={id} type="datetime-local" value={s('lateUntil')} onChange={(e) => set('lateUntil', e.target.value)} />}
          </Field>
          <Field label="Late penalty (%)" hint="Taken off the marks of late work.">
            {(id) => <Input id={id} type="number" min={0} max={100} step={0.01} value={s('latePenaltyPercent')} onChange={(e) => set('latePenaltyPercent', e.target.value)} />}
          </Field>
          <Field label="Remind students (hours before due)" hint="Students who have not handed in by then are reminded. Leave empty for no reminder.">
            {(id) => <Input id={id} type="number" min={1} max={168} step={1} value={s('remindHours')} onChange={(e) => set('remindHours', e.target.value)} />}
          </Field>
        </div>
        <fieldset className="space-y-3 rounded-md border border-line p-3" disabled={locked}>
          <legend className="px-1 text-sm font-medium">What students hand in</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!v.allowText} onChange={(e) => set('allowText', e.target.checked)} />
            A typed answer
          </label>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Files (at most)">
              {(id) => <Input id={id} type="number" min={0} max={10} value={s('maxFiles')} onChange={(e) => set('maxFiles', e.target.value)} />}
            </Field>
            <Field label="Largest file (MB)">
              {(id) => <Input id={id} type="number" min={1} max={50} value={s('maxFileMb')} onChange={(e) => set('maxFileMb', e.target.value)} />}
            </Field>
          </div>
          {Number(s('maxFiles') || 0) > 0 ? (
            <div role="group" aria-label="File types" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
              {FILE_KINDS.map(([k, label]) => (
                <label key={k} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={kinds.includes(k)}
                    onChange={(e) => set('fileKinds', e.target.checked ? [...kinds, k] : kinds.filter((x) => x !== k))}
                  />
                  {label}
                </label>
              ))}
            </div>
          ) : null}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            {existing ? 'Save' : 'Create draft'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
