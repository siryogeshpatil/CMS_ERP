'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Settings {
  institutionId: string;
  version: number | null;
  maxAcceptedOffers: number | null;
}

export default function PlacementSettingsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<Settings>(institutionId ? `/placements/settings?institutionId=${institutionId}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  // The form remounts with the saved version, so the confirmation lives here.
  const [saved, setSaved] = useState(false);
  return (
    <div>
      <PageHeader title="Placement settings" description="Rules that apply to every placement drive of the institution." />
      {picker}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? <p className="text-sm text-muted">Loading…</p> : <Form key={d.version ?? 0} d={d} saved={saved} onSaved={() => { setSaved(true); r.reload(); }} />}
    </div>
  );
}

function Form({ d, saved, onSaved }: { d: Settings; saved: boolean; onSaved: () => void }) {
  const { can } = useSession();
  const [max, setMax] = useState(d.maxAcceptedOffers === null ? '' : String(d.maxAcceptedOffers));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('PUT', '/placements/settings', { body: { institutionId: d.institutionId, maxAcceptedOffers: max === '' ? null : Number(max) }, ifMatch: d.version ?? undefined });
      onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Placement rules" className="max-w-xl space-y-4 rounded-lg border border-line bg-white p-4">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : saved ? <Alert tone="success">Saved</Alert> : null}
      <Field label="Most placement offers a student may accept" hint="Leave empty for no limit. A drive can still be opened to students already placed.">
        {(id) => <Input id={id} type="number" min={1} max={10} value={max} onChange={(e) => setMax(e.target.value)} />}
      </Field>
      {can('plc.drive.manage') ? (
        <Button type="submit" busy={busy}>
          Save
        </Button>
      ) : null}
    </form>
  );
}
