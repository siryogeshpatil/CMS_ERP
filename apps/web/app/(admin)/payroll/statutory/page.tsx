'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { InstitutionPicker, useInstitution } from '@/components/privacy';
import { Alert, Button, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';

interface Statutory {
  version: number;
  pfEstablishmentCode: string | null;
  pfWageCodes: string[];
  pfEmployeeCode: string | null;
  pfEmployerPercent: number | null;
  epsPercent: number | null;
  pfWageCeiling: number | null;
  pfEmployerOnCeiling: boolean;
  esiEmployerCode: string | null;
  esiWageCodes: string[];
  esiEmployeeCode: string | null;
  tan: string | null;
  tdsCode: string | null;
  components: { code: string; name: string; kind: 'earning' | 'deduction' }[];
}
interface Account {
  staffId: string;
  name: string;
  employeeCode: string;
  designation: string;
  version: number;
  uan: string | null;
  esiIp: string | null;
  pan: string | null;
  accountHolder: string | null;
  accountLast4: string | null;
  ifsc: string | null;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const num = (v: string) => (v.trim() ? Number(v) : null);

function Codes({ label, all, value, onChange }: { label: string; all: Statutory['components']; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="text-sm">
      <legend className="mb-1 font-medium">{label}</legend>
      <div className="flex flex-wrap gap-3">
        {all
          .filter((c) => c.kind === 'earning')
          .map((c) => (
            <label key={c.code} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={value.some((x) => x.toLowerCase() === c.code.toLowerCase())}
                onChange={(e) => onChange(e.target.checked ? [...value, c.code] : value.filter((x) => x.toLowerCase() !== c.code.toLowerCase()))}
              />
              {c.name}
            </label>
          ))}
      </div>
    </fieldset>
  );
}

function Deduction({ label, all, value, onChange }: { label: string; all: Statutory['components']; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label}>
      {(id) => (
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">None</option>
          {all
            .filter((c) => c.kind === 'deduction')
            .map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
        </Select>
      )}
    </Field>
  );
}

function StatutoryForm({ institutionId, s }: { institutionId: string; s: Statutory }) {
  // Kept here, so saving does not reload the form and lose its message.
  const [version, setVersion] = useState(s.version);
  const init = () => ({
    pfEstablishmentCode: str(s.pfEstablishmentCode),
    pfWageCodes: s.pfWageCodes,
    pfEmployeeCode: str(s.pfEmployeeCode),
    pfEmployerPercent: str(s.pfEmployerPercent),
    epsPercent: str(s.epsPercent),
    pfWageCeiling: str(s.pfWageCeiling),
    pfEmployerOnCeiling: s.pfEmployerOnCeiling,
    esiEmployerCode: str(s.esiEmployerCode),
    esiWageCodes: s.esiWageCodes,
    esiEmployeeCode: str(s.esiEmployeeCode),
    tan: str(s.tan),
    tdsCode: str(s.tdsCode),
  });
  const [v, setV] = useState(init);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const set = (p: Partial<ReturnType<typeof init>>) => setV({ ...v, ...p });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const saved = await api<{ version: number }>('PUT', '/payroll/statutory', {
        ifMatch: version,
        body: {
          institutionId,
          pfEstablishmentCode: v.pfEstablishmentCode.trim() || null,
          pfWageCodes: v.pfWageCodes,
          pfEmployeeCode: v.pfEmployeeCode || null,
          pfEmployerPercent: num(v.pfEmployerPercent),
          epsPercent: num(v.epsPercent),
          pfWageCeiling: num(v.pfWageCeiling),
          pfEmployerOnCeiling: v.pfEmployerOnCeiling,
          esiEmployerCode: v.esiEmployerCode.trim() || null,
          esiWageCodes: v.esiWageCodes,
          esiEmployeeCode: v.esiEmployeeCode || null,
          tan: v.tan.trim() || null,
          tdsCode: v.tdsCode || null,
        },
      });
      setVersion(saved.version);
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const input = (key: 'pfEstablishmentCode' | 'pfEmployerPercent' | 'epsPercent' | 'pfWageCeiling' | 'esiEmployerCode' | 'tan', label: string, hint?: string, numeric = false) => (
    <Field label={label} hint={hint}>
      {(id, h) => <Input id={id} aria-describedby={h} inputMode={numeric ? 'decimal' : undefined} value={v[key]} onChange={(e) => set({ [key]: e.target.value })} />}
    </Field>
  );
  return (
    <form aria-label="College details" onSubmit={save} className="space-y-4 rounded-lg border border-line bg-white p-4">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <fieldset className="grid gap-4 md:grid-cols-3">
        <legend className="mb-2 font-semibold text-navy">Provident fund</legend>
        {input('pfEstablishmentCode', 'PF establishment code')}
        <Deduction label="Employee's PF is the deduction" all={s.components} value={v.pfEmployeeCode} onChange={(x) => set({ pfEmployeeCode: x })} />
        <div className="md:col-span-3">
          <Codes label="PF wages are made up of" all={s.components} value={v.pfWageCodes} onChange={(x) => set({ pfWageCodes: x })} />
        </div>
        {input('pfEmployerPercent', "Employer's share (% of PF wages)", 'As the law sets it for your college', true)}
        {input('epsPercent', 'Of which pension (EPS) (%)', undefined, true)}
        {input('pfWageCeiling', 'Wage ceiling for pension (₹)', undefined, true)}
        <label className="flex items-center gap-2 text-sm md:col-span-3">
          <input type="checkbox" checked={v.pfEmployerOnCeiling} onChange={(e) => set({ pfEmployerOnCeiling: e.target.checked })} />
          The employer's share is paid on wages up to the ceiling only
        </label>
      </fieldset>
      <fieldset className="grid gap-4 md:grid-cols-3">
        <legend className="mb-2 font-semibold text-navy">Employees' State Insurance</legend>
        {input('esiEmployerCode', 'ESI employer code', '17 digits')}
        <Deduction label="Employee's ESI is the deduction" all={s.components} value={v.esiEmployeeCode} onChange={(x) => set({ esiEmployeeCode: x })} />
        <div className="md:col-span-3">
          <Codes label="ESI wages are made up of" all={s.components} value={v.esiWageCodes} onChange={(x) => set({ esiWageCodes: x })} />
        </div>
      </fieldset>
      <fieldset className="grid gap-4 md:grid-cols-3">
        <legend className="mb-2 font-semibold text-navy">Income tax</legend>
        {input('tan', 'TAN')}
        <Deduction label="Income tax is the deduction" all={s.components} value={v.tdsCode} onChange={(x) => set({ tdsCode: x })} />
      </fieldset>
      <Button type="submit" busy={busy}>
        Save college details
      </Button>
    </form>
  );
}

export default function PayrollStatutoryPage() {
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const s = useResource<Statutory>(institutionId ? `/payroll/statutory?institutionId=${institutionId}` : null);
  const accounts = useResource<{ data: Account[] }>(institutionId ? `/payroll/staff-accounts?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<Account | null>(null);
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/payroll" className="text-brand hover:underline">
          Payroll
        </Link>
      </p>
      <PageHeader
        title="PF, ESI, tax and bank details"
        description="What the PF, ESI and TDS files and the bank salary file need. Say which of your own components count, and enter the rates that apply to your college; nothing is assumed."
      />
      <div className="max-w-md">
        <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
      </div>
      {s.error ? <Alert>{errorText(s.error)}</Alert> : null}
      {institutionId && s.data ? <StatutoryForm key={institutionId} institutionId={institutionId} s={s.data} /> : null}
      {institutionId && accounts.data ? (
        <section aria-label="Staff numbers and bank accounts" className="rounded-lg border border-line bg-white">
          <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Staff numbers and bank accounts</h2>
          <p className="px-4 pt-3 text-sm text-muted">Bank account numbers are stored encrypted and only the last four digits are shown. They appear in full only in the bank file.</p>
          <div className="overflow-x-auto">
            <table aria-label="Staff accounts" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  {['Staff', 'UAN', 'ESI number', 'PAN', 'Bank account', ''].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {accounts.data.data.map((a) => (
                  <tr key={a.staffId}>
                    <td className="px-3 py-2">
                      {a.name}
                      <span className="block text-xs text-muted">{a.employeeCode}</span>
                    </td>
                    <td className="px-3 py-2">{a.uan ?? '—'}</td>
                    <td className="px-3 py-2">{a.esiIp ?? '—'}</td>
                    <td className="px-3 py-2">{a.pan ?? '—'}</td>
                    <td className="px-3 py-2">{a.accountLast4 ? `${a.accountHolder} · ending ${a.accountLast4} · ${a.ifsc}` : '—'}</td>
                    <td className="px-3 py-2">
                      <button type="button" className="text-brand underline" aria-label={`Edit details for ${a.name}`} onClick={() => setEdit(a)}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <FormDialog
        open={!!edit}
        title={`Details for ${edit?.name ?? ''}`}
        intro={edit?.pan ? <p className="mb-3 text-sm text-muted">PAN on file: {edit.pan}. Leave the PAN empty to keep it.</p> : null}
        initial={{ uan: edit?.uan ?? '', esiIp: edit?.esiIp ?? '', pan: '', changeBank: edit?.accountLast4 ? 'false' : 'true', holder: edit?.accountHolder ?? edit?.name ?? '', ifsc: edit?.ifsc ?? '' }}
        fields={[
          { name: 'uan', label: 'UAN', hint: '12 digits' },
          { name: 'esiIp', label: 'ESI insurance number', hint: '10 digits' },
          { name: 'pan', label: 'PAN' },
          ...(edit?.accountLast4 ? [{ name: 'changeBank', label: `Change the bank account (now ending ${edit.accountLast4})`, type: 'checkbox' as const }] : []),
          { name: 'holder', label: 'Account holder', when: (x) => x.changeBank === 'true' },
          { name: 'number', label: 'Account number', when: (x) => x.changeBank === 'true' },
          { name: 'ifsc', label: 'IFSC', when: (x) => x.changeBank === 'true' },
        ]}
        submit={(x) =>
          api('PUT', `/payroll/staff/${edit?.staffId}/account`, {
            ifMatch: edit?.version ?? 0,
            body: {
              uan: x.uan.trim() || null,
              esiIp: x.esiIp.trim() || null,
              ...(x.pan.trim() ? { pan: x.pan.trim() } : edit?.pan ? {} : { pan: null }),
              ...(x.changeBank === 'true' ? { bank: x.number?.trim() ? { holder: x.holder, number: x.number.trim(), ifsc: x.ifsc } : null } : {}),
            },
          })
        }
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          accounts.reload();
        }}
      />
    </div>
  );
}
