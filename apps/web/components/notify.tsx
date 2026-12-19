'use client';

import { useEffect, useState } from 'react';
import { api, post } from '@/lib/api';
import { errorText, useResource } from './academics';
import { Alert, Button, Dialog, Field, Input, Textarea } from './ui';

export interface Kind {
  kind: string;
  label: string;
  recipients: string;
  canOptOut: boolean;
}
export interface Template {
  id: string;
  version: number;
  institutionId: string;
  kind: string;
  kindLabel: string;
  channel: 'email' | 'sms';
  subject: string | null;
  body: string;
  dltTemplateId: string | null;
  active: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export const CHANNEL = { email: 'Email', sms: 'SMS' } as const;

/** Writes or edits one email or SMS template, with a live preview using sample values. */
export function TemplateDialog({
  open,
  institutionId,
  kind,
  channel,
  current,
  placeholders,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  kind: Kind | null;
  channel: 'email' | 'sms';
  current: Template | null;
  placeholders: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ subject: '', body: '', dlt: '', active: true });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ subject: string | null; body: string; length: number; smsParts: number | null; issues: string[] } | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setV({ subject: current?.subject ?? '', body: current?.body ?? '', dlt: current?.dltTemplateId ?? '', active: current?.active ?? true });
      setError('');
      setPreview(null);
    }
  }

  useEffect(() => {
    if (!open || !v.body.trim()) return;
    const timer = setTimeout(() => {
      post<typeof preview>('/notification-templates/preview', { channel, subject: channel === 'email' ? v.subject : null, body: v.body })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(timer);
  }, [open, channel, v.subject, v.body]);

  const save = async () => {
    setBusy(true);
    setError('');
    const fields = {
      subject: channel === 'email' ? v.subject : null,
      body: v.body,
      dltTemplateId: channel === 'sms' ? v.dlt || null : null,
      active: v.active,
    };
    try {
      if (current) await api('PATCH', `/notification-templates/${current.id}`, { body: fields, ifMatch: current.version });
      else await post('/notification-templates', { ...fields, institutionId, kind: kind?.kind, channel });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={`${CHANNEL[channel]} for “${kind?.label ?? ''}”`} onClose={onClose} wide>
      <p className="mb-4 text-sm text-muted">
        Goes to: {kind?.recipients}. Placeholders: {placeholders.map((p) => `{{${p}}}`).join(', ')}.
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-4">
          {channel === 'email' ? (
            <Field label="Subject" required>
              {(id) => <Input id={id} value={v.subject} maxLength={200} onChange={(e) => setV({ ...v, subject: e.target.value })} />}
            </Field>
          ) : (
            <Field label="DLT template ID" required hint="The ID of this exact text as registered on your operator's DLT platform">
              {(id, d) => <Input id={id} aria-describedby={d} inputMode="numeric" value={v.dlt} onChange={(e) => setV({ ...v, dlt: e.target.value.trim() })} />}
            </Field>
          )}
          <Field label="Message" required>
            {(id) => <Textarea id={id} rows={channel === 'sms' ? 4 : 8} maxLength={channel === 'sms' ? 500 : 5000} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            Send this {CHANNEL[channel].toLowerCase()} (untick to pause it)
          </label>
        </div>
        <section aria-label="Preview" className="rounded-md border border-line bg-surface p-3 text-sm">
          <h3 className="mb-2 font-semibold text-navy">Preview with sample values</h3>
          {preview ? (
            <>
              {preview.subject ? <p className="mb-2 font-medium">{preview.subject}</p> : null}
              <p className="whitespace-pre-wrap">{preview.body}</p>
              <p className="mt-2 text-xs text-muted">
                {preview.length} characters{preview.smsParts ? ` · ${preview.smsParts} SMS part${preview.smsParts === 1 ? '' : 's'}` : ''}
              </p>
              {preview.issues.map((i) => (
                <p key={i} className="mt-1 text-xs text-red-700">
                  {i}
                </p>
              ))}
            </>
          ) : (
            <p className="text-muted">Write a message to see it here.</p>
          )}
        </section>
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={save} busy={busy}>
          Save
        </Button>
      </div>
    </Dialog>
  );
}

interface Prefs {
  data: (Kind & { email: boolean; sms: boolean })[];
  hasEmail: boolean;
  hasMobile: boolean;
  channels: ('email' | 'sms')[];
}

/** The signed-in user's own choice of email and SMS for each kind of news. In-app is always on. */
export function ChannelPreferences() {
  const r = useResource<Prefs>('/me/notification-preferences');
  const [error, setError] = useState('');
  const set = async (kind: string, channel: 'email' | 'sms', enabled: boolean) => {
    setError('');
    try {
      await api('PUT', '/me/notification-preferences', { body: { kind, channel, enabled } });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = r.data;
  return (
    <div>
      <p className="mb-3 text-sm text-muted">
        Everything reaches your inbox here. Your college decides which news also goes out by email or SMS; you can turn those off below, except for fee
        invoices and receipts.
        {d.channels.includes('sms') && !d.hasMobile ? ' There is no mobile number on your account, so no SMS can reach you.' : ''}
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <table aria-label="Email and SMS choices" className="w-full text-sm">
        <thead className="text-left text-muted">
          <tr>
            <th className="py-1">News</th>
            {d.channels.map((c) => (
              <th key={c} className="py-1 text-center">
                {CHANNEL[c]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {d.data.map((k) => (
            <tr key={k.kind}>
              <td className="py-2">{k.label}</td>
              {d.channels.map((c) => (
                <td key={c} className="py-2 text-center">
                  <input
                    type="checkbox"
                    aria-label={`${CHANNEL[c]}: ${k.label}`}
                    checked={k[c]}
                    disabled={!k.canOptOut}
                    onChange={(e) => void set(k.kind, c, e.target.checked)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
