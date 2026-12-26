'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceFile, GrievanceFiles, type GrievanceStatus, StatusBadge, Trail, type TrailItem } from '@/components/grievances';
import { useEnrolment } from '@/components/portal';
import { Alert, Button, Field, Select, Textarea } from '@/components/ui';
import { post, upload } from '@/lib/api';

interface Detail {
  id: string;
  ref: string;
  subject: string;
  description: string;
  categoryName: string;
  status: GrievanceStatus;
  confidential: boolean;
  resolution: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  satisfaction: number | null;
  createdAt: string;
  escalationLevel: number;
  canReopenUntil: string | null;
  actions: TrailItem[];
  files: GrievanceFile[];
}

export default function PortalGrievance() {
  const { id } = useParams<{ id: string }>();
  const e = useEnrolment()!;
  const url = `/me/enrolments/${e.enrolmentId}/grievances/${id}`;
  const r = useResource<Detail>(url);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<'reply' | 'reopen' | 'close' | 'withdraw' | null>(null);
  const [rating, setRating] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const g = r.data;
  const active = g.status === 'open' || g.status === 'in_progress';
  const decided = g.status === 'resolved' || g.status === 'rejected';
  const canReopen = decided && g.canReopenUntil !== null && Date.parse(g.canReopenUntil) > Date.now();

  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const f of Array.from(list)) await upload(`${url}/files`, f);
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const send = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'reply') await post(`${url}/replies`, { body: text });
      else
        await post(`${url}/respond`, {
          action: mode,
          ...(text.trim() ? { body: text } : {}),
          ...(mode === 'close' && rating ? { satisfaction: Number(rating) } : {}),
        });
      setText('');
      setRating('');
      setMode(null);
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/portal/grievances" className="text-brand hover:underline">
          Grievances
        </Link>
      </p>
      <section aria-label="Grievance" className="rounded-lg border border-line bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-navy">{g.subject}</h1>
            <p className="text-sm text-muted">
              {g.ref} · {g.categoryName} · raised {when(g.createdAt)}
              {g.confidential ? ' · your name is confidential' : ''}
            </p>
          </div>
          <StatusBadge status={g.status} />
        </div>
        <p className="mt-3 whitespace-pre-line text-sm">{g.description}</p>
        {g.escalationLevel > 0 && active ? <p className="mt-2 text-sm text-muted">Escalated for a faster decision.</p> : null}
        <GrievanceFiles files={g.files ?? []} base={url} />
        {active && (g.files?.length ?? 0) < 5 ? (
          <div className="mt-3">
            <Field label="Add a file" hint="A photo, a receipt or a letter that supports your grievance: PDF, Word, Excel, PNG, JPEG, text or zip; 5 at most.">
              {(fid) => (
                <input ref={fileInput} id={fid} type="file" disabled={uploading} onChange={(ev) => void attach(ev.target.files)} className="block w-full text-sm" />
              )}
            </Field>
            {uploading ? <p className="text-sm text-muted">Uploading…</p> : null}
          </div>
        ) : null}
      </section>

      {g.resolution ? (
        <section aria-label="Action taken" className="rounded-lg border border-success/30 bg-success/5 p-4 text-sm">
          <h2 className="font-semibold text-navy">{g.status === 'rejected' ? 'Decision' : 'Action taken'}</h2>
          <p className="mt-1 whitespace-pre-line">{g.resolution}</p>
          {canReopen ? <p className="mt-2 text-muted">Not satisfied? You can reopen it until {when(g.canReopenUntil)}.</p> : null}
        </section>
      ) : null}

      {error ? <Alert>{error}</Alert> : null}
      {mode ? (
        <form onSubmit={send} className="space-y-3 rounded-lg border border-line bg-white p-4">
          {mode === 'close' ? (
            <Field label="How satisfied are you with the outcome?">
              {(fid) => (
                <Select id={fid} value={rating} onChange={(ev) => setRating(ev.target.value)}>
                  <option value="">Prefer not to say</option>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n} of 5
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          <Field
            label={mode === 'reply' ? 'Your reply' : mode === 'reopen' ? 'Why are you reopening it?' : 'Comment (optional)'}
            required={mode === 'reply' || mode === 'reopen'}
          >
            {(fid) => (
              <Textarea id={fid} rows={4} maxLength={5000} required={mode === 'reply' || mode === 'reopen'} value={text} onChange={(ev) => setText(ev.target.value)} />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setMode(null)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              {mode === 'reply' ? 'Send reply' : mode === 'reopen' ? 'Reopen' : mode === 'close' ? 'Close grievance' : 'Withdraw grievance'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {active ? (
            <>
              <Button onClick={() => setMode('reply')}>Reply</Button>
              <Button variant="secondary" onClick={() => setMode('withdraw')}>
                Withdraw
              </Button>
            </>
          ) : null}
          {decided ? <Button onClick={() => setMode('close')}>Accept and close</Button> : null}
          {canReopen ? (
            <Button variant="secondary" onClick={() => setMode('reopen')}>
              Reopen
            </Button>
          ) : null}
        </div>
      )}

      <section aria-label="Updates">
        <h2 className="mb-2 text-sm font-semibold text-muted">Updates</h2>
        <Trail items={g.actions} />
      </section>
    </div>
  );
}
