'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceFile, GrievanceFiles, type GrievanceStatus, StatusBadge, Trail, type TrailItem } from '@/components/grievances';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

interface Detail {
  id: string;
  version: number;
  institutionId: string;
  institutionName: string;
  ref: string;
  categoryName: string;
  subject: string;
  description: string;
  files: GrievanceFile[];
  confidential: boolean;
  status: GrievanceStatus;
  assignedTo: string | null;
  assignedToName: string | null;
  dueAt: string;
  overdue: boolean;
  escalationLevel: number;
  resolution: string | null;
  resolvedAt: string | null;
  reopenCount: number;
  satisfaction: number | null;
  createdAt: string;
  raisedBy: Raiser | null;
  fromStaff: boolean;
  fromApplicant: boolean;
  actions: TrailItem[];
  canHandle: boolean;
  canReveal: boolean;
}

type Raiser = {
  kind: 'student' | 'staff' | 'applicant';
  studentName: string;
  enrolmentNo: string | null;
  batchCode: string | null;
  employeeCode?: string;
  designation?: string;
  applicationNo?: string;
};

type Mode = 'reply' | 'note' | 'resolved' | 'rejected' | 'assign' | 'reveal' | null;

export default function GrievancePage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Detail>(`/grievances/${id}`);
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState('');
  const [assignee, setAssignee] = useState('');
  const [who, setWho] = useState<Raiser | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const g = r.data;
  const handlers = useResource<{ data: { id: string; name: string }[] }>(mode === 'assign' && g ? `/grievances/handlers?institutionId=${g.institutionId}` : null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!g) return <p className="text-sm text-muted">Loading…</p>;
  const active = g.status === 'open' || g.status === 'in_progress';

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setMode(null);
      setText('');
      setAssignee('');
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const takeUp = () => run(() => api('POST', `/grievances/${id}/status`, { body: { status: 'in_progress' }, ifMatch: g.version }));
  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (mode === 'reply' || mode === 'note') void run(() => post(`/grievances/${id}/comments`, { body: text, internal: mode === 'note' }));
    else if (mode === 'resolved' || mode === 'rejected')
      void run(() => api('POST', `/grievances/${id}/status`, { body: { status: mode, note: text }, ifMatch: g.version }));
    else if (mode === 'assign')
      void run(() => api('POST', `/grievances/${id}/assign`, { body: { userId: assignee, ...(text.trim() ? { note: text } : {}) }, ifMatch: g.version }));
    else if (mode === 'reveal')
      void run(async () => setWho(await post<Raiser>(`/grievances/${id}/reveal`, { reason: text })));
  };
  const titles: Record<string, string> = {
    reply: g.fromStaff ? 'Reply to the staff member' : g.fromApplicant ? 'Reply to the applicant' : 'Reply to the student', note: 'Internal note (staff only)', resolved: 'Resolve', rejected: 'Do not uphold', assign: 'Assign', reveal: 'Reveal who raised it',
  };
  const raiser = g.raisedBy ?? who;

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/grievances" className="text-brand hover:underline">
          Grievances
        </Link>
      </p>
      <PageHeader title={g.subject} description={`${g.ref} · ${g.categoryName} · ${g.institutionName}`} />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      <section aria-label="Details" className="mb-4 grid gap-4 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-4">
        <div>
          <p className="text-muted">Status</p>
          <div className="flex flex-wrap gap-1">
            <StatusBadge status={g.status} />
            {g.overdue ? <Badge tone="bad">Overdue</Badge> : null}
            {g.escalationLevel > 0 ? <Badge tone="warn">Escalated {g.escalationLevel}</Badge> : null}
          </div>
        </div>
        <div>
          <p className="text-muted">Raised by</p>
          <p className="font-medium">
            {raiser
              ? raiser.kind === 'staff'
                ? `${raiser.studentName} · staff ${raiser.employeeCode} · ${raiser.designation}`
                : raiser.kind === 'applicant'
                  ? `${raiser.studentName} · applicant ${raiser.applicationNo}`
                  : `${raiser.studentName} · ${raiser.enrolmentNo}${raiser.batchCode ? ` · ${raiser.batchCode}` : ''}`
              : g.fromStaff
                ? 'Confidential (a member of staff)'
                : g.fromApplicant
                  ? 'Confidential (an applicant)'
                  : 'Confidential'}
          </p>
        </div>
        <div>
          <p className="text-muted">With</p>
          <p className="font-medium">{g.assignedToName ?? 'Not assigned'}</p>
        </div>
        <div>
          <p className="text-muted">{active ? 'Decision due' : 'Raised'}</p>
          <p className="font-medium">{when(active ? g.dueAt : g.createdAt)}</p>
        </div>
        <p className="whitespace-pre-line md:col-span-4">{g.description}</p>
        <div className="md:col-span-4">
          <GrievanceFiles files={g.files ?? []} base={`/grievances/${g.id}`} />
        </div>
        {g.resolution ? (
          <div className="md:col-span-4">
            <p className="text-muted">{g.status === 'rejected' ? 'Decision' : 'Action taken'}</p>
            <p className="whitespace-pre-line">{g.resolution}</p>
          </div>
        ) : null}
        {g.satisfaction ? <p className="md:col-span-4 text-muted">Student satisfaction: {g.satisfaction} of 5</p> : null}
      </section>

      {g.canHandle || g.canReveal ? (
        <div className="mb-4 flex flex-wrap gap-2">
          {g.canHandle && g.status === 'open' ? (
            <Button busy={busy} onClick={takeUp}>
              Take up
            </Button>
          ) : null}
          {g.canHandle && g.status !== 'closed' ? (
            <>
              <Button variant="secondary" onClick={() => setMode('reply')}>
                {g.fromStaff ? 'Reply to staff member' : g.fromApplicant ? 'Reply to applicant' : 'Reply to student'}
              </Button>
              <Button variant="secondary" onClick={() => setMode('note')}>
                Internal note
              </Button>
            </>
          ) : null}
          {g.canHandle && active ? (
            <>
              <Button variant="secondary" onClick={() => setMode('assign')}>
                Assign
              </Button>
              <Button variant="secondary" onClick={() => setMode('resolved')}>
                Resolve
              </Button>
              <Button variant="secondary" onClick={() => setMode('rejected')}>
                Do not uphold
              </Button>
            </>
          ) : null}
          {g.canReveal && !who ? (
            <Button variant="secondary" onClick={() => setMode('reveal')}>
              Reveal identity
            </Button>
          ) : null}
        </div>
      ) : null}

      <section aria-label="History">
        <h2 className="mb-2 text-sm font-semibold text-muted">History</h2>
        <Trail items={g.actions} />
      </section>

      <Dialog open={mode !== null} title={mode ? titles[mode] : ''} onClose={() => setMode(null)}>
        <form onSubmit={submit} className="space-y-4">
          {mode === 'assign' ? (
            <Field label="Assign to" required>
              {(fid) => (
                <Select id={fid} required value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                  <option value="">Select…</option>
                  {handlers.data?.data.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          {mode === 'reveal' ? (
            <Field label="Reason" required hint="Recorded in the audit log with your name.">
              {(fid, d) => <Input id={fid} aria-describedby={d} required minLength={5} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />}
            </Field>
          ) : (
            <Field
              label={mode === 'resolved' || mode === 'rejected' ? 'Action taken (the student sees this)' : mode === 'assign' ? 'Note (optional)' : 'Message'}
              required={mode !== 'assign'}
            >
              {(fid) => <Textarea id={fid} rows={4} maxLength={5000} required={mode !== 'assign'} value={text} onChange={(e) => setText(e.target.value)} />}
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setMode(null)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              {mode === 'reveal' ? 'Reveal' : mode === 'assign' ? 'Assign' : mode === 'resolved' ? 'Resolve' : mode === 'rejected' ? 'Do not uphold' : 'Send'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
