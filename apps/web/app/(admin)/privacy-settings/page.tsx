'use client';

import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { InstitutionPicker, useInstitution } from '@/components/privacy';
import { Alert, Button, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

interface Settings {
  version: number;
  officerName: string;
  officerEmail: string;
  officerPhone: string | null;
  responseDays: number;
  noticeUrl: string | null;
}

export default function PrivacySettingsPage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const s = useResource<{ settings: Settings | null; canManage: boolean }>(institutionId ? `/privacy-settings?institutionId=${institutionId}` : null);
  const [v, setV] = useState({ officerName: '', officerEmail: '', officerPhone: '', responseDays: '30', noticeUrl: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const cur = s.data?.settings;
  useEffect(() => {
    setV(
      cur
        ? { officerName: cur.officerName, officerEmail: cur.officerEmail, officerPhone: cur.officerPhone ?? '', responseDays: String(cur.responseDays), noticeUrl: cur.noticeUrl ?? '' }
        : { officerName: '', officerEmail: '', officerPhone: '', responseDays: '30', noticeUrl: '' },
    );
  }, [cur]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('PUT', '/privacy-settings', {
        ifMatch: cur?.version,
        body: { institutionId, officerName: v.officerName, officerEmail: v.officerEmail, officerPhone: v.officerPhone || null, responseDays: Number(v.responseDays), noticeUrl: v.noticeUrl || null },
      });
      setMsg({ tone: 'success', text: 'Saved.' });
      s.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const disabled = !s.data?.canManage;
  return (
    <div>
      <PageHeader
        title="Privacy contact"
        description="Under the DPDP Act students can ask for a copy of their personal data, a correction, erasure, a nominee, or raise a privacy grievance. Students see this contact in the portal; requests are due within the days set here."
      />
      <div className="mb-4 max-w-md">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
      </div>
      {s.error ? <Alert>{errorText(s.error)}</Alert> : null}
      {institutionId && s.data ? (
        <form onSubmit={save} aria-label="Privacy contact" className="max-w-2xl space-y-4 rounded-lg border border-line bg-white p-4">
          {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
          {!cur ? <Alert tone="warning">Not set up yet: students cannot make privacy requests until it is.</Alert> : null}
          <Field label="Privacy officer or grievance officer" required>
            {(id) => <Input id={id} required disabled={disabled} minLength={2} maxLength={120} value={v.officerName} onChange={(e) => setV({ ...v, officerName: e.target.value })} />}
          </Field>
          <Field label="Email" required>
            {(id) => <Input id={id} type="email" required disabled={disabled} value={v.officerEmail} onChange={(e) => setV({ ...v, officerEmail: e.target.value })} />}
          </Field>
          <Field label="Phone">{(id) => <Input id={id} disabled={disabled} value={v.officerPhone} onChange={(e) => setV({ ...v, officerPhone: e.target.value })} />}</Field>
          <Field label="Days to respond" required hint="From 1 to 90 days.">
            {(id, d) => (
              <Input id={id} aria-describedby={d} type="number" min={1} max={90} required disabled={disabled} value={v.responseDays} onChange={(e) => setV({ ...v, responseDays: e.target.value })} />
            )}
          </Field>
          <Field label="Privacy notice link" hint="An https:// address students can read.">
            {(id, d) => <Input id={id} aria-describedby={d} type="url" disabled={disabled} value={v.noticeUrl} onChange={(e) => setV({ ...v, noticeUrl: e.target.value })} />}
          </Field>
          {!disabled ? (
            <div className="flex justify-end">
              <Button type="submit" busy={busy}>
                Save
              </Button>
            </div>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
