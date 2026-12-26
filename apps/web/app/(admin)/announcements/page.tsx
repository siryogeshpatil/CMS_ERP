'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post, upload } from '@/lib/api';

interface Announcement {
  id: string;
  version: number;
  institutionId: string;
  institutionName: string;
  title: string;
  body: string;
  audience: 'students' | 'staff' | 'everyone';
  batchId: string | null;
  batchCode: string | null;
  status: 'draft' | 'published' | 'withdrawn';
  publishedAt: string | null;
  publishedBy: string | null;
  recipients: number | null;
  readCount: number;
  createdBy: string | null;
  /** A draft set to go out at this time. */
  publishAt: string | null;
  scheduledBy: string | null;
  files: { id: string; name: string; sizeBytes: number }[];
}

const AUDIENCE: Record<string, string> = { students: 'Students', staff: 'Staff', everyone: 'Students and staff' };
const STATUS: Record<string, [string, 'warn' | 'good' | 'neutral']> = { draft: ['Draft', 'warn'], published: ['Published', 'good'], withdrawn: ['Withdrawn', 'neutral'] };

export default function AnnouncementsPage() {
  const list = useResource<{ data: Announcement[] }>('/announcements');
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  const [confirm, setConfirm] = useState<{ a: Announcement; to: 'publish' | 'withdraw' | 'delete' } | null>(null);
  const [scheduling, setScheduling] = useState<Announcement | null>(null);
  const unschedule = async (a: Announcement) => {
    setError(null);
    try {
      await api('POST', `/announcements/${a.id}/schedule`, { body: { publishAt: null }, ifMatch: a.version });
      list.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async () => {
    if (!confirm) return;
    setBusy(true);
    setError(null);
    try {
      const { a, to } = confirm;
      if (to === 'delete') await api('DELETE', `/announcements/${a.id}`, { ifMatch: a.version });
      else await api('POST', `/announcements/${a.id}/${to}`, { body: {}, ifMatch: a.version });
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Announcements"
        description="Messages to the students of the college or one batch, to staff, or to everyone. Publishing puts the announcement in each recipient's notifications; withdrawing takes it back."
        actions={<Button onClick={() => setEditing('new')}>New announcement</Button>}
      />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No announcements yet" />
      ) : (
        <ul className="space-y-3">
          {list.data.data.map((a) => (
            <li key={a.id} aria-label={a.title} className="rounded-lg border border-line bg-white p-4 text-sm">
              <div className="mb-1 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{a.title}</p>
                  <p className="text-muted">
                    {AUDIENCE[a.audience]}
                    {a.batchCode ? ` of ${a.batchCode}` : ''} · {a.institutionName}
                  </p>
                </div>
                {a.status === 'draft' && a.publishAt ? <Badge tone="neutral">Scheduled</Badge> : <Badge tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Badge>}
              </div>
              <p className="whitespace-pre-line">{a.body}</p>
              <Files a={a} onChange={list.reload} />
              {a.status === 'draft' && a.publishAt ? (
                <p className="mt-2 text-muted">
                  Goes out {when(a.publishAt)}
                  {a.scheduledBy ? `, scheduled by ${a.scheduledBy}` : ''}
                </p>
              ) : null}
              {a.status !== 'draft' ? (
                <p className="mt-2 text-muted">
                  Published {when(a.publishedAt)}
                  {a.publishedBy ? ` by ${a.publishedBy}` : ''} · sent to {a.recipients ?? 0} · read by {a.readCount}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {a.status === 'draft' ? (
                  <>
                    <Button onClick={() => setConfirm({ a, to: 'publish' })}>{a.publishAt ? 'Publish now' : 'Publish'}</Button>
                    <Button variant="secondary" onClick={() => setScheduling(a)}>
                      {a.publishAt ? 'Change time' : 'Schedule'}
                    </Button>
                    {a.publishAt ? (
                      <Button variant="secondary" onClick={() => void unschedule(a)}>
                        Unschedule
                      </Button>
                    ) : null}
                    <Button variant="secondary" onClick={() => setEditing(a)}>
                      Edit
                    </Button>
                    <Button variant="secondary" onClick={() => setConfirm({ a, to: 'delete' })}>
                      Delete
                    </Button>
                  </>
                ) : a.status === 'published' ? (
                  <Button variant="secondary" onClick={() => setConfirm({ a, to: 'withdraw' })}>
                    Withdraw
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <AnnouncementDialog
        existing={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          list.reload();
        }}
      />
      <ScheduleDialog
        a={scheduling}
        onClose={() => setScheduling(null)}
        onDone={() => {
          setScheduling(null);
          list.reload();
        }}
      />
      <Dialog
        open={confirm !== null}
        title={confirm?.to === 'publish' ? 'Publish the announcement?' : confirm?.to === 'withdraw' ? 'Withdraw the announcement?' : 'Delete the draft?'}
        onClose={() => setConfirm(null)}
      >
        <div className="space-y-4 text-sm">
          <p>
            {confirm?.to === 'publish'
              ? 'It goes to every recipient’s notifications now and cannot be edited afterwards.'
              : confirm?.to === 'withdraw'
                ? 'It is removed from every recipient’s notifications.'
                : 'The draft is deleted.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button busy={busy} onClick={act}>
              {confirm?.to === 'publish' ? 'Publish' : confirm?.to === 'withdraw' ? 'Withdraw' : 'Delete'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function AnnouncementDialog({ existing, open, onClose, onDone }: { existing: Announcement | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const institutions = useResource<Page<{ id: string; name: string }>>(open ? '/institutions?limit=200' : null);
  const [v, setV] = useState({ institutionId: '', title: '', body: '', audience: 'students', batchId: '' });
  const batches = useResource<Page<{ id: string; code: string; name: string; institutionId?: string }>>(open ? '/batches?limit=200' : null);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(
        existing
          ? { institutionId: existing.institutionId, title: existing.title, body: existing.body, audience: existing.audience, batchId: existing.batchId ?? '' }
          : { institutionId: '', title: '', body: '', audience: 'students', batchId: '' },
      );
    }
  }
  const insts = institutions.data?.data ?? [];
  const institutionId = v.institutionId || (insts.length === 1 ? insts[0].id : '');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fields = { title: v.title, body: v.body, audience: v.audience, batchId: v.audience === 'students' && v.batchId ? v.batchId : null };
    try {
      if (existing) await api('PATCH', `/announcements/${existing.id}`, { body: fields, ifMatch: existing.version });
      else await post('/announcements', { ...fields, institutionId });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={existing ? 'Edit announcement' : 'New announcement'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? (
          <Field label="Institution" required>
            {(id) => (
              <Select id={id} required value={institutionId} onChange={(e) => setV({ ...v, institutionId: e.target.value })}>
                <option value="">Select…</option>
                {insts.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="To" required>
            {(id) => (
              <Select id={id} value={v.audience} onChange={(e) => setV({ ...v, audience: e.target.value })}>
                {Object.entries(AUDIENCE).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {v.audience === 'students' ? (
            <Field label="Batch">
              {(id) => (
                <Select id={id} value={v.batchId} onChange={(e) => setV({ ...v, batchId: e.target.value })}>
                  <option value="">All students of the institution</option>
                  {batches.data?.data.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} · {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
        </div>
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <Field label="Message" required>
          {(id) => <Textarea id={id} required rows={6} maxLength={10000} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Picks the time a draft goes out, in the browser's own time zone. */
function ScheduleDialog({ a, onClose, onDone }: { a: Announcement | null; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState('');
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if ((a?.id ?? null) !== last) {
    setLast(a?.id ?? null);
    setError(null);
    const at = a?.publishAt ? new Date(a.publishAt) : null;
    setValue(at ? new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!a) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/announcements/${a.id}/schedule`, { body: { publishAt: new Date(value).toISOString() }, ifMatch: a.version });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={a !== null} title="Schedule the announcement" onClose={onClose}>
      <form onSubmit={save} className="space-y-4 text-sm">
        {error ? <Alert>{error}</Alert> : null}
        <p>It stays a draft until then, and goes to every recipient&apos;s notifications at that time. You can still edit it, publish it at once or take it off the schedule.</p>
        <Field label="Goes out at" required hint="Your own time zone; up to 90 days ahead">
          {(id, h) => <Input id={id} aria-describedby={h} type="datetime-local" required value={value} onChange={(e) => setValue(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Schedule
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Files that go out with the announcement: added and removed while it is a draft. */
function Files({ a, onChange }: { a: Announcement; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = a.status === 'draft';
  if (!draft && !a.files.length) return null;
  const add = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await upload(`/announcements/${a.id}/files`, file);
      onChange();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    setError(null);
    try {
      await api('DELETE', `/announcements/${a.id}/files/${id}`);
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-label={`Files with ${a.title}`} className="mt-2 space-y-1">
      {error ? <Alert>{error}</Alert> : null}
      {a.files.length ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {a.files.map((f) => (
            <li key={f.id} className="flex items-center gap-2">
              <a className="text-brand underline" href={`/api/v1/announcements/${a.id}/files/${f.id}`} download>
                {f.name}
              </a>
              {draft ? (
                <button type="button" aria-label={`Remove ${f.name}`} className="text-danger" onClick={() => void remove(f.id)}>
                  ✕
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {draft && a.files.length < 5 ? (
        <label className="inline-flex items-center gap-2 text-muted">
          {busy ? 'Attaching…' : 'Attach a file'}
          <input
            type="file"
            aria-label={`Attach a file to ${a.title}`}
            className="text-xs"
            disabled={busy}
            onChange={(e) => {
              void add(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
      ) : null}
    </section>
  );
}
