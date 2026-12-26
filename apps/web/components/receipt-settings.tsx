'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Field, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

interface Settings {
  institutionId: string;
  version: number | null;
  legalName: string | null;
  address: string | null;
  pan: string | null;
  registrationNo: string | null;
  registrationFrom: string | null;
  registrationUntil: string | null;
  signatory: string;
  note: string;
}
const KEYS = ['legalName', 'address', 'pan', 'registrationNo', 'registrationFrom', 'registrationUntil', 'signatory', 'note'] as const;
type Draft = Record<(typeof KEYS)[number], string>;

/** What donation receipts print: the trust or society, its PAN and its 80G registration. */
export function ReceiptSettings({ canEdit }: { canEdit: boolean }) {
  const choice = useInstitutionChoice();
  const s = useResource<Settings>(choice.institutionId ? `/alumni-receipt-settings?institutionId=${choice.institutionId}` : null);
  return (
    <section aria-label="Receipt details" className="mt-8 space-y-3 rounded-lg border border-line bg-white p-4">
      <h2 className="font-semibold text-navy">Receipt details</h2>
      <p className="text-sm text-muted">
        Printed on every receipt. A receipt says a gift qualifies for a tax deduction only when it is money received while the 80G registration was valid. The
        certificate of donation itself comes from the income tax portal once you file the statement of donations.
      </p>
      {choice.picker}
      {s.error ? <Alert>{errorText(s.error)}</Alert> : null}
      {s.data && s.data.institutionId === choice.institutionId ? (
        <Form key={s.data.institutionId} s={s.data} canEdit={canEdit} onSaved={(next) => s.setData(next)} />
      ) : null}
    </section>
  );
}

function Form({ s, canEdit, onSaved }: { s: Settings; canEdit: boolean; onSaved: (s: Settings) => void }) {
  const [v, setV] = useState<Draft>(Object.fromEntries(KEYS.map((k) => [k, s[k] ?? ''])) as Draft);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body = Object.fromEntries(KEYS.map((k) => [k, v[k].trim() || null]));
    try {
      const next = await api<Settings>('PUT', '/alumni-receipt-settings', {
        body: { ...body, institutionId: s.institutionId, signatory: v.signatory.trim() || 'Authorised signatory', note: v.note.trim() },
        ifMatch: s.version ?? undefined,
      });
      onSaved(next);
      setMsg({ tone: 'success', text: 'Saved. New downloads of receipts use these details.' });
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const input = (k: (typeof KEYS)[number], label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id, desc) => <Input id={id} aria-describedby={desc} disabled={!canEdit} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <form onSubmit={save} aria-label="Receipt details form" className="space-y-3 text-sm">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="grid gap-3 md:grid-cols-2">
        {input('legalName', 'Legal name of the trust or society', { maxLength: 200 }, 'Empty to print the institution’s name')}
        {input('pan', 'PAN', { maxLength: 10 })}
        {input('address', 'Address', { maxLength: 500 })}
        {input('registrationNo', '80G registration number', { maxLength: 100 })}
        {input('registrationFrom', 'Registration valid from', { type: 'date' })}
        {input('registrationUntil', 'Registration valid until', { type: 'date' })}
        {input('signatory', 'Signed by', { maxLength: 120 })}
      </div>
      <Field label="Note printed on receipts">
        {(id) => <Textarea id={id} rows={2} maxLength={1000} disabled={!canEdit} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}
      </Field>
      {canEdit ? (
        <Button type="submit" busy={busy}>
          Save receipt details
        </Button>
      ) : null}
    </form>
  );
}
