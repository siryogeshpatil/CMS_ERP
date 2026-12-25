'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/privacy';
import { Alert, Button, Field, Input, Textarea } from '@/components/ui';
import { post } from '@/lib/api';

export interface ContactChange {
  field: 'mobile' | 'email';
  guardianId: string | null;
  label: string;
  from: string | null;
  to: string | null;
}

interface Contact {
  mobile: string | null;
  email: string | null;
  guardians: { id: string; relation: string; name: string; mobile: string | null; email: string | null }[];
  pending: { requestId: string; createdAt: string; dueAt: string; changes: ContactChange[] } | null;
  privacyReady: boolean;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The changes asked for, as "from → to" rows. */
export function ChangeList({ changes }: { changes: ContactChange[] }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted">
        <tr>
          <th className="py-1 pr-4 font-medium">Detail</th>
          <th className="py-1 pr-4 font-medium">Held now</th>
          <th className="py-1 font-medium">Asked for</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c) => (
          <tr key={`${c.guardianId ?? 'self'}-${c.field}`} className="border-t border-line">
            <td className="py-1 pr-4">{c.label}</td>
            <td className="py-1 pr-4">{c.from ?? <span className="text-muted">none</span>}</td>
            <td className="py-1 font-medium">{c.to ?? <span className="text-muted">remove it</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The student's and guardians' phone numbers and emails, and a form to ask for corrections. */
export function ContactCorrection({ enrolmentId, onSent }: { enrolmentId: string; onSent: () => void }) {
  const base = `/me/enrolments/${enrolmentId}`;
  const r = useResource<Contact>(`${base}/contact`);
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  const d = r.data;
  if (!d) return null;
  const start = () => {
    const init: Record<string, string> = { mobile: d.mobile ?? '', email: d.email ?? '' };
    for (const g of d.guardians) {
      init[`${g.id}.mobile`] = g.mobile ?? '';
      init[`${g.id}.email`] = g.email ?? '';
    }
    setV(init);
    setNote('');
    setError(null);
    setEditing(true);
  };
  const send = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`${base}/contact-corrections`, {
        mobile: v.mobile,
        email: v.email,
        guardians: d.guardians.map((g) => ({ id: g.id, mobile: v[`${g.id}.mobile`], email: v[`${g.id}.email`] })),
        note: note.trim(),
      });
      setEditing(false);
      r.reload();
      onSent();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (key: string, label: string, type: 'tel' | 'email') => (
    <Field label={label}>
      {(id) => <Input id={id} type={type} inputMode={type === 'tel' ? 'tel' : 'email'} value={v[key] ?? ''} onChange={(e) => setV({ ...v, [key]: e.target.value })} />}
    </Field>
  );
  return (
    <section aria-label="My contact details" className="rounded-lg border border-line bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="font-semibold text-navy">My contact details</h2>
        {d.privacyReady && !d.pending && !editing ? (
          <Button variant="secondary" onClick={start}>
            Correct them
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form onSubmit={send} aria-label="Correct my contact details" className="space-y-4 p-4">
          {error ? <Alert>{error}</Alert> : null}
          <p className="text-sm text-muted">Change what is wrong and leave the rest. Clear a box to have that detail removed. The college checks the change before it is made.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {input('mobile', 'Your mobile', 'tel')}
            {input('email', 'Your email', 'email')}
            {d.guardians.map((g) => (
              <div key={g.id} className="contents">
                {input(`${g.id}.mobile`, `${cap(g.relation)} (${g.name}) mobile`, 'tel')}
                {input(`${g.id}.email`, `${cap(g.relation)} (${g.name}) email`, 'email')}
              </div>
            ))}
          </div>
          <Field label="Anything the college should know">
            {(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Ask for these corrections
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-3 p-4 text-sm">
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
            <dt className="text-muted">Your mobile</dt>
            <dd>{d.mobile ?? 'none'}</dd>
            <dt className="text-muted">Your email</dt>
            <dd>{d.email ?? 'none'}</dd>
            {d.guardians.map((g) => (
              <div key={g.id} className="contents">
                <dt className="text-muted">
                  {cap(g.relation)} ({g.name})
                </dt>
                <dd>{[g.mobile, g.email].filter(Boolean).join(' · ') || 'no contact details'}</dd>
              </div>
            ))}
          </dl>
          {d.pending ? (
            <div role="status" className="rounded-md bg-surface p-3">
              <p className="mb-2 font-medium text-navy">
                Correction asked for on {when(d.pending.createdAt)}; the college replies by {when(d.pending.dueAt)}.
              </p>
              <ChangeList changes={d.pending.changes} />
            </div>
          ) : null}
          {!d.privacyReady ? <p className="text-muted">To correct these, write to the college office.</p> : null}
        </div>
      )}
    </section>
  );
}
