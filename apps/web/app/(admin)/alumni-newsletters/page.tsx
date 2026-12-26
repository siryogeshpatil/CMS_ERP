'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { fmtDateTime } from '@/components/placements';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Mails {
  total: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
  unsubscribed: number;
}
interface Newsletter {
  id: string;
  version: number;
  institutionId: string;
  subject: string;
  body: string;
  preview?: string;
  years: number[] | null;
  chapterId: string | null;
  chapterName: string | null;
  status: 'draft' | 'sent';
  sentAt: string | null;
  sentBy: string | null;
  createdAt: string;
  mails: Mails;
  audience?: { reach: number; noConsent: number; noEmail: number };
  log?: { id: string; name: string; graduationYear: number; to: string; status: string; skipReason: string | null; lastError: string | null; sentAt: string | null; unsubscribedAt: string | null }[];
}

const MAIL_STATUS: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' }> = {
  queued: { label: 'Waiting to send', tone: 'warn' },
  sent: { label: 'Sent', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Not sent', tone: 'neutral' },
};

const who = (n: Pick<Newsletter, 'years' | 'chapterName'>) =>
  [n.years ? `Class of ${n.years.join(', ')}` : 'All alumni', n.chapterName ? `members of the ${n.chapterName}` : null].filter(Boolean).join(', ');

export default function AlumniNewslettersPage() {
  const { can } = useSession();
  const choice = useInstitutionChoice();
  const list = useResource<{ data: Newsletter[] }>(choice.institutionId ? `/alumni-newsletters?institutionId=${choice.institutionId}` : null);
  const [edit, setEdit] = useState<Newsletter | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const write = can('alu.alumni.manage') || can('alu.event.manage');
  return (
    <div>
      <PageHeader
        title="Alumni newsletters"
        description="Email news to alumni. It goes only to those who agreed to be contacted and have an email, and each email has a link to stop them."
        actions={write && choice.institutionId ? <Button onClick={() => setEdit('new')}>New newsletter</Button> : null}
      />
      {choice.picker}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !choice.institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No newsletters yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table aria-label="Newsletters" className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Subject</th>
                <th className="px-4 py-2">For</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((n) => (
                <tr key={n.id} aria-label={n.subject}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{n.subject}</span>
                    {n.preview ? <p className="line-clamp-1 text-muted">{n.preview}</p> : null}
                  </td>
                  <td className="px-4 py-2">{who(n)}</td>
                  <td className="px-4 py-2">
                    {n.status === 'draft' ? (
                      <Badge>Draft</Badge>
                    ) : (
                      <>
                        <Badge tone="good">Sent</Badge> <span className="text-muted">{fmtDateTime(n.sentAt as string)} · {n.mails.sent} of {n.mails.total} emailed</span>
                      </>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button type="button" className="text-brand underline" onClick={() => setOpen(n.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Editor
        open={edit !== null}
        institutionId={choice.institutionId}
        existing={edit === 'new' ? null : edit}
        onClose={() => setEdit(null)}
        onDone={(n) => {
          setEdit(null);
          list.reload();
          setOpen(n.id);
        }}
      />
      <Detail
        id={open}
        write={write}
        onClose={() => setOpen(null)}
        onEdit={(n) => {
          setOpen(null);
          setEdit(n);
        }}
        onChanged={() => list.reload()}
      />
    </div>
  );
}

function Detail({ id, write, onClose, onEdit, onChanged }: { id: string | null; write: boolean; onClose: () => void; onEdit: (n: Newsletter) => void; onChanged: () => void }) {
  const r = useResource<Newsletter>(id ? `/alumni-newsletters/${id}` : null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const n = id && r.data?.id === id ? r.data : null;
  const close = () => {
    setConfirm(false);
    setError('');
    setNotice('');
    onClose();
  };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!id} title={n ? n.subject : 'Newsletter'} onClose={close}>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!n ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-4 text-sm">
          {error ? <Alert>{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <p className="text-muted">For: {who(n)}</p>
          <p className="whitespace-pre-line rounded border border-line bg-surface p-3">{n.body}</p>
          {n.status === 'draft' && n.audience ? (
            <section aria-label="Who it reaches" className="space-y-1">
              <p className="font-medium">
                It will be emailed to {n.audience.reach} {n.audience.reach === 1 ? 'alumnus' : 'alumni'}.
              </p>
              <p className="text-muted">
                Not sent to {n.audience.noConsent} who have not agreed to be contacted, and {n.audience.noEmail} with no email.
              </p>
            </section>
          ) : null}
          {n.status === 'draft' && write ? (
            confirm ? (
              <div className="space-y-2 rounded border border-line p-3">
                <p>Emails cannot be called back once sent. Send this newsletter now?</p>
                <div className="flex gap-2">
                  <Button
                    busy={busy}
                    onClick={() =>
                      void act(async () => {
                        const out = await post<Newsletter & { queued: number }>(`/alumni-newsletters/${n.id}/send`, {});
                        r.setData(out);
                        setConfirm(false);
                        setNotice(`Sending to ${out.queued} ${out.queued === 1 ? 'alumnus' : 'alumni'}.`);
                        onChanged();
                      })
                    }
                  >
                    Yes, send it
                  </Button>
                  <Button variant="secondary" onClick={() => setConfirm(false)}>
                    Not yet
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button disabled={!n.audience?.reach} onClick={() => setConfirm(true)}>
                  Send
                </Button>
                <Button variant="secondary" onClick={() => onEdit(n)}>
                  Edit
                </Button>
                <Button
                  variant="secondary"
                  busy={busy}
                  onClick={() =>
                    void act(async () => {
                      await api('DELETE', `/alumni-newsletters/${n.id}`);
                      onChanged();
                      close();
                    })
                  }
                >
                  Delete draft
                </Button>
              </div>
            )
          ) : null}
          {n.status === 'sent' ? (
            <section aria-label="Delivery" className="space-y-2">
              <p>
                Sent {fmtDateTime(n.sentAt as string)}
                {n.sentBy ? ` by ${n.sentBy}` : ''}: {n.mails.sent} emailed, {n.mails.queued} waiting, {n.mails.failed} failed, {n.mails.skipped} not sent,{' '}
                {n.mails.unsubscribed} stopped emails from it.
              </p>
              <Button variant="secondary" onClick={() => r.reload()}>
                Refresh
              </Button>
              <ul aria-label="Recipients" className="divide-y divide-line">
                {n.log?.map((m) => {
                  const s = MAIL_STATUS[m.status] ?? { label: m.status, tone: 'neutral' as const };
                  return (
                    <li key={m.id} aria-label={m.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        {m.name}, class of {m.graduationYear} <span className="text-muted">{m.to}</span>
                        {m.skipReason ? <span className="block text-muted">{m.skipReason}</span> : null}
                        {m.lastError && m.status !== 'sent' ? <span className="block text-danger">{m.lastError}</span> : null}
                        {m.unsubscribedAt ? <span className="block text-muted">Stopped these emails {fmtDateTime(m.unsubscribedAt)}</span> : null}
                      </span>
                      <Badge tone={s.tone}>{s.label}</Badge>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function Editor({
  open,
  institutionId,
  existing,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  existing: Newsletter | null;
  onClose: () => void;
  onDone: (n: Newsletter) => void;
}) {
  const chapters = useResource<{ data: { id: string; name: string; active: boolean }[] }>(open && institutionId ? `/alumni-chapters?institutionId=${institutionId}` : null);
  const [v, setV] = useState({ subject: '', body: '', years: '', chapterId: '' });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (open !== last) {
    setLast(open);
    if (open) {
      setError('');
      setV({ subject: existing?.subject ?? '', body: existing?.body ?? '', years: existing?.years?.join(', ') ?? '', chapterId: existing?.chapterId ?? '' });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const years = v.years.trim() ? v.years.split(/[\s,]+/).filter(Boolean).map(Number) : null;
    if (years?.some((y) => !Number.isInteger(y))) return setError('Write graduation years as numbers, such as 2015, 2016');
    setBusy(true);
    setError('');
    try {
      const body = { subject: v.subject.trim(), body: v.body.trim(), years, chapterId: v.chapterId || null };
      const n = existing
        ? await api<Newsletter>('PATCH', `/alumni-newsletters/${existing.id}`, { body, ifMatch: existing.version })
        : await post<Newsletter>('/alumni-newsletters', { institutionId, ...body });
      onDone(n);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={existing ? 'Edit newsletter' : 'New newsletter'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Subject" required>
          {(id) => <Input id={id} required minLength={3} maxLength={200} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} />}
        </Field>
        <Field label="Message" required hint="Plain text. Each email starts with “Dear” and the alumnus’s name, and ends with a link to stop these emails.">
          {(id, d) => <Textarea id={id} aria-describedby={d} rows={8} required minLength={10} maxLength={20000} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}
        </Field>
        <Field label="Graduation years" hint="Leave empty for every year, or list years such as 2015, 2016.">
          {(id, d) => <Input id={id} aria-describedby={d} value={v.years} onChange={(e) => setV({ ...v, years: e.target.value })} />}
        </Field>
        <Field label="Chapter">
          {(id) => (
            <Select id={id} value={v.chapterId} onChange={(e) => setV({ ...v, chapterId: e.target.value })}>
              <option value="">Everyone, in any chapter or none</option>
              {chapters.data?.data.map((c) => (
                <option key={c.id} value={c.id}>
                  Members of the {c.name}
                </option>
              ))}
            </Select>
          )}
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
