'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { kindName, SubmissionBadge, when } from '@/components/assignments';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge, Button, Field, Textarea } from '@/components/ui';
import { api, upload } from '@/lib/api';

interface FileRef {
  id: string;
  name: string;
  kind: string;
  sizeBytes: number;
}

interface Detail {
  attachments?: FileRef[];
  id: string;
  title: string;
  instructions: string;
  maxMarks: number;
  opensAt: string;
  dueAt: string;
  lateUntil: string | null;
  latePenaltyPercent: number;
  allowText: boolean;
  maxFiles: number;
  maxFileMb: number;
  fileKinds: string[];
  status: string;
  subjectCode: string;
  subjectName: string;
  teacherName: string;
  now: string;
  submission: {
    id: string;
    body: string;
    attempt: number;
    submittedAt: string;
    isLate: boolean;
    status: string;
    marks: number | null;
    penaltyPercent: number | null;
    finalMarks: number | null;
    feedback: string | null;
    returnedAt: string | null;
    files: FileRef[];
  } | null;
}

const EXT: Record<string, string> = { pdf: '.pdf', docx: '.docx', xlsx: '.xlsx', pptx: '.pptx', odt: '.odt', png: '.png', jpg: '.jpg,.jpeg', txt: '.txt', zip: '.zip' };

export default function PortalAssignment() {
  const e = useEnrolment()!;
  const { id } = useParams<{ id: string }>();
  const path = `/me/enrolments/${e.enrolmentId}/assignments/${id}`;
  const r = useResource<Detail>(path);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const a = r.data;
  const s = a.submission;
  const now = Date.parse(a.now);
  const canHandIn = a.status === 'published' && now >= Date.parse(a.opensAt) && now <= Date.parse(a.lateUntil ?? a.dueAt) && (!s || s.status === 'submitted');

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/portal/assignments" className="text-brand hover:underline">
          Assignments
        </Link>
      </p>
      <section aria-label="Assignment" className="rounded-lg border border-line bg-white p-4">
        <h1 className="text-lg font-semibold text-navy">{a.title}</h1>
        <p className="text-sm text-muted">
          {a.subjectCode} · {a.subjectName} · {a.teacherName}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <div>
            <dt className="text-muted">Due</dt>
            <dd className="font-medium">{when(a.dueAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Marks</dt>
            <dd className="font-medium">{a.maxMarks}</dd>
          </div>
          {a.lateUntil ? (
            <div className="col-span-2">
              <dt className="text-muted">Late work</dt>
              <dd>
                Accepted until {when(a.lateUntil)}, with {a.latePenaltyPercent}% taken off
              </dd>
            </div>
          ) : null}
        </dl>
        {a.instructions ? <p className="mt-3 whitespace-pre-line text-sm">{a.instructions}</p> : null}
        {a.attachments?.length ? (
          <div className="mt-3 text-sm">
            <p className="text-muted">From your teacher</p>
            <ul aria-label="Files from your teacher" className="space-y-1">
              {a.attachments.map((f) => (
                <li key={f.id}>
                  <a className="text-brand hover:underline" href={`/api/v1${path}/attachments/${f.id}`}>
                    {f.name}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {s ? (
        <section aria-label="My work" className="rounded-lg border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">My work</h2>
            <div className="flex gap-1">
              <SubmissionBadge status={s.status} />
              {s.isLate ? <Badge tone="warn">Late</Badge> : null}
            </div>
          </div>
          <p className="text-xs text-muted">
            Handed in {when(s.submittedAt)}
            {s.attempt > 1 ? ` · attempt ${s.attempt}` : ''}
          </p>
          {s.status === 'returned' ? (
            <div className="mt-3 rounded-md bg-surface p-3 text-sm">
              <p className="text-base font-semibold tabular-nums">
                {s.finalMarks} / {a.maxMarks}
              </p>
              {s.penaltyPercent ? (
                <p className="text-muted">
                  {s.marks} less {s.penaltyPercent}% for late work
                </p>
              ) : null}
              {s.feedback ? <p className="mt-2 whitespace-pre-line">{s.feedback}</p> : null}
            </div>
          ) : s.status === 'graded' ? (
            <p className="mt-2 text-sm text-muted">Your teacher has marked this. You will see the marks when they are returned.</p>
          ) : null}
          {s.body ? <p className="mt-3 whitespace-pre-line text-sm">{s.body}</p> : null}
          {s.files.length ? (
            <ul className="mt-2 text-sm">
              {s.files.map((f) => (
                <li key={f.id}>
                  <a className="text-brand hover:underline" href={`/api/v1/me/files/${f.id}`}>
                    {f.name}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {canHandIn ? (
        <HandIn key={s?.attempt ?? 0} a={a} path={path} onDone={r.reload} />
      ) : !s ? (
        <Alert tone="info">
          {a.status !== 'published' || now > Date.parse(a.lateUntil ?? a.dueAt) ? 'This assignment no longer takes work.' : `This assignment opens ${when(a.opensAt)}.`}
        </Alert>
      ) : null}
    </div>
  );
}

function HandIn({ a, path, onDone }: { a: Detail; path: string; onDone: () => void }) {
  const s = a.submission;
  const [body, setBody] = useState(s?.body ?? '');
  const [files, setFiles] = useState<FileRef[]>(s?.files ?? []);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const late = Date.parse(a.now) > Date.parse(a.dueAt);

  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setError(null);
    setUploading(true);
    try {
      for (const f of Array.from(list)) {
        if (files.length >= a.maxFiles) throw new Error(`You can add at most ${a.maxFiles} file${a.maxFiles > 1 ? 's' : ''}.`);
        if (f.size > a.maxFileMb * 1024 * 1024) throw new Error(`${f.name} is larger than ${a.maxFileMb} MB.`);
        const up = await upload<FileRef>(`${path}/files`, f);
        setFiles((x) => [...x, up]);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `${path}/submission`, { body: { body, fileIds: files.map((f) => f.id) } });
      setDone(true);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label="Hand in" className="space-y-3 rounded-lg border border-line bg-white p-4">
      <h2 className="font-semibold text-navy">{s ? 'Change my work' : 'Hand in'}</h2>
      {late ? <Alert tone="warning">The due time has passed. Work handed in now is late and {a.latePenaltyPercent}% is taken off the marks.</Alert> : null}
      {done ? <Alert tone="success">Your work has been handed in.</Alert> : null}
      {error ? (
        <Alert>
          <span className="whitespace-pre-line">{error}</span>
        </Alert>
      ) : null}
      {a.allowText ? (
        <Field label="My answer">
          {(id) => <Textarea id={id} rows={6} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
      ) : null}
      {a.maxFiles > 0 ? (
        <div className="space-y-2 text-sm">
          <ul>
            {files.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-2 py-1">
                <span className="truncate">{f.name}</span>
                <button type="button" className="text-danger underline" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} aria-label={`Remove ${f.name}`}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {files.length < a.maxFiles ? (
            <Field label="Add a file" hint={`${a.fileKinds.map(kindName).join(', ')}; up to ${a.maxFileMb} MB each; ${a.maxFiles} at most.`}>
              {(id) => (
                <input
                  ref={input}
                  id={id}
                  type="file"
                  multiple={a.maxFiles - files.length > 1}
                  accept={a.fileKinds.map((k) => EXT[k]).join(',')}
                  disabled={uploading}
                  onChange={(e) => void add(e.target.files)}
                  className="block w-full text-sm"
                />
              )}
            </Field>
          ) : null}
          {uploading ? <p className="text-muted">Uploading…</p> : null}
        </div>
      ) : null}
      <Button type="submit" busy={busy} disabled={uploading}>
        {s ? 'Hand in again' : 'Hand in'}
      </Button>
    </form>
  );
}
