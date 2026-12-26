'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { errorText, useResource } from './academics';
import { Alert, Button, Field, Input, Select } from './ui';

interface Rule {
  regime: 'new' | 'old';
  isDefault: boolean;
  standardDeduction: number;
  deductions: { code: string; label: string; cap: number | null }[];
}
interface Year {
  staffId: string;
  institutionName: string;
  fyStart: string;
  rules: Rule[];
  declaration: { version: number; regime: 'new' | 'old'; otherIncome: number; previousIncome: number; previousTds: number; items: { code: string; amount: number }[] } | null;
}

export const fyLabel = (fyStart: string) => `${fyStart.slice(0, 4)}-${String(Number(fyStart.slice(2, 4)) + 1).padStart(2, '0')}`;
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const REGIME = { new: 'New regime', old: 'Old regime' } as const;

function YearForm({ y }: { y: Year }) {
  // Kept here, so saving does not reload the form and lose its message.
  const [version, setVersion] = useState(y.declaration?.version ?? 0);
  const def = y.rules.find((r) => r.isDefault)?.regime ?? y.rules[0]?.regime ?? 'new';
  const [regime, setRegime] = useState<'new' | 'old'>(y.declaration?.regime ?? def);
  const [v, setV] = useState({
    otherIncome: String(y.declaration?.otherIncome ?? 0),
    previousIncome: String(y.declaration?.previousIncome ?? 0),
    previousTds: String(y.declaration?.previousTds ?? 0),
  });
  const [items, setItems] = useState<Record<string, string>>(Object.fromEntries((y.declaration?.items ?? []).map((i) => [i.code.toUpperCase(), String(i.amount)])));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const rule = y.rules.find((r) => r.regime === regime);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const saved = await api<{ version: number }>('PUT', `/me/tax/${y.staffId}`, {
        ifMatch: version,
        body: {
          fyStart: y.fyStart,
          regime,
          otherIncome: Number(v.otherIncome || 0),
          previousIncome: Number(v.previousIncome || 0),
          previousTds: Number(v.previousTds || 0),
          items: (rule?.deductions ?? []).map((d) => ({ code: d.code, amount: Number(items[d.code.toUpperCase()] || 0) })).filter((i) => i.amount > 0),
        },
      });
      setVersion(saved.version);
      setMsg({ tone: 'success', text: 'Saved. The next payroll works out your tax from this.' });
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const money = (label: string, key: keyof typeof v, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id, h) => <Input id={id} aria-describedby={h} inputMode="decimal" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} />}
    </Field>
  );
  return (
    <form aria-label={`Tax declaration ${fyLabel(y.fyStart)}`} onSubmit={save} className="space-y-3 border-t border-line pt-3">
      <h3 className="font-medium">
        {fyLabel(y.fyStart)} · {y.institutionName}
      </h3>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Tax regime" hint={rule ? `Standard deduction ${inr(rule.standardDeduction)}` : undefined}>
          {(id, h) => (
            <Select id={id} aria-describedby={h} value={regime} onChange={(e) => setRegime(e.target.value as 'new' | 'old')}>
              {y.rules.map((r) => (
                <option key={r.regime} value={r.regime}>
                  {REGIME[r.regime]}
                  {r.isDefault ? ' (if you do not choose)' : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {money('Other income for the year (₹)', 'otherIncome', 'Interest, rent and other income you want taxed through salary')}
        {money('Salary from an earlier employer this year (₹)', 'previousIncome')}
        {money('Tax deducted by that employer (₹)', 'previousTds')}
      </div>
      {rule?.deductions.length ? (
        <fieldset className="grid gap-3 md:grid-cols-2">
          <legend className="mb-1 font-medium">Deductions you claim</legend>
          {rule.deductions.map((d) => (
            <Field key={d.code} label={`${d.code}: ${d.label} (₹)`} hint={d.cap ? `Counted up to ${inr(d.cap)}` : undefined}>
              {(id, h) => (
                <Input id={id} aria-describedby={h} inputMode="decimal" value={items[d.code.toUpperCase()] ?? ''} onChange={(e) => setItems({ ...items, [d.code.toUpperCase()]: e.target.value })} />
              )}
            </Field>
          ))}
        </fieldset>
      ) : (
        <p className="text-muted">No deductions can be claimed under this regime.</p>
      )}
      <Button type="submit" busy={busy}>
        Save declaration
      </Button>
    </form>
  );
}

/** The signed-in staff member's income tax declaration for each year their college has rules for. */
export function MyTax() {
  const r = useResource<{ data: Year[] }>('/me/tax');
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data || !r.data.data.length) return null;
  return (
    <section aria-label="Income tax" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-1 text-base font-semibold text-navy">Income tax</h2>
      <p className="mb-2 text-muted">Choose your regime and declare what you claim. Tax on your salary each month is worked out from this, the salary paid so far and tax already deducted.</p>
      {r.data.data.map((y) => (
        <YearForm key={`${y.staffId}-${y.fyStart}`} y={y} />
      ))}
    </section>
  );
}
