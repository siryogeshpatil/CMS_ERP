'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type GrievanceFile, GrievanceFiles, type GrievanceStatus, hoursLabel, StatusBadge, Trail, type TrailItem } from '@/components/grievances';
import { Alert, Button, Field, Input, Select, Textarea } from '@/components/ui';
import { post, upload } from '@/lib/api';

interface Mine {
  id: string;
  ref: string;
  subject: string;
  categoryName: string;
  status: GrievanceStatus;
  confidential: boolean;
  createdAt: string;
  updatedAt: string;
}

interface Category {
  id: string;
  name: string;
  description: string;
  slaHours: number;
  allowConfidential: boolean;
}

/** The person's own grievances: a student's in the portal, a member of staff's in My HR. */
export function MyGrievanceList({
  base, linkPrefix, who, q = '', onOpen,
}: {
  base: string;
  linkPrefix: string;
  who: 'student' | 'staff' | 'applicant';
  /** A query string added to every request (an applicant's number and tracking code). */
  q?: string;
  /** Opens a grievance on the same page instead of following a link. */
  onOpen?: (id: string) => void;
}) {
  const r = useResource<{ data: Mine[] }>(`${base}${q}`);
  const [raising, setRaising] = useState(false);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        {who === 'applicant' ? <h2 className="font-semibold text-navy">Grievances</h2> : <h1 className="text-lg font-semibold text-navy">Grievances</h1>}
        {!raising ? <Button onClick={() => setRaising(true)}>Raise a grievance</Button> : null}
      </div>
      <p className="text-sm text-muted">
        {who === 'staff' ? 'Tell the institution about a problem at work.' : who === 'applicant' ? 'Tell the college about a problem with your admission.' : 'Tell the college about a problem.'} You can follow what is done about it here, and you can ask for your name to be kept confidential.
      </p>
      {raising ? <RaiseForm base={base} q={q} open={(id) => (onOpen ? onOpen(id) : undefined)} linkPrefix={onOpen ? null : linkPrefix} onCancel={() => setRaising(false)} /> : null}
      {!r.data.data.length ? (
        <p className="text-sm text-muted">You have not raised any grievances.</p>
      ) : (
        <ul aria-label="My grievances" className="divide-y divide-line rounded-lg border border-line bg-white">
          {r.data.data.map((g) => (
            <li key={g.id} aria-label={g.subject}>
              <Link
                href={onOpen ? '#' : `${linkPrefix}/${g.id}`}
                onClick={onOpen ? (ev) => { ev.preventDefault(); onOpen(g.id); } : undefined}
                className="block p-4 hover:bg-surface"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-brand">{g.subject}</p>
                    <p className="text-sm text-muted">
                      {g.ref} · {g.categoryName}
                      {g.confidential ? ' · confidential' : ''}
                    </p>
                    <p className="text-sm">Raised {when(g.createdAt)}</p>
                  </div>
                  <StatusBadge status={g.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RaiseForm({ base, q, linkPrefix, open, onCancel }: { base: string; q: string; linkPrefix: string | null; open: (id: string) => void; onCancel: () => void }) {
  const router = useRouter();
  const cats = useResource<{ data: Category[] }>(`${base}/categories${q}`);
  const [v, setV] = useState({ categoryId: '', subject: '', description: '', confidential: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cat = cats.data?.data.find((c) => c.id === v.categoryId);
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const g = await post<{ id: string }>(`${base}${q}`, { ...v, confidential: !!cat?.allowConfidential && v.confidential });
      if (linkPrefix) router.push(`${linkPrefix}/${g.id}`);
      else open(g.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  if (cats.data && !cats.data.data.length) {
    return <Alert tone="info">Grievance categories have not been set up yet. Please contact the office.</Alert>;
  }
  return (
    <form onSubmit={submit} aria-label="Raise a grievance" className="space-y-4 rounded-lg border border-line bg-white p-4">
      {error ? <Alert>{error}</Alert> : null}
      <Field label="Category" required hint={cat ? `${cat.description ? `${cat.description}. ` : ''}A decision is due within ${hoursLabel(cat.slaHours)}.` : undefined}>
        {(id, d) => (
          <Select id={id} aria-describedby={d} required value={v.categoryId} onChange={(e) => setV({ ...v, categoryId: e.target.value })}>
            <option value="">Select…</option>
            {cats.data?.data.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Subject" required>
        {(id) => <Input id={id} required minLength={3} maxLength={200} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />}
      </Field>
      <Field label="What happened" required hint="At least 10 characters. Include dates, places and what you would like done.">
        {(id, d) => (
          <Textarea id={id} aria-describedby={d} required minLength={10} maxLength={5000} rows={5} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        )}
      </Field>
      {cat?.allowConfidential ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={v.confidential} onChange={(e) => setV({ ...v, confidential: e.target.checked })} />
          <span>
            Keep my name confidential. Staff handling it will not see who raised it; only senior staff can reveal it, and every reveal is recorded.
          </span>
        </label>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          Submit
        </Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------ one grievance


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
  files?: GrievanceFile[];
}

/** One of the person's own grievances. Files can be attached where the caller allows it. */
export function MyGrievanceDetail({
  url, backHref, files, q = '', onBack,
}: {
  url: string;
  backHref: string;
  files: boolean;
  q?: string;
  onBack?: () => void;
}) {
  const r = useResource<Detail>(`${url}${q}`);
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
      for (const f of Array.from(list)) await upload(`${url}/files${q}`, f);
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
      if (mode === 'reply') await post(`${url}/replies${q}`, { body: text });
      else
        await post(`${url}/respond${q}`, {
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
        <Link
          href={onBack ? '#' : backHref}
          onClick={onBack ? (ev) => { ev.preventDefault(); onBack(); } : undefined}
          className="text-brand hover:underline"
        >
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
        {files ? <GrievanceFiles files={g.files ?? []} base={url} q={q} /> : null}
        {files && active && (g.files?.length ?? 0) < 5 ? (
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
