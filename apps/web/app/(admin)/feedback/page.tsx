'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type FbForm, type Instance, WindowBadge } from '@/components/feedback';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function FeedbackPage() {
  const { can } = useSession();
  const router = useRouter();
  const [mine, setMine] = useState(false);
  const list = useResource<{ data: Instance[] }>(`/feedback/instances${mine ? '?mine=true' : ''}`);
  const [sending, setSending] = useState(false);
  return (
    <div>
      <PageHeader
        title="Feedback"
        description="Feedback opened by completed lectures and feedback sent to classes. Results appear only once enough students have answered, and never show who answered what."
        actions={can('fbk.form.manage') ? <Button onClick={() => setSending(true)}>Send a form</Button> : null}
      />
      <label className="mb-4 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
        Only about my teaching
      </label>
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No feedback yet">Lecture feedback opens when a lecture is completed, if a lecture form is chosen in feedback settings.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Feedback</th>
                <th className="px-4 py-2 font-medium">Class</th>
                <th className="px-4 py-2 font-medium">Open</th>
                <th className="px-4 py-2 text-right font-medium">Answered</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((i) => (
                <tr key={i.id} className="border-t border-line">
                  <td className="px-4 py-2">
                    <Link href={`/feedback/${i.id}`} className="font-medium text-brand hover:underline">
                      {i.title}
                    </Link>
                    <span className="block text-muted">
                      {i.formName}
                      {i.facultyName ? ` · ${i.facultyName}` : ''}
                    </span>
                  </td>
                  <td className="px-4 py-2">
                    {i.batchCode}
                    {i.divisionCode ? ` · ${i.divisionCode}` : ''}
                  </td>
                  <td className="px-4 py-2">
                    <WindowBadge i={i} /> <span className="text-muted">until {when(i.closesAt)}</span>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {i.received} of {i.eligible}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SendDialog open={sending} onClose={() => setSending(false)} onDone={(i) => router.push(`/feedback/${i.id}`)} />
    </div>
  );
}

const local = (hours: number) => {
  const d = new Date(Date.now() + hours * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

interface Teaching {
  id: string;
  divisionId: string | null;
  divisionCode: string | null;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  facultyUserId: string;
  facultyName: string;
  termLabel?: string;
}

function SendDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (i: Instance) => void }) {
  const forms = useResource<{ data: FbForm[] }>(open ? '/feedback/forms' : null);
  const batches = useResource<Page<{ id: string; code: string; name: string }>>(open ? '/batches?limit=200' : null);
  const [formId, setFormId] = useState('');
  const [batchId, setBatchId] = useState('');
  const teaching = useResource<Page<Teaching>>(batchId ? `/teaching-assignments?batchId=${batchId}&status=active&limit=200` : null);
  const [about, setAbout] = useState('');
  const [title, setTitle] = useState('');
  const [opensAt, setOpensAt] = useState(local(0));
  const [closesAt, setClosesAt] = useState(local(72));
  const [remindHours, setRemindHours] = useState('24');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const published = (forms.data?.data ?? []).filter((f) => f.publishedVersion && f.kind !== 'lecture');
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const t = teaching.data?.data.find((x) => x.id === about);
    try {
      onDone(
        await post<Instance>('/feedback/instances', {
          formId, batchId, title,
          divisionId: t?.divisionId ?? null,
          subjectId: t?.subjectId ?? null,
          facultyUserId: t?.facultyUserId ?? null,
          opensAt: new Date(opensAt).toISOString(),
          closesAt: new Date(closesAt).toISOString(),
          remindHours: remindHours ? Number(remindHours) : null,
        }),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Send a feedback form" onClose={onClose}>
      <form onSubmit={send} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Form" required hint="Published forms other than lecture forms, which open by themselves after lectures.">
          {(id) => (
            <Select id={id} required value={formId} onChange={(e) => setFormId(e.target.value)}>
              <option value="">Select…</option>
              {published.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.code})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Class" required>
          {(id) => (
            <Select id={id} required value={batchId} onChange={(e) => { setBatchId(e.target.value); setAbout(''); }}>
              <option value="">Select…</option>
              {batches.data?.data.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} · {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="About">
          {(id) => (
            <Select id={id} value={about} onChange={(e) => setAbout(e.target.value)} disabled={!batchId}>
              <option value="">The whole class (no subject or teacher)</option>
              {teaching.data?.data.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.subjectCode} · {t.facultyName}
                  {t.divisionCode ? ` · division ${t.divisionCode}` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Opens at" required>
            {(id) => <Input id={id} type="datetime-local" required value={opensAt} onChange={(e) => setOpensAt(e.target.value)} />}
          </Field>
          <Field label="Closes at" required>
            {(id) => <Input id={id} type="datetime-local" required value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />}
          </Field>
          <Field label="Remind students (hours before closing)" hint="Students who have not answered by then are reminded. Leave empty for no automatic reminder.">
            {(id) => <Input id={id} type="number" min={1} max={168} step={1} value={remindHours} onChange={(e) => setRemindHours(e.target.value)} />}
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Send
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
