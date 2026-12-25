'use client';

import { useEffect, useState } from 'react';
import { api, post } from '@/lib/api';
import { errorText, useResource } from './academics';
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from './ui';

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
  channel: Channel;
  language: string;
  subject: string | null;
  body: string;
  dltTemplateId: string | null;
  waTemplateName: string | null;
  active: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export type Channel = 'email' | 'sms' | 'whatsapp';
export const CHANNEL = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp' } as const;

/** The languages templates can be written in. The server keeps the same list and checks against it. */
export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'हिन्दी (Hindi)' },
  { code: 'mr', name: 'मराठी (Marathi)' },
  { code: 'gu', name: 'ગુજરાતી (Gujarati)' },
  { code: 'bn', name: 'বাংলা (Bengali)' },
  { code: 'ta', name: 'தமிழ் (Tamil)' },
  { code: 'te', name: 'తెలుగు (Telugu)' },
  { code: 'kn', name: 'ಕನ್ನಡ (Kannada)' },
  { code: 'ml', name: 'മലയാളം (Malayalam)' },
  { code: 'pa', name: 'ਪੰਜਾਬੀ (Punjabi)' },
  { code: 'or', name: 'ଓଡ଼ିଆ (Odia)' },
  { code: 'as', name: 'অসমীয়া (Assamese)' },
  { code: 'ur', name: 'اردو (Urdu)' },
  { code: 'kok', name: 'कोंकणी (Konkani)' },
] as const;
export const LANGUAGE_OPTIONS = LANGUAGES.map((l) => ({ value: l.code, label: l.name }));
export const languageName = (code: string | null | undefined) => LANGUAGES.find((l) => l.code === code)?.name ?? code ?? '';

/** Writes or edits one email, SMS or WhatsApp template in one language, with a live preview using sample values. */
export function TemplateDialog({
  open,
  institutionId,
  kind,
  channel,
  language,
  current,
  placeholders,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  kind: Kind | null;
  channel: Channel;
  language: string;
  current: Template | null;
  placeholders: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ subject: '', body: '', dlt: '', wa: '', active: true });
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ subject: string | null; body: string; length: number; smsParts: number | null; parameters?: string[]; issues: string[] } | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setV({ subject: current?.subject ?? '', body: current?.body ?? '', dlt: current?.dltTemplateId ?? '', wa: current?.waTemplateName ?? '', active: current?.active ?? true });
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
      waTemplateName: channel === 'whatsapp' ? v.wa || null : null,
      active: v.active,
    };
    try {
      if (current) await api('PATCH', `/notification-templates/${current.id}`, { body: fields, ifMatch: current.version });
      else await post('/notification-templates', { ...fields, institutionId, kind: kind?.kind, channel, language });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title={`${CHANNEL[channel]} in ${languageName(current?.language ?? language)} for “${kind?.label ?? ''}”`} onClose={onClose} wide>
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
          ) : channel === 'whatsapp' ? (
            <Field
              label="WhatsApp template name"
              required
              hint="The name of this template exactly as WhatsApp approved it for your college's business account, in lowercase with underscores"
            >
              {(id, d) => <Input id={id} aria-describedby={d} value={v.wa} onChange={(e) => setV({ ...v, wa: e.target.value.trim() })} />}
            </Field>
          ) : (
            <Field label="DLT template ID" required hint="The ID of this exact text as registered on your operator's DLT platform">
              {(id, d) => <Input id={id} aria-describedby={d} inputMode="numeric" value={v.dlt} onChange={(e) => setV({ ...v, dlt: e.target.value.trim() })} />}
            </Field>
          )}
          <Field label="Message" required>
            {(id) => <Textarea id={id} rows={channel === 'email' ? 8 : 4} maxLength={channel === 'sms' ? 500 : channel === 'whatsapp' ? 1024 : 5000} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />}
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
              {channel === 'whatsapp' && preview.parameters?.length ? (
                <p className="mt-2 text-xs text-muted">
                  Sent to WhatsApp as the template’s variables, in this order: {preview.parameters.map((x, i) => `{{${i + 1}}} ${x}`).join(' · ')}
                </p>
              ) : null}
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
  data: (Kind & { email: boolean; sms: boolean; whatsapp: boolean })[];
  hasEmail: boolean;
  hasMobile: boolean;
  channels: Channel[];
  language: string | null;
}

/** The signed-in user's own choice of language, and of email, SMS and WhatsApp for each kind of news. In-app is always on. */
export function ChannelPreferences() {
  const r = useResource<Prefs>('/me/notification-preferences');
  const [error, setError] = useState('');
  const set = async (kind: string, channel: Channel, enabled: boolean) => {
    setError('');
    try {
      await api('PUT', '/me/notification-preferences', { body: { kind, channel, enabled } });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const setLanguage = async (language: string) => {
    setError('');
    try {
      await api('PUT', '/me/notification-preferences/language', { body: { language: language || null } });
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
        {d.channels.includes('whatsapp') ? ' WhatsApp messages come only for the news you tick, and you can always untick them.' : ''}
        {d.channels.some((c) => c !== 'email') && !d.hasMobile ? ' There is no mobile number on your account, so no SMS or WhatsApp can reach you.' : ''}
      </p>
      {error ? <Alert>{error}</Alert> : null}
      <div className="mb-3 max-w-xs">
        <Field label="Language for messages" hint="Used when your college has written the message in it; otherwise you get the college's usual language">
          {(id, h) => (
            <Select id={id} aria-describedby={h} value={d.language ?? ''} onChange={(e) => void setLanguage(e.target.value)}>
              <option value="">The college's usual language</option>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <table aria-label="Email, SMS and WhatsApp choices" className="w-full text-sm">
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
                    disabled={!k.canOptOut && c !== 'whatsapp'}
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
