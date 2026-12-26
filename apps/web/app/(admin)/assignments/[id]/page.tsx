'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Assignment, AssignmentBadge, AssignmentDialog, classLabel, kindName, SubmissionBadge, when } from '@/components/assignments';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api, post, upload } from '@/lib/api';

interface FileRef {
  id: string;
  name: string;
  kind: string;
  sizeBytes: number;
}

interface Work {
  enrolmentId: string;
  enrolmentNo: string;
  studentName: string;
  submissionId: string | null;
  version: number | null;
  body: string | null;
  attempt: number | null;
  submittedAt: string | null;
  isLate: boolean | null;
  status: string | null;
  marks: string | null;
  penaltyPercent: string | null;
  finalMarks: string | null;
  feedback: string | null;
  gradedBy: string | null;
  returnedAt: string | null;
  files: FileRef[];
}

const num = (s: string | null) => (s === null ? '—' : String(Number(s)));
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function AssignmentPage() {
  const { id } = useParams<{ id: string }>();
  const a = useResource<Assignment>(`/assignments/${id}`);
  const work = useResource<{ data: Work[] }>(`/assignments/${id}/submissions`);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'publish' | 'close' | 'return' | null>(null);
  const [marking, setMarking] = useState<Work | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (a.error) return <Alert>{errorText(a.error)}</Alert>;
  if (!a.data) return <p className="text-sm text-muted">Loading…</p>;
  const x = a.data;
  const rows = work.data?.data ?? [];
  const toReturn = rows.filter((r) => r.status === 'graded').length;
  const reload = () => {
    a.reload();
    work.reload();
  };

  const act = async () => {
    setBusy(true);
    setError(null);
    try {
      if (confirm === 'return') await post(`/assignments/${id}/return`, {});
      else await api('POST', `/assignments/${id}/${confirm}`, { body: {}, ifMatch: x.version });
      setConfirm(null);
      reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/assignments" className="text-brand hover:underline">
          Assignments
        </Link>
      </p>
      <PageHeader
        title={x.title}
        description={`${classLabel(x)} · set by ${x.facultyName}`}
        actions={
          x.canManage ? (
            <div className="flex flex-wrap gap-2">
              {x.status !== 'closed' ? (
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              ) : null}
              {x.status === 'draft' ? <Button onClick={() => setConfirm('publish')}>Publish</Button> : null}
              {x.status === 'published' ? (
                <Button variant="secondary" onClick={() => setConfirm('close')}>
                  Close
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      <section aria-label="Details" className="mb-6 rounded-lg border border-line bg-white p-4">
        <div className="mb-3">
          <AssignmentBadge status={x.status} />
        </div>
        <dl className="grid gap-3 text-sm md:grid-cols-4">
          <div>
            <dt className="text-muted">Opens</dt>
            <dd>{when(x.opensAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Due</dt>
            <dd>{when(x.dueAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Late work</dt>
            <dd>{x.lateUntil ? `until ${when(x.lateUntil)}, ${num(x.latePenaltyPercent)}% off` : 'not accepted'}</dd>
          </div>
          <div>
            <dt className="text-muted">Reminder</dt>
            <dd>
              {x.remindHours ? `${x.remindHours} hour${x.remindHours === 1 ? '' : 's'} before due, to those who have not handed in` : 'none'}
              {x.reminders.map((m) => (
                <span key={m.sentAt} className="block text-muted">
                  Sent {when(m.sentAt)} to {m.students} student{m.students === 1 ? '' : 's'}
                </span>
              ))}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Maximum marks</dt>
            <dd>{num(x.maxMarks)}</dd>
          </div>
          <div className="md:col-span-4">
            <dt className="text-muted">Students hand in</dt>
            <dd>
              {[
                x.allowText ? 'a typed answer' : null,
                x.maxFiles ? `up to ${x.maxFiles} file${x.maxFiles > 1 ? 's' : ''} (${x.fileKinds.map(kindName).join(', ')}; ${x.maxFileMb} MB each)` : null,
              ]
                .filter(Boolean)
                .join(' and ')}
            </dd>
          </div>
        </dl>
        {x.instructions ? <p className="mt-4 whitespace-pre-line text-sm">{x.instructions}</p> : null}
      </section>

      <Attachments assignment={x} onChange={a.reload} />

      <section aria-label="Class work">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-navy">
            Work handed in · {x.submitted} of {x.onRoll}
          </h2>
          {x.canManage && toReturn ? <Button onClick={() => setConfirm('return')}>Return marked work ({toReturn})</Button> : null}
        </div>
        {work.error ? (
          <Alert>{errorText(work.error)}</Alert>
        ) : !work.data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="text-left text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Student</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Handed in</th>
                  <th className="px-4 py-2 font-medium">Files</th>
                  <th className="px-4 py-2 font-medium">Marks</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.enrolmentId} className="border-t border-line align-top">
                    <td className="px-4 py-2">
                      <p className="font-medium">{r.studentName}</p>
                      <p className="text-muted">{r.enrolmentNo}</p>
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap gap-1">
                        <SubmissionBadge status={r.status} />
                        {r.isLate ? <Badge tone="warn">Late</Badge> : null}
                      </div>
                    </td>
                    <td className="px-4 py-2">
                      {when(r.submittedAt)}
                      {r.attempt && r.attempt > 1 ? <p className="text-muted">attempt {r.attempt}</p> : null}
                    </td>
                    <td className="px-4 py-2">
                      <ul>
                        {r.files.map((f) => (
                          <li key={f.id}>
                            <a className="text-brand hover:underline" href={`/api/v1/assignments/${id}/submissions/${r.submissionId}/files/${f.id}`}>
                              {f.name}
                            </a>{' '}
                            <span className="text-muted">({size(f.sizeBytes)})</span>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="px-4 py-2 tabular-nums">
                      {r.marks !== null ? (
                        <>
                          {num(r.finalMarks)} / {num(x.maxMarks)}
                          {Number(r.penaltyPercent) > 0 ? <p className="text-muted">{num(r.marks)} less {num(r.penaltyPercent)}%</p> : null}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {x.canManage && r.submissionId ? (
                        <Button variant="secondary" onClick={() => setMarking(r)} aria-label={`${r.status === 'returned' ? 'View' : 'Mark'} work of ${r.studentName}`}>
                          {r.status === 'returned' ? 'View' : 'Mark'}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AssignmentDialog
        open={editing}
        existing={x}
        onClose={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          reload();
        }}
      />
      <Dialog
        open={confirm !== null}
        title={confirm === 'publish' ? 'Publish this assignment?' : confirm === 'close' ? 'Close this assignment?' : 'Return marked work?'}
        onClose={() => setConfirm(null)}
      >
        <div className="space-y-4 text-sm">
          {error ? <Alert>{error}</Alert> : null}
          <p>
            {confirm === 'publish'
              ? 'Students of this class will see it in their portal. After this, the marks, opening time and what they may hand in cannot change.'
              : confirm === 'close'
                ? 'Students will no longer be able to hand in work, even inside the late window. Marking stays open.'
                : `${toReturn} student${toReturn === 1 ? '' : 's'} will see their marks and your feedback. Returned marks cannot be changed.`}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button busy={busy} onClick={act}>
              {confirm === 'publish' ? 'Publish' : confirm === 'close' ? 'Close' : 'Return'}
            </Button>
          </div>
        </div>
      </Dialog>
      <MarkDialog
        assignment={x}
        work={marking}
        onClose={() => setMarking(null)}
        onDone={() => {
          setMarking(null);
          reload();
        }}
      />
    </div>
  );
}

function MarkDialog({ assignment, work, onClose, onDone }: { assignment: Assignment; work: Work | null; onClose: () => void; onDone: () => void }) {
  const [marks, setMarks] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Work | null>(null);
  if (work !== last) {
    setLast(work);
    if (work) {
      setMarks(work.marks === null ? '' : String(Number(work.marks)));
      setFeedback(work.feedback ?? '');
      setError(null);
    }
  }
  const readOnly = work?.status === 'returned';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!work) return;
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/assignments/${assignment.id}/submissions/${work.submissionId}/marks`, {
        body: { marks: Number(marks), feedback: feedback.trim() || null },
        ifMatch: work.version ?? 0,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={work !== null} title={work ? `Work of ${work.studentName}` : ''} onClose={onClose} wide>
      {work ? (
        <form onSubmit={save} className="space-y-4">
          {error ? (
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
            </Alert>
          ) : null}
          <p className="text-sm text-muted">
            Handed in {when(work.submittedAt)}
            {work.isLate ? `, late (${Number(assignment.latePenaltyPercent)}% is taken off)` : ''}
          </p>
          {work.body ? (
            <section aria-label="Answer" className="max-h-72 overflow-y-auto whitespace-pre-line rounded-md border border-line bg-surface p-3 text-sm">
              {work.body}
            </section>
          ) : null}
          {work.files.length ? (
            <ul className="text-sm">
              {work.files.map((f) => (
                <li key={f.id}>
                  <a className="text-brand hover:underline" href={`/api/v1/assignments/${assignment.id}/submissions/${work.submissionId}/files/${f.id}`}>
                    {f.name}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          <Field label={`Marks (out of ${Number(assignment.maxMarks)})`} required>
            {(id) => (
              <Input id={id} type="number" min={0} max={Number(assignment.maxMarks)} step={0.01} required disabled={readOnly} value={marks} onChange={(e) => setMarks(e.target.value)} />
            )}
          </Field>
          <Field label="Feedback for the student">
            {(id) => <Textarea id={id} rows={4} maxLength={5000} disabled={readOnly} value={feedback} onChange={(e) => setFeedback(e.target.value)} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {readOnly ? 'Close' : 'Cancel'}
            </Button>
            {!readOnly ? (
              <Button type="submit" busy={busy}>
                Save marks
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
    </Dialog>
  );
}

/** Files from the teacher: students on the roll download them once the assignment is published. */
function Attachments({ assignment: x, onChange }: { assignment: Assignment; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const canChange = x.canManage && x.status !== 'closed';
  if (!x.attachments.length && !canChange) return null;
  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of Array.from(list)) await upload(`/assignments/${x.id}/attachments`, f);
      onChange();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async (fileId: string) => {
    setError(null);
    try {
      await api('DELETE', `/assignments/${x.id}/attachments/${fileId}`);
      onChange();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <section aria-label="Files for students" className="mb-6 rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-2 text-lg font-semibold text-navy">Files for students</h2>
      {error ? (
        <div className="mb-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {x.attachments.length ? (
        <ul className="mb-3 space-y-1">
          {x.attachments.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2">
              <a className="text-brand hover:underline" href={`/api/v1/assignments/${x.id}/attachments/${f.id}`}>
                {f.name}
              </a>
              <span className="text-muted">{size(f.sizeBytes)}</span>
              {canChange ? (
                <button type="button" className="text-danger underline" onClick={() => void remove(f.id)} aria-label={`Remove ${f.name}`}>
                  Remove
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-muted">No files yet. Students see files here once the assignment is published.</p>
      )}
      {canChange && x.attachments.length < 10 ? (
        <Field label="Attach a file" hint="For example a question sheet or a data set: PDF, Word, Excel, PowerPoint, OpenDocument, PNG, JPEG, text or zip; 10 at most.">
          {(id) => <input ref={input} id={id} type="file" multiple disabled={busy} onChange={(e) => void add(e.target.files)} className="block w-full text-sm" />}
        </Field>
      ) : null}
      {busy ? <p className="text-muted">Uploading…</p> : null}
    </section>
  );
}
