'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { api, post, upload } from '@/lib/api';
import { errorText, useResource } from './academics';
import { rupees } from './fees';
import { when } from './exams';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Textarea } from './ui';

export type RequestStatus = 'in_progress' | 'approved' | 'rejected' | 'withdrawn';
export interface Step {
  seq: number;
  name: string;
  roleId: string;
  roleName: string;
  scope: 'department' | 'institution';
  slaHours: number;
  /** The step applies only to requests for at least this many rupees. */
  minAmount?: number | null;
  /** Once overdue, holders of this role can decide the step too. */
  escalateRoleId?: string | null;
  escalateRoleName?: string | null;
  /** The step applies only to leave of at least this many days. */
  minDays?: number | null;
  /** The step applies only to these leave types. */
  leaveTypeIds?: string[] | null;
  leaveTypeNames?: string[] | null;
  /** The step applies only to students of these reservation categories. */
  categoryIds?: string[] | null;
  categoryNames?: string[] | null;
  /** The step applies only to students of these programmes. */
  programmeIds?: string[] | null;
  programmeNames?: string[] | null;
  /** The step applies only to students in these years of study. */
  studyYears?: number[] | null;
}
export interface RequestRow {
  id: string;
  version: number;
  institutionName: string;
  typeName: string;
  title: string;
  details: string;
  status: RequestStatus;
  currentStep: number;
  stepCount: number;
  currentStepName: string | null;
  steps: Step[];
  dueAt: string | null;
  overdue: boolean;
  decidedAt: string | null;
  createdAt: string;
  requesterName: string;
  departmentName: string | null;
  /** The amount the request is for (fee relief), which decides the steps that apply. */
  amount?: number | null;
  /** The certificate or letter issued when the request was approved. */
  letter?: { number: string; title: string; issuedOn: string } | null;
}
interface Detail extends RequestRow {
  history: { id: string; action: string; step: number | null; comment: string | null; at: string; by: string | null; onBehalfOf?: string | null }[];
  assignees: string[];
  canAct: boolean;
  canWithdraw: boolean;
  canComment: boolean;
  files: { id: string; name: string; kind: string; sizeBytes: number; at: string }[];
  canAttach: boolean;
}

const LABEL: Record<RequestStatus, [string, 'warn' | 'good' | 'bad' | 'neutral']> = {
  in_progress: ['In progress', 'warn'],
  approved: ['Approved', 'good'],
  rejected: ['Not approved', 'bad'],
  withdrawn: ['Withdrawn', 'neutral'],
};

export function RequestBadge({ r }: { r: Pick<RequestRow, 'status' | 'overdue'> }) {
  const [label, tone] = LABEL[r.status];
  return (
    <span className="inline-flex gap-1">
      <Badge tone={tone}>{label}</Badge>
      {r.status === 'in_progress' && r.overdue ? <Badge tone="bad">Overdue</Badge> : null}
    </span>
  );
}

export const stepText = (r: RequestRow) =>
  r.status === 'in_progress' ? `Step ${r.currentStep} of ${r.stepCount}: ${r.currentStepName}` : `Decided ${when(r.decidedAt)}`;

/** A list of requests; each links to its page under `base`. */
export function RequestList({ rows, base, showRequester }: { rows: RequestRow[]; base: string; showRequester?: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted">Nothing here.</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-white">
      {rows.map((r) => (
        <li key={r.id} aria-label={r.title} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
          <div>
            <Link href={`${base}/${r.id}`} className="font-medium text-brand hover:underline">
              {r.title}
            </Link>
            <p className="text-xs text-muted">
              {r.typeName}
              {showRequester ? ` · ${r.requesterName}${r.departmentName ? `, ${r.departmentName}` : ''}` : ''} · {stepText(r)}
              {r.status === 'in_progress' && r.dueAt ? ` · due ${when(r.dueAt)}` : ''}
            </p>
          </div>
          <RequestBadge r={r} />
        </li>
      ))}
    </ul>
  );
}

const ACTION: Record<string, string> = {
  submitted: 'raised the request',
  approved: 'approved',
  rejected: 'did not approve',
  commented: 'commented',
  withdrawn: 'withdrew the request',
  overdue: 'Deadline passed',
};

/** One request: its steps, history and the actions open to the reader. */
export function RequestDetail({ id }: { id: string }) {
  const r = useResource<Detail>(`/requests/${id}`);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = r.data;

  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy('attach');
    setError('');
    try {
      for (const f of Array.from(list)) r.setData(await upload<Detail>(`/requests/${d.id}/files`, f));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const act = async (action: 'approve' | 'reject' | 'comment' | 'withdraw') => {
    setBusy(action);
    setError('');
    try {
      const body = comment.trim() ? { action, comment: comment.trim() } : { action };
      const next = await api<Detail>('POST', `/requests/${d.id}/actions`, { body, ifMatch: action === 'comment' ? undefined : d.version });
      r.setData(next);
      setComment('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-navy">{d.title}</h2>
            <p className="text-sm text-muted">
              {d.typeName} · {d.institutionName} · raised by {d.requesterName}
              {d.departmentName ? `, ${d.departmentName}` : ''} on {when(d.createdAt)}
              {d.amount !== null && d.amount !== undefined ? ` · for ${rupees(d.amount)}` : ''}
            </p>
          </div>
          <RequestBadge r={d} />
        </div>
        {d.details ? <p className="mt-3 whitespace-pre-wrap text-sm">{d.details}</p> : null}
        {d.letter ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-surface px-3 py-2 text-sm">
            <span>
              {d.letter.title} issued under {d.letter.number}
            </span>
            <a className="font-medium text-brand underline" href={`/api/v1/requests/${d.id}/letter`} download>
              Download {d.letter.title}
            </a>
          </div>
        ) : null}
        {d.files?.length ? (
          <ul aria-label="Files" className="mt-3 space-y-1 text-sm">
            {d.files.map((f) => (
              <li key={f.id}>
                <a className="text-brand hover:underline" href={`/api/v1/requests/${d.id}/files/${f.id}`}>
                  {f.name}
                </a>{' '}
                <span className="text-muted">{f.sizeBytes >= 1048576 ? `${(f.sizeBytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.sizeBytes / 1024))} KB`}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {d.canAttach ? (
          <div className="mt-3">
            <Field label="Add a file" hint="A document the approvers need, such as a passport copy or a receipt: PDF, Word, Excel, PNG, JPEG, text or zip; 5 at most.">
              {(fid) => <input ref={fileInput} id={fid} type="file" disabled={busy === 'attach'} onChange={(ev) => void attach(ev.target.files)} className="block w-full text-sm" />}
            </Field>
            {busy === 'attach' ? <p className="text-sm text-muted">Uploading…</p> : null}
          </div>
        ) : null}
      </div>

      <section aria-label="Steps" className="rounded-lg border border-line bg-white p-4">
        <h3 className="mb-2 font-semibold text-navy">Steps</h3>
        <ol className="space-y-1 text-sm">
          {d.steps.map((s) => {
            const done = s.seq < d.currentStep || d.status === 'approved';
            const current = d.status === 'in_progress' && s.seq === d.currentStep;
            return (
              <li key={s.seq} aria-current={current ? 'step' : undefined} className={current ? 'font-medium' : done ? 'text-muted' : ''}>
                {done ? '✓' : current ? '→' : '○'} {s.seq}. {s.name} ({s.roleName}, {s.scope === 'department' ? 'department' : 'institution'}, {s.slaHours} h
                {s.minAmount ? `, from ${rupees(s.minAmount)}` : ''}
                {s.minDays ? `, for leave of ${s.minDays} day${s.minDays === 1 ? '' : 's'} or more` : ''}
                {s.leaveTypeNames?.length ? `, for ${s.leaveTypeNames.join(', ')}` : ''}
                {s.categoryNames?.length ? `, for students in ${s.categoryNames.join(', ')}` : ''}
                {s.programmeNames?.length ? `, for ${s.programmeNames.join(', ')} students` : ''}
                {s.studyYears?.length ? `, for year ${s.studyYears.join(', ')}` : ''}
                {s.escalateRoleName ? `, then ${s.escalateRoleName} if overdue` : ''})
                {current ? (
                  <span className="block pl-5 text-xs text-muted">
                    Due {when(d.dueAt)}
                    {d.overdue ? ' (overdue)' : ''} · {d.assignees.length ? `can be decided by ${d.assignees.join(', ')}` : 'no one holds this role yet'}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-label="History" className="rounded-lg border border-line bg-white p-4">
        <h3 className="mb-2 font-semibold text-navy">History</h3>
        <ol className="space-y-2 text-sm">
          {d.history.map((h) => (
            <li key={h.id}>
              <span className="text-xs text-muted">{when(h.at)}</span>{' '}
              {h.by ? <strong>{h.by}</strong> : null}
              {h.onBehalfOf ? ` (standing in for ${h.onBehalfOf})` : ''} {ACTION[h.action] ?? h.action}
              {h.step ? ` (step ${h.step})` : ''}
              {h.comment ? <span className="mt-0.5 block whitespace-pre-wrap rounded bg-surface px-2 py-1">{h.comment}</span> : null}
            </li>
          ))}
        </ol>
      </section>

      {d.canAct || d.canComment || d.canWithdraw ? (
        <section aria-label="Your response" className="space-y-3 rounded-lg border border-line bg-white p-4">
          {error ? <Alert>{error}</Alert> : null}
          <Field label={d.canAct ? 'Comment or reason' : 'Comment'} hint={d.canAct ? 'A reason is needed to say no' : undefined}>
            {(fid, desc) => <Textarea id={fid} aria-describedby={desc} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            {d.canAct ? (
              <>
                <Button onClick={() => act('approve')} busy={busy === 'approve'}>
                  Approve
                </Button>
                <Button variant="danger" onClick={() => act('reject')} busy={busy === 'reject'}>
                  Do not approve
                </Button>
              </>
            ) : null}
            {d.canComment ? (
              <Button variant="secondary" onClick={() => act('comment')} busy={busy === 'comment'} disabled={!comment.trim()}>
                Add comment
              </Button>
            ) : null}
            {d.canWithdraw ? (
              <Button variant="ghost" onClick={() => act('withdraw')} busy={busy === 'withdraw'}>
                Withdraw request
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}

interface Available {
  id: string;
  institutionName: string;
  name: string;
  description: string;
  steps: number;
}

/** Raises a request of one of the types offered to the signed-in user. */
export function NewRequestDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const types = useResource<{ data: Available[] }>(open ? '/requests/available' : null);
  const [v, setV] = useState({ requestTypeId: '', title: '', details: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = types.data?.data ?? [];
  const chosen = list.find((x) => x.id === v.requestTypeId);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ id: string }>('/requests', v);
      setV({ requestTypeId: '', title: '', details: '' });
      onDone(r.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="New request" onClose={onClose}>
      <div className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {types.data && !list.length ? <Alert tone="info">Your college has not set up any requests you can raise yet.</Alert> : null}
        <Field label="Kind of request" required>
          {(id) => (
            <Select id={id} value={v.requestTypeId} onChange={(e) => setV({ ...v, requestTypeId: e.target.value })}>
              <option value="">Select…</option>
              {list.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {new Set(list.map((y) => y.institutionName)).size > 1 ? ` (${x.institutionName})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {chosen ? (
          <p className="text-sm text-muted">
            {chosen.description ? `${chosen.description} ` : ''}It needs {chosen.steps} approval{chosen.steps === 1 ? '' : 's'}.
          </p>
        ) : null}
        <Field label="Title" required>
          {(id) => <Input id={id} value={v.title} maxLength={200} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <Field label="Details">{(id) => <Textarea id={id} rows={4} maxLength={5000} value={v.details} onChange={(e) => setV({ ...v, details: e.target.value })} />}</Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} busy={busy} disabled={!v.requestTypeId || v.title.trim().length < 3}>
            Submit request
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
