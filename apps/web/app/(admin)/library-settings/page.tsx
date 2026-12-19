'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice, WEEKDAYS } from '@/components/library';
import { Alert, Button, Field, Input, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Policy {
  id: string;
  version: number;
  borrowerKind: 'student' | 'staff';
  maxLoans: number;
  loanDays: number;
  maxRenewals: number;
  maxReservations: number;
  holdDays: number;
  finePerDay: number;
  fineGraceDays: number;
  fineCap: number | null;
  blockFinesAbove: number | null;
  blockWhenOverdue: boolean;
}
interface Settings {
  institutionId: string;
  settings: { version: number; closedWeekdays: number[]; remindDaysBefore: number; lostDefaultCharge: number; lostProcessingFee: number } | null;
  policies: Policy[];
}

export default function LibrarySettingsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<Settings>(institutionId ? `/library/settings?institutionId=${institutionId}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  // The form remounts with the saved version, so the confirmation lives here.
  const [saved, setSaved] = useState(false);
  return (
    <div>
      <PageHeader title="Library settings" description="Opening days, reminders, lost-item charges and the lending rules for students and for staff. Nothing can be lent to a kind of borrower until its rules are set." />
      {picker}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="grid max-w-5xl gap-6 lg:grid-cols-2">
          <General key={`g${d.settings?.version ?? 0}`} d={d} saved={saved} onSaved={() => { setSaved(true); r.reload(); }} />
          {(['student', 'staff'] as const).map((k) => {
            const p = d.policies.find((x) => x.borrowerKind === k) ?? null;
            return <Rules key={`${k}${p?.version ?? 0}`} kind={k} institutionId={institutionId} existing={p} onSaved={r.reload} />;
          })}
        </div>
      )}
    </div>
  );
}

function General({ d, saved, onSaved }: { d: Settings; saved: boolean; onSaved: () => void }) {
  const { can } = useSession();
  const s = d.settings;
  const [closed, setClosed] = useState<number[]>(s?.closedWeekdays ?? []);
  const [v, setV] = useState({
    remindDaysBefore: String(s?.remindDaysBefore ?? 0), lostDefaultCharge: String(s?.lostDefaultCharge ?? 0), lostProcessingFee: String(s?.lostProcessingFee ?? 0),
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api('PUT', '/library/settings', {
        body: { institutionId: d.institutionId, closedWeekdays: closed, remindDaysBefore: Number(v.remindDaysBefore), lostDefaultCharge: Number(v.lostDefaultCharge), lostProcessingFee: Number(v.lostProcessingFee) },
        ifMatch: s?.version,
      });
      onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Opening days and charges" className="space-y-4 rounded-lg border border-line bg-white p-4 lg:col-span-2">
      <h2 className="font-semibold text-navy">Opening days and charges</h2>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : saved ? <Alert tone="success">Saved</Alert> : null}
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Closed on</legend>
        <p className="mb-2 text-sm text-muted">Due dates never fall on these days, nor on holidays and vacations in the academic calendar.</p>
        <div className="flex flex-wrap gap-3 text-sm">
          {WEEKDAYS.map((w, i) => (
            <label key={w} className="flex items-center gap-1">
              <input type="checkbox" checked={closed.includes(i)} onChange={(e) => setClosed(e.target.checked ? [...closed, i] : closed.filter((x) => x !== i))} />
              {w}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Remind days before due" hint="0 for no reminder">
          {(id) => <Input id={id} type="number" min={0} max={14} required value={v.remindDaysBefore} onChange={(e) => setV({ ...v, remindDaysBefore: e.target.value })} />}
        </Field>
        <Field label="Lost item charge (₹)" hint="When the copy has no price">
          {(id) => <Input id={id} type="number" min="0" step="0.01" required value={v.lostDefaultCharge} onChange={(e) => setV({ ...v, lostDefaultCharge: e.target.value })} />}
        </Field>
        <Field label="Processing fee for lost items (₹)">
          {(id) => <Input id={id} type="number" min="0" step="0.01" required value={v.lostProcessingFee} onChange={(e) => setV({ ...v, lostProcessingFee: e.target.value })} />}
        </Field>
      </div>
      {can('lib.config.manage') ? (
        <Button type="submit" busy={busy}>
          Save
        </Button>
      ) : null}
    </form>
  );
}

const num = (s: string) => (s === '' ? null : Number(s));

function Rules({ kind, institutionId, existing, onSaved }: { kind: 'student' | 'staff'; institutionId: string; existing: Policy | null; onSaved: () => void }) {
  const { can } = useSession();
  const str = (n: number | null | undefined, dflt = '') => (n === null || n === undefined ? dflt : String(n));
  const [v, setV] = useState({
    maxLoans: str(existing?.maxLoans), loanDays: str(existing?.loanDays), maxRenewals: str(existing?.maxRenewals), maxReservations: str(existing?.maxReservations),
    holdDays: str(existing?.holdDays), finePerDay: str(existing?.finePerDay), fineGraceDays: str(existing?.fineGraceDays), fineCap: str(existing?.fineCap),
    blockFinesAbove: str(existing?.blockFinesAbove), blockWhenOverdue: existing?.blockWhenOverdue ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const label = kind === 'student' ? 'Students' : 'Staff';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body = {
      maxLoans: Number(v.maxLoans), loanDays: Number(v.loanDays), maxRenewals: Number(v.maxRenewals), maxReservations: Number(v.maxReservations),
      holdDays: Number(v.holdDays), finePerDay: Number(v.finePerDay), fineGraceDays: Number(v.fineGraceDays), fineCap: num(v.fineCap),
      blockFinesAbove: num(v.blockFinesAbove), blockWhenOverdue: v.blockWhenOverdue,
    };
    try {
      if (existing) await api('PATCH', `/library-policies/${existing.id}`, { body, ifMatch: existing.version });
      else await post('/library-policies', { institutionId, borrowerKind: kind, ...body });
      setMsg({ tone: 'success', text: 'Saved' });
      onSaved();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const n = (k: keyof typeof v, lbl: string, props: React.InputHTMLAttributes<HTMLInputElement> & { hint?: string } = {}) => {
    const { hint, ...rest } = props;
    return (
      <Field label={`${label}: ${lbl}`} hint={hint} required={rest.required}>
        {(id) => <Input id={id} type="number" value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...rest} />}
      </Field>
    );
  };
  return (
    <form onSubmit={save} aria-label={`Lending rules for ${label.toLowerCase()}`} className="space-y-3 rounded-lg border border-line bg-white p-4">
      <h2 className="font-semibold text-navy">Lending rules for {label.toLowerCase()}</h2>
      {!existing ? <Alert tone="info">{`Not set yet: nothing can be lent to ${label.toLowerCase()}.`}</Alert> : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="grid grid-cols-2 gap-3">
        {n('maxLoans', 'items at a time', { required: true, min: 1, max: 100 })}
        {n('loanDays', 'loan days', { required: true, min: 1, max: 365 })}
        {n('maxRenewals', 'renewals', { required: true, min: 0, max: 20 })}
        {n('maxReservations', 'reservations', { required: true, min: 0, max: 50 })}
        {n('holdDays', 'days a reserved copy is held', { required: true, min: 1, max: 30 })}
        {n('finePerDay', 'fine per day late (₹)', { required: true, min: 0, step: '0.01' })}
        {n('fineGraceDays', 'grace days', { required: true, min: 0, max: 60, hint: 'No fine if this late or less' })}
        {n('fineCap', 'most fine per item (₹)', { min: 0, step: '0.01', hint: 'Empty for no cap' })}
        {n('blockFinesAbove', 'stop issuing above unpaid fines of (₹)', { min: 0, step: '0.01', hint: 'Empty to never stop' })}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={v.blockWhenOverdue} onChange={(e) => setV({ ...v, blockWhenOverdue: e.target.checked })} />
        Stop issuing while anything is overdue
      </label>
      {can('lib.config.manage') ? (
        <Button type="submit" busy={busy}>
          {`Save rules for ${label.toLowerCase()}`}
        </Button>
      ) : null}
    </form>
  );
}
