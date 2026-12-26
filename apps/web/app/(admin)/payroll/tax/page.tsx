'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { fyLabel } from '@/components/income-tax';
import { InstitutionPicker, useInstitution } from '@/components/privacy';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';

interface Rule {
  id: string;
  version: number;
  fyStart: string;
  regime: 'new' | 'old';
  isDefault: boolean;
  standardDeduction: number;
  slabs: { upTo: number | null; percent: number }[];
  rebateIncome: number | null;
  rebateMax: number | null;
  marginalRelief: boolean;
  cessPercent: number;
  deductions: { code: string; label: string; cap: number | null }[];
}
interface Declared {
  staffId: string;
  name: string;
  employeeCode: string;
  regime: 'new' | 'old' | null;
  otherIncome: number | null;
  items: { code: string; amount: number }[] | null;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const REGIME = { new: 'New regime', old: 'Old regime' } as const;
const slabText = (s: Rule['slabs']) => s.map((x) => `${x.upTo ?? 'above'} ${x.percent}`).join('\n');
const deductionText = (d: Rule['deductions']) => d.map((x) => `${x.code} | ${x.label} | ${x.cap ?? ''}`).join('\n');
const num = (s: string) => (s.trim() ? Number(s.replaceAll(',', '')) : null);

/** "400000 0" per line, the last "above 30". */
function parseSlabs(text: string) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [upTo, percent] = l.split(/\s+/);
      return { upTo: /^above$/i.test(upTo) ? null : Number(upTo.replaceAll(',', '')), percent: Number(percent) };
    });
}
/** "80C | Label | 150000" per line. */
function parseDeductions(text: string) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [code, label, cap] = l.split('|').map((x) => x.trim());
      return { code, label: label ?? code, cap: cap ? Number(cap.replaceAll(',', '')) : null };
    });
}

export default function TaxRulesPage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const rules = useResource<{ data: Rule[] }>(institutionId ? `/payroll/tax-rules?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<Rule | 'new' | null>(null);
  const [year, setYear] = useState('');
  const years = [...new Set((rules.data?.data ?? []).map((r) => r.fyStart))];
  const fy = year || years[0] || '';
  const declared = useResource<{ data: Declared[] }>(institutionId && fy ? `/payroll/tax-declarations?institutionId=${institutionId}&fyStart=${fy}` : null);
  const cur = edit && edit !== 'new' ? edit : null;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/payroll" className="text-brand hover:underline">
          Payroll
        </Link>
      </p>
      <PageHeader
        title="Income tax rules"
        description="Enter each financial year's slabs, standard deduction, rebate and cess for each regime, as the law sets them. Nothing is built in. Payroll then deducts each month's share of the year's tax on the income tax component chosen in the PF, ESI, tax and bank details."
      />
      <div className="max-w-md">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
      </div>
      {rules.error ? <Alert>{errorText(rules.error)}</Alert> : null}
      {institutionId && rules.data ? (
        <section aria-label="Tax rules" className="rounded-lg border border-line bg-white">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 className="font-semibold text-navy">Rules by year</h2>
            <Button onClick={() => setEdit('new')}>Add rules</Button>
          </div>
          {!rules.data.data.length ? <p className="p-4 text-sm text-muted">No rules yet, so payroll uses the amounts in salary structures.</p> : null}
          <ul className="divide-y divide-line text-sm">
            {rules.data.data.map((r) => (
              <li key={r.id} aria-label={`${REGIME[r.regime]} ${fyLabel(r.fyStart)}`} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
                <div>
                  <p className="font-medium">
                    {fyLabel(r.fyStart)} · {REGIME[r.regime]}
                    {r.isDefault ? ' · default' : ''}
                  </p>
                  <p className="text-muted">
                    Standard deduction {inr(r.standardDeduction)} · slabs{' '}
                    {r.slabs.map((s) => `${s.percent}% ${s.upTo === null ? 'above' : `to ${inr(s.upTo)}`}`).join(', ')}
                    {r.rebateIncome ? ` · rebate up to ${inr(r.rebateMax ?? 0)} on income to ${inr(r.rebateIncome)}${r.marginalRelief ? ' with marginal relief' : ''}` : ''} · cess {r.cessPercent}%
                    {r.deductions.length ? ` · deductions ${r.deductions.map((d) => d.code).join(', ')}` : ''}
                  </p>
                </div>
                <button type="button" className="text-brand underline" aria-label={`Edit ${REGIME[r.regime]} ${fyLabel(r.fyStart)}`} onClick={() => setEdit(r)}>
                  Edit
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {institutionId && years.length ? (
        <section aria-label="Declarations" className="rounded-lg border border-line bg-white p-4 text-sm">
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <h2 className="font-semibold text-navy">Declarations</h2>
            <select aria-label="Year" className="rounded border border-line px-2 py-1" value={fy} onChange={(e) => setYear(e.target.value)}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {fyLabel(y)}
                </option>
              ))}
            </select>
          </div>
          <table aria-label="Staff declarations" className="w-full">
            <tbody className="divide-y divide-line">
              {declared.data?.data.map((d) => (
                <tr key={d.staffId}>
                  <td className="py-2">
                    {d.name} <span className="text-muted">· {d.employeeCode}</span>
                  </td>
                  <td className="py-2">{d.regime ? REGIME[d.regime] : <span className="text-muted">Not declared (default regime)</span>}</td>
                  <td className="py-2 text-muted">{d.items?.map((i) => `${i.code} ${inr(i.amount)}`).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      <FormDialog
        open={!!edit}
        wide
        title={cur ? `${REGIME[cur.regime]} ${fyLabel(cur.fyStart)}` : 'New tax rules'}
        intro={
          <p className="mb-3 text-sm text-muted">
            Slabs: one per line, the upper limit then the percentage, and the last line “above” then its percentage. Deductions (where the regime allows them): one per line as code | what it is |
            limit.
          </p>
        }
        initial={
          cur
            ? {
                isDefault: String(cur.isDefault),
                standardDeduction: String(cur.standardDeduction),
                slabs: slabText(cur.slabs),
                rebateIncome: String(cur.rebateIncome ?? ''),
                rebateMax: String(cur.rebateMax ?? ''),
                marginalRelief: String(cur.marginalRelief),
                cessPercent: String(cur.cessPercent),
                deductions: deductionText(cur.deductions),
              }
            : { regime: 'new', isDefault: 'false', marginalRelief: 'false' }
        }
        fields={[
          ...(cur
            ? []
            : [
                { name: 'fyStart', label: 'Year starts on', type: 'date' as const, required: true },
                { name: 'regime', label: 'Regime', type: 'select' as const, required: true, options: [{ value: 'new', label: 'New regime' }, { value: 'old', label: 'Old regime' }] },
              ]),
          { name: 'isDefault', label: 'Applies to staff who do not choose', type: 'checkbox' },
          { name: 'standardDeduction', label: 'Standard deduction (₹)', type: 'number', required: true },
          { name: 'slabs', label: 'Slabs', type: 'textarea', required: true },
          { name: 'rebateIncome', label: 'Rebate applies to taxable income up to (₹)', type: 'number' },
          { name: 'rebateMax', label: 'Rebate at most (₹)', type: 'number' },
          { name: 'marginalRelief', label: 'Marginal relief just above the rebate limit', type: 'checkbox' },
          { name: 'cessPercent', label: 'Cess (%)', type: 'number', required: true },
          { name: 'deductions', label: 'Deductions staff may claim', type: 'textarea' },
        ]}
        submit={(x) => {
          const body = {
            isDefault: x.isDefault === 'true',
            standardDeduction: num(x.standardDeduction) ?? 0,
            slabs: parseSlabs(x.slabs ?? ''),
            rebateIncome: num(x.rebateIncome ?? ''),
            rebateMax: num(x.rebateMax ?? ''),
            marginalRelief: x.marginalRelief === 'true',
            cessPercent: num(x.cessPercent) ?? 0,
            deductions: parseDeductions(x.deductions ?? ''),
          };
          return cur ? api('PATCH', `/payroll/tax-rules/${cur.id}`, { ifMatch: cur.version, body }) : post('/payroll/tax-rules', { institutionId, fyStart: x.fyStart, regime: x.regime, ...body });
        }}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          rules.reload();
          declared.reload();
        }}
      />
    </div>
  );
}
