'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { SESSION_KIND } from '@/components/placement-sessions';
import { fmtDateTime, localInput, StatusBadge } from '@/components/placements';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

const STATUS: Record<string, ['good' | 'warn' | 'bad' | 'neutral', string]> = {
  draft: ['neutral', 'Draft'], published: ['good', 'Published'], cancelled: ['bad', 'Cancelled'],
};

interface Session {
  id: string;
  version: number;
  institutionId: string;
  kind: 'talk' | 'training';
  title: string;
  description: string;
  employerId: string | null;
  employer: string | null;
  batchIds: string[];
  batchCodes: string[];
  startsAt: string;
  endsAt: string;
  venue: string | null;
  onlineUrl: string | null;
  capacity: number | null;
  status: string;
  cancelReason: string | null;
  registered: number;
  attended: number;
}
interface Detail extends Session {
  registrations: { enrolmentId: string; enrolmentNo: string; studentName: string; batchCode: string; attended: boolean | null }[];
}

export default function PlacementSessionsPage() {
  const { can } = useSession();
  const manage = can('plc.drive.manage');
  const list = useResource<{ data: Session[] }>('/placement-sessions');
  const [editing, setEditing] = useState<Session | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const now = Date.now();
  return (
    <div>
      <PageHeader
        title="Talks and training"
        description="Pre-placement talks by companies and placement training such as aptitude practice or mock interviews. Publishing tells the students of the chosen batches; they register on the portal, and you mark who came."
        actions={manage ? <Button onClick={() => setEditing('new')}>New session</Button> : null}
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No talks or training sessions yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Session</th>
                <th className="px-4 py-2">When and where</th>
                <th className="px-4 py-2">Batches</th>
                <th className="px-4 py-2">Registered</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((s) => (
                <tr key={s.id} aria-label={s.title}>
                  <td className="px-4 py-2">
                    <button type="button" className="font-medium text-navy underline" onClick={() => setOpen(s.id)}>
                      {s.title}
                    </button>
                    <p className="text-muted">
                      {SESSION_KIND[s.kind]}
                      {s.employer ? ` · ${s.employer}` : ''}
                    </p>
                  </td>
                  <td className="px-4 py-2">
                    {fmtDateTime(s.startsAt)}
                    <p className="text-muted">{[s.venue, s.onlineUrl ? 'online' : null].filter(Boolean).join(' and ')}</p>
                  </td>
                  <td className="px-4 py-2">{s.batchCodes.join(', ')}</td>
                  <td className="px-4 py-2">
                    {s.registered}
                    {s.capacity ? ` of ${s.capacity}` : ''}
                    {new Date(s.startsAt).getTime() <= now && s.status === 'published' ? <p className="text-muted">{s.attended} attended</p> : null}
                  </td>
                  <td className="px-4 py-2">
                    <StatusBadge map={STATUS} status={s.status} />
                    {s.status === 'draft' && manage ? (
                      <div className="mt-1">
                        <Button variant="secondary" onClick={() => setEditing(s)}>
                          Edit
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SessionDialog
        existing={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          list.reload();
        }}
      />
      <DetailDialog id={open} manage={manage} onClose={() => setOpen(null)} onChange={list.reload} />
    </div>
  );
}

function SessionDialog({ existing, open, onClose, onDone }: { existing: Session | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const { institutionId: chosen, picker } = useInstitutionChoice();
  const institutionId = existing?.institutionId ?? chosen;
  const batches = useResource<Page<{ id: string; code: string }>>(open && institutionId ? `/batches?institutionId=${institutionId}&status=active&limit=200` : null);
  const employers = useResource<{ data: { id: string; name: string; active: boolean }[] }>(open && institutionId ? `/placement-employers?institutionId=${institutionId}` : null);
  const blank = () => {
    const d = new Date(Date.now() + 2 * 86400000);
    d.setHours(11, 0, 0, 0);
    return {
      kind: 'talk', title: '', description: '', employerId: '', batchIds: [] as string[], startsAt: localInput(d), endsAt: localInput(new Date(d.getTime() + 2 * 3600000)),
      venue: '', onlineUrl: '', capacity: '',
    };
  };
  const [v, setV] = useState(blank);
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
              kind: existing.kind, title: existing.title, description: existing.description, employerId: existing.employerId ?? '', batchIds: existing.batchIds,
              startsAt: localInput(new Date(existing.startsAt)), endsAt: localInput(new Date(existing.endsAt)), venue: existing.venue ?? '',
              onlineUrl: existing.onlineUrl ?? '', capacity: existing.capacity ? String(existing.capacity) : '',
            }
          : blank(),
      );
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!v.batchIds.length) {
      setError('Choose at least one batch');
      return;
    }
    if (!v.venue.trim() && !v.onlineUrl.trim()) {
      setError('Give a venue, an online link, or both');
      return;
    }
    setBusy(true);
    setError(null);
    const body = {
      kind: v.kind, title: v.title.trim(), description: v.description.trim(), employerId: v.kind === 'talk' && v.employerId ? v.employerId : null, batchIds: v.batchIds,
      startsAt: new Date(v.startsAt).toISOString(), endsAt: new Date(v.endsAt).toISOString(), venue: v.venue.trim() || null, onlineUrl: v.onlineUrl.trim() || null,
      capacity: v.capacity ? Number(v.capacity) : null,
    };
    try {
      if (existing) await api('PATCH', `/placement-sessions/${existing.id}`, { body, ifMatch: existing.version });
      else await post('/placement-sessions', { institutionId, ...body });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: 'title' | 'startsAt' | 'endsAt' | 'venue' | 'onlineUrl' | 'capacity', label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? 'Edit session' : 'New session'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {existing ? null : picker}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind">
            {(id) => (
              <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                <option value="talk">Pre-placement talk</option>
                <option value="training">Training</option>
              </Select>
            )}
          </Field>
          {v.kind === 'talk' ? (
            <Field label="Company" hint="Leave empty for a talk not tied to one employer">
              {(id) => (
                <Select id={id} value={v.employerId} onChange={(e) => setV({ ...v, employerId: e.target.value })}>
                  <option value="">None</option>
                  {(employers.data?.data ?? []).filter((m) => m.active || m.id === v.employerId).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : (
            <div />
          )}
        </div>
        {input('title', 'Title', { required: true, minLength: 2, maxLength: 200 })}
        <Field label="About it">
          {(id) => <Textarea id={id} rows={3} maxLength={5000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {input('startsAt', 'Starts', { type: 'datetime-local', required: true })}
          {input('endsAt', 'Ends', { type: 'datetime-local', required: true })}
          {input('venue', 'Venue', { maxLength: 200 })}
          {input('onlineUrl', 'Online link', { type: 'url', pattern: 'https://.*', maxLength: 500, placeholder: 'https://' })}
          {input('capacity', 'Places', { type: 'number', min: 1, max: 5000 })}
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">For batches</legend>
          <div className="flex flex-wrap gap-3 text-sm">
            {(batches.data?.data ?? []).map((b) => (
              <label key={b.id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={v.batchIds.includes(b.id)}
                  onChange={(e) => setV({ ...v, batchIds: e.target.checked ? [...v.batchIds, b.id] : v.batchIds.filter((x) => x !== b.id) })}
                />
                {b.code}
              </label>
            ))}
            {batches.data && !batches.data.data.length ? <span className="text-muted">No active batches</span> : null}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DetailDialog({ id, manage, onClose, onChange }: { id: string | null; manage: boolean; onClose: () => void; onChange: () => void }) {
  const d = useResource<Detail>(id ? `/placement-sessions/${id}` : null);
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  if (id !== last) {
    setLast(id);
    setMarks({});
    setReason('');
    setMessage(null);
  }
  const s = d.data;
  const started = s ? new Date(s.startsAt).getTime() <= Date.now() : false;
  const over = s ? new Date(s.endsAt).getTime() <= Date.now() : false;
  const run = async (key: string, fn: () => Promise<Detail | null>, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      const r = await fn();
      if (r) d.setData(r);
      setMessage({ tone: 'success', text: ok });
      onChange();
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open={!!id} title={s?.title ?? 'Session'} onClose={onClose} wide>
      {d.error ? (
        <Alert>{errorText(d.error)}</Alert>
      ) : !s ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-4 text-sm">
          {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
          <div>
            <p>
              <StatusBadge map={STATUS} status={s.status} /> {SESSION_KIND[s.kind]}
              {s.employer ? ` · ${s.employer}` : ''} · {s.batchCodes.join(', ')}
            </p>
            <p className="mt-1">
              {fmtDateTime(s.startsAt)} to {fmtDateTime(s.endsAt)}
              {s.venue ? ` · ${s.venue}` : ''}
              {s.onlineUrl ? ` · ${s.onlineUrl}` : ''}
            </p>
            {s.description ? <p className="mt-1 whitespace-pre-line">{s.description}</p> : null}
            {s.cancelReason ? <p className="mt-1 text-muted">Cancelled: {s.cancelReason}</p> : null}
          </div>
          {manage && s.status === 'draft' ? (
            <div className="flex gap-2">
              <Button
                busy={busy === 'publish'}
                onClick={() =>
                  run('publish', async () => {
                    const r = await api<{ notified: number; session: Detail }>('POST', `/placement-sessions/${s.id}/publish`, { ifMatch: s.version });
                    return r.session;
                  }, 'Published. The students of its batches have been told.')
                }
              >
                Publish
              </Button>
              <Button
                variant="secondary"
                busy={busy === 'delete'}
                onClick={() =>
                  run('delete', async () => {
                    await api('DELETE', `/placement-sessions/${s.id}`, { ifMatch: s.version });
                    onClose();
                    return null;
                  }, 'Deleted.')
                }
              >
                Delete draft
              </Button>
            </div>
          ) : null}
          <section aria-label="Registrations">
            <h3 className="mb-1 font-semibold text-navy">
              Registered ({s.registered}
              {s.capacity ? ` of ${s.capacity}` : ''})
            </h3>
            {!s.registrations.length ? (
              <p className="text-muted">No one has registered yet.</p>
            ) : (
              <ul className="divide-y divide-line rounded border border-line">
                {s.registrations.map((r) => {
                  const value = marks[r.enrolmentId] ?? r.attended ?? false;
                  return (
                    <li key={r.enrolmentId} className="flex items-center justify-between gap-2 px-3 py-2">
                      <span>
                        {r.studentName} <span className="text-muted">· {r.enrolmentNo} · {r.batchCode}</span>
                      </span>
                      {started && manage && s.status === 'published' ? (
                        <label className="flex items-center gap-1">
                          <input type="checkbox" checked={value} onChange={(e) => setMarks({ ...marks, [r.enrolmentId]: e.target.checked })} />
                          Attended
                        </label>
                      ) : r.attended !== null ? (
                        <span>{r.attended ? 'Attended' : 'Absent'}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {started && manage && s.status === 'published' && s.registrations.length ? (
              <div className="mt-2">
                <Button
                  busy={busy === 'attendance'}
                  onClick={() =>
                    run('attendance', () =>
                      post<Detail>(`/placement-sessions/${s.id}/attendance`, {
                        marks: s.registrations.map((r) => ({ enrolmentId: r.enrolmentId, attended: marks[r.enrolmentId] ?? r.attended ?? false })),
                      }), 'Attendance saved.')
                  }
                >
                  Save attendance
                </Button>
              </div>
            ) : null}
            {!started && s.status === 'published' ? <p className="mt-1 text-muted">Attendance can be marked once the session starts.</p> : null}
          </section>
          {manage && s.status === 'published' && !over ? (
            <section aria-label="Cancel session" className="space-y-2">
              <Field label="Reason for cancelling" hint="Sent to everyone registered">
                {(fid) => <Input id={fid} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Button
                variant="secondary"
                busy={busy === 'cancel'}
                disabled={reason.trim().length < 5}
                onClick={() =>
                  run('cancel', () => api<Detail>('POST', `/placement-sessions/${s.id}/cancel`, { body: { reason: reason.trim() }, ifMatch: s.version }), 'Cancelled. Everyone registered has been told.')
                }
              >
                Cancel session
              </Button>
            </section>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
