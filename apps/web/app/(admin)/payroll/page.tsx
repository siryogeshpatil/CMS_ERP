'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { InstitutionPicker, useInstitution } from '@/components/privacy';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';

interface Component {
  id: string;
  version: number;
  code: string;
  name: string;
  kind: 'earning' | 'deduction';
  calc: 'fixed' | 'percent';
  percent: number | null;
  baseCodes: string[];
  cap: number | null;
  prorate: boolean;
  seq: number;
  active: boolean;
}
interface StaffStructure {
  staffId: string;
  name: string;
  employeeCode: string;
  designation: string;
  departmentName: string | null;
  status: string;
  structureId: string | null;
  effectiveFrom: string | null;
  fixedEarnings: number;
}
interface Run {
  id: string;
  month: string;
  status: 'draft' | 'finalised' | 'cancelled';
  payslips: number;
  net: number;
  finalisedAt: string | null;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const how = (c: Component) => (c.calc === 'fixed' ? `Fixed amount${c.prorate ? ', reduced for loss of pay' : ''}` : `${c.percent}% of ${c.baseCodes.join(' + ')}${c.cap ? `, at most ${inr(c.cap)}` : ''}`);

function StructureDialog({ s, components, onClose, onDone }: { s: StaffStructure; components: Component[]; onClose: () => void; onDone: () => void }) {
  const active = components.filter((c) => c.active);
  const [from, setFrom] = useState('');
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const lines = active
        .filter((c) => (c.calc === 'fixed' ? v[c.id] !== undefined && v[c.id] !== '' : v[c.id] === 'on'))
        .map((c) => ({ componentId: c.id, amount: c.calc === 'fixed' ? Number(v[c.id]) : null }));
      await post(`/payroll/staff/${s.staffId}/structures`, { effectiveFrom: from, lines });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open title={`Salary structure: ${s.name}`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3 text-sm">
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-muted">A new structure applies from its date. If that date falls in a month already paid, the next payroll pays the arrears for those months, or, for a structure that lowers pay, recovers what was overpaid (in any month only down to a net pay of nothing, carrying the rest to the next payroll); finalised payroll itself is not changed. Leave out what does not apply.</p>
        <Field label="Applies from" required>
          {(id) => <Input id={id} type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />}
        </Field>
        {active.map((c) =>
          c.calc === 'fixed' ? (
            <Field key={c.id} label={`${c.name} (₹ a month)`}>
              {(id) => <Input id={id} type="number" min={0} step="0.01" value={v[c.id] ?? ''} onChange={(e) => setV({ ...v, [c.id]: e.target.value })} />}
            </Field>
          ) : (
            <label key={c.id} className="flex items-center gap-2">
              <input type="checkbox" checked={v[c.id] === 'on'} onChange={(e) => setV({ ...v, [c.id]: e.target.checked ? 'on' : '' })} />
              {c.name} ({how(c)})
            </label>
          ),
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save structure
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function PayrollPage() {
  const router = useRouter();
  const [chosen, setChosen] = useState('');
  const { list, institutionId } = useInstitution(chosen);
  const q = institutionId ? `?institutionId=${institutionId}` : null;
  const comps = useResource<{ data: Component[] }>(q && `/payroll/components${q}`);
  const structs = useResource<{ data: StaffStructure[] }>(q && `/payroll/structures${q}`);
  const runs = useResource<{ data: Run[] }>(q && `/payroll/runs${q}`);
  const [adding, setAdding] = useState<Component | 'new' | null>(null);
  const [structure, setStructure] = useState<StaffStructure | null>(null);
  const [month, setMonth] = useState('');
  const [error, setError] = useState<string | null>(null);
  const prepare = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await post<{ id: string }>('/payroll/runs', { institutionId, month });
      router.push(`/payroll/runs/${r.id}`);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const fields = [
    { name: 'code', label: 'Code', required: true, hint: 'Short, such as BASIC or PF.' },
    { name: 'name', label: 'Name', required: true },
    { name: 'kind', label: 'Earning or deduction', type: 'select' as const, required: true, options: [{ value: 'earning', label: 'Earning' }, { value: 'deduction', label: 'Deduction' }] },
    { name: 'calc', label: 'Worked out as', type: 'select' as const, required: true, options: [{ value: 'fixed', label: 'A fixed amount in each structure' }, { value: 'percent', label: 'A percentage of earnings' }] },
    { name: 'percent', label: 'Percentage', type: 'number' as const, when: (x: Record<string, string>) => x.calc === 'percent' },
    { name: 'baseCodes', label: 'Of earnings (codes, comma separated)', when: (x: Record<string, string>) => x.calc === 'percent', hint: 'For example BASIC, or BASIC, DA.' },
    { name: 'cap', label: 'At most (₹)', type: 'number' as const, when: (x: Record<string, string>) => x.calc === 'percent' },
    { name: 'prorate', label: 'Reduce for loss-of-pay days', type: 'checkbox' as const, when: (x: Record<string, string>) => x.calc !== 'percent' },
    { name: 'seq', label: 'Order on the payslip', type: 'number' as const },
    { name: 'active', label: 'In use', type: 'checkbox' as const, when: () => adding !== 'new' },
  ];
  const cur = adding && adding !== 'new' ? adding : null;
  return (
    <div className="space-y-4">
      <PageHeader title="Payroll" description="Your college's own salary components, each staff member's structure, and monthly payroll worked out from them and from staff attendance (absences and half days are loss of pay)." />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="w-full max-w-md">
          <InstitutionPicker list={list} value={institutionId} onChange={setChosen} />
        </div>
        <span className="flex gap-4 text-sm">
          <Link href="/payroll/statutory" className="text-brand underline">
            PF, ESI, tax and bank details
          </Link>
          <Link href="/payroll/tax" className="text-brand underline">
            Income tax rules
          </Link>
        </span>
      </div>
      {comps.error ? <Alert>{errorText(comps.error)}</Alert> : null}
      {institutionId && comps.data ? (
        <>
          <section aria-label="Salary components" className="rounded-lg border border-line bg-white">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h2 className="font-semibold text-navy">Salary components</h2>
              <Button variant="secondary" onClick={() => setAdding('new')}>
                New component
              </Button>
            </div>
            {!comps.data.data.length ? (
              <p className="p-4 text-sm text-muted">None yet. Add your earnings (such as basic pay and allowances) and deductions (such as provident fund and professional tax) with your own rates.</p>
            ) : (
              <table aria-label="Salary components" className="w-full text-sm">
                <tbody>
                  {comps.data.data.map((c) => (
                    <tr key={c.id} aria-label={c.name} className="border-t border-line first:border-t-0">
                      <td className="px-4 py-2 font-medium">{c.code}</td>
                      <td className="px-4 py-2">{c.name}</td>
                      <td className="px-4 py-2">{c.kind === 'earning' ? 'Earning' : 'Deduction'}</td>
                      <td className="px-4 py-2">{how(c)}</td>
                      <td className="px-4 py-2">{c.active ? null : <Badge>Not in use</Badge>}</td>
                      <td className="px-4 py-2 text-right">
                        <Button variant="secondary" onClick={() => setAdding(c)}>
                          Edit
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section aria-label="Salary structures" className="rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Salary structures</h2>
            <table aria-label="Salary structures" className="w-full text-sm">
              <tbody>
                {(structs.data?.data ?? []).map((s) => (
                  <tr key={s.staffId} aria-label={s.name} className="border-t border-line first:border-t-0">
                    <td className="px-4 py-2">
                      {s.name} <span className="text-muted">· {s.employeeCode}</span>
                    </td>
                    <td className="px-4 py-2 text-muted">{s.departmentName ?? s.designation}</td>
                    <td className="px-4 py-2">{s.structureId ? `From ${s.effectiveFrom}: fixed earnings ${inr(s.fixedEarnings)} a month` : 'No structure yet'}</td>
                    <td className="px-4 py-2 text-right">
                      {s.status === 'active' ? (
                        <Button variant="secondary" disabled={!comps.data!.data.length} onClick={() => setStructure(s)}>
                          {s.structureId ? 'Revise' : 'Set structure'}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section aria-label="Monthly payroll" className="rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Monthly payroll</h2>
            <form onSubmit={prepare} aria-label="Prepare payroll" className="flex flex-wrap items-end gap-3 p-4">
              <div className="w-44">
                <Field label="Month" required>
                  {(id) => <Input id={id} type="month" required value={month} onChange={(e) => setMonth(e.target.value)} />}
                </Field>
              </div>
              <Button type="submit">Prepare payroll</Button>
              {error ? <Alert>{error}</Alert> : null}
            </form>
            {runs.data?.data.length ? (
              <table aria-label="Payroll runs" className="w-full text-sm">
                <tbody>
                  {runs.data.data.map((r) => (
                    <tr key={r.id} className="border-t border-line">
                      <td className="px-4 py-2">
                        <Link className="font-medium text-brand hover:underline" href={`/payroll/runs/${r.id}`}>
                          {r.month}
                        </Link>
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone={r.status === 'finalised' ? 'good' : r.status === 'draft' ? 'warn' : 'neutral'}>{r.status === 'finalised' ? 'Finalised' : r.status === 'draft' ? 'Draft' : 'Cancelled'}</Badge>
                      </td>
                      <td className="px-4 py-2">{r.payslips} payslips</td>
                      <td className="px-4 py-2">Net {inr(r.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
        </>
      ) : null}
      <FormDialog
        open={adding !== null}
        title={cur ? `Edit ${cur.name}` : 'New salary component'}
        fields={fields}
        initial={
          cur
            ? { code: cur.code, name: cur.name, kind: cur.kind, calc: cur.calc, percent: cur.percent ? String(cur.percent) : '', baseCodes: cur.baseCodes.join(', '), cap: cur.cap ? String(cur.cap) : '', prorate: cur.prorate ? 'true' : '', seq: String(cur.seq), active: cur.active ? 'true' : '' }
            : { kind: 'earning', calc: 'fixed', prorate: 'true', seq: '0' }
        }
        submit={(x) => {
          const pct = x.calc === 'percent';
          const body = {
            code: x.code,
            name: x.name,
            kind: x.kind,
            calc: x.calc,
            percent: pct && x.percent ? Number(x.percent) : null,
            baseCodes: pct ? x.baseCodes.split(',').map((s) => s.trim()).filter(Boolean) : [],
            cap: pct && x.cap ? Number(x.cap) : null,
            prorate: pct ? true : x.prorate === 'true',
            seq: Number(x.seq || 0),
          };
          return cur ? api('PATCH', `/payroll/components/${cur.id}`, { ifMatch: cur.version, body: { ...body, active: x.active === 'true' } }) : post('/payroll/components', { institutionId, ...body });
        }}
        onClose={() => setAdding(null)}
        onDone={() => {
          setAdding(null);
          comps.reload();
        }}
      />
      {structure && comps.data ? (
        <StructureDialog
          s={structure}
          components={comps.data.data}
          onClose={() => setStructure(null)}
          onDone={() => {
            setStructure(null);
            structs.reload();
          }}
        />
      ) : null}
    </div>
  );
}
