'use client';

import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { CATEGORY, MONTHS, WEEKDAYS } from '@/components/hr';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface LeaveType {
  id: string;
  version: number;
  institutionId: string;
  code: string;
  name: string;
  annualQuota: number | null;
  halfDayAllowed: boolean;
  maxDaysAtOnce: number | null;
  minNoticeDays: number;
  forCategory: string | null;
  carryForward: 'none' | 'all' | 'limit';
  carryForwardMax: number | null;
  prorateJoiners: boolean;
  documentAfterDays: number | null;
  active: boolean;
}
interface Settings {
  institutionId: string;
  version: number | null;
  leaveYearStartMonth: number;
  weeklyOff: number[];
  leaveWorkflowId: string | null;
  leaveWorkflowName: string | null;
}

export default function LeaveTypesPage() {
  const { can } = useSession();
  const { institutionId, picker } = useInstitutionChoice();
  const settings = useResource<Settings>(institutionId ? `/hr/settings?institutionId=${institutionId}` : null);
  const types = useResource<{ data: LeaveType[] }>(institutionId ? `/leave-types?institutionId=${institutionId}` : null);
  const [editing, setEditing] = useState<LeaveType | 'new' | null>(null);
  const [saved, setSaved] = useState(false);
  const s = settings.data?.institutionId === institutionId ? settings.data : null;
  return (
    <div>
      <PageHeader
        title="Leave types and rules"
        description="The leave year, weekly off days and each kind of leave with its yearly allowance. Holidays come from the academic calendar."
        actions={can('hrm.staff.manage') && institutionId ? <Button onClick={() => setEditing('new')}>New leave type</Button> : null}
      />
      {picker}
      {settings.error ? <Alert>{errorText(settings.error)}</Alert> : null}
      {s ? <SettingsForm key={s.version ?? 0} s={s} saved={saved} onSaved={() => { setSaved(true); settings.reload(); }} /> : null}
      {!institutionId ? null : types.error ? (
        <Alert>{errorText(types.error)}</Alert>
      ) : !types.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !types.data.data.length ? (
        <EmptyState title="No leave types yet" />
      ) : (
        <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Leave</th>
                <th className="px-4 py-2">Days a year</th>
                <th className="px-4 py-2">Rules</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {types.data.data.map((t) => (
                <tr key={t.id} aria-label={t.name}>
                  <td className="px-4 py-2">
                    <p className="font-medium">
                      {t.name} <span className="text-muted">({t.code})</span> {!t.active ? <Badge>Not in use</Badge> : null}
                    </p>
                  </td>
                  <td className="px-4 py-2">{t.annualQuota ?? 'No limit'}</td>
                  <td className="px-4 py-2 text-muted">
                    {[
                      t.halfDayAllowed ? 'half days allowed' : 'full days only',
                      t.maxDaysAtOnce ? `at most ${t.maxDaysAtOnce} at a time` : null,
                      t.minNoticeDays ? `${t.minNoticeDays} days' notice` : null,
                      t.forCategory ? `${CATEGORY[t.forCategory].toLowerCase()} staff only` : null,
                      t.carryForward === 'all' ? 'unused days carry forward' : t.carryForward === 'limit' ? `up to ${t.carryForwardMax} unused days carry forward` : null,
                      t.prorateJoiners ? 'pro-rated for new joiners' : null,
                      t.documentAfterDays !== null ? `a document for more than ${t.documentAfterDays} ${t.documentAfterDays === 1 ? 'day' : 'days'}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {can('hrm.staff.manage') ? (
                      <Button variant="secondary" onClick={() => setEditing(t)}>
                        Edit
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {institutionId && can('hrm.staff.manage') ? <YearEnd key={institutionId} institutionId={institutionId} rules={types.data?.data.map((t) => `${t.id}:${t.version}`).join() ?? ''} /> : null}
      <TypeDialog
        institutionId={institutionId}
        existing={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          types.reload();
        }}
      />
    </div>
  );
}

function SettingsForm({ s, saved, onSaved }: { s: Settings; saved: boolean; onSaved: () => void }) {
  const { can } = useSession();
  const [month, setMonth] = useState(String(s.leaveYearStartMonth));
  const [off, setOff] = useState<number[]>(s.weeklyOff);
  const [workflow, setWorkflow] = useState(s.leaveWorkflowId ?? '');
  const workflows = useResource<{ data: { id: string; name: string; active: boolean }[] }>(can('wfl.workflow.manage') ? `/workflows?institutionId=${s.institutionId}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/hr/settings', { body: { institutionId: s.institutionId, leaveYearStartMonth: Number(month), weeklyOff: off, leaveWorkflowId: workflow || null }, ifMatch: s.version ?? undefined });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Leave year and weekly off" className="max-w-3xl space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      {error ? <Alert>{error}</Alert> : saved ? <Alert tone="success">Saved</Alert> : null}
      <div className="max-w-xs">
        <Field label="Leave year starts in">
          {(id) => (
            <Select id={id} value={month} onChange={(e) => setMonth(e.target.value)}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 font-medium">Weekly off</legend>
        <div className="flex flex-wrap gap-3">
          {WEEKDAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1">
              <input type="checkbox" checked={off.includes(i + 1)} onChange={(e) => setOff(e.target.checked ? [...off, i + 1] : off.filter((x) => x !== i + 1))} />
              {d}
            </label>
          ))}
        </div>
      </fieldset>
      {!can('wfl.workflow.manage') ? (
        <p>Approval workflow for leave: {s.leaveWorkflowName ?? 'none; approvers decide leave directly'}.</p>
      ) : (
      <div className="max-w-md">
        <Field label="Approval workflow for leave" hint="Each request then goes through the workflow's steps in Approvals. With none, approvers decide leave here.">
          {(id) => (
            <Select id={id} value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
              <option value="">None: decide leave directly</option>
              {(workflows.data?.data ?? [])
                .filter((x) => x.active || x.id === workflow)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      </div>
      )}
      {can('hrm.staff.manage') ? (
        <Button type="submit" busy={busy}>
          Save
        </Button>
      ) : null}
    </form>
  );
}

function TypeDialog({ institutionId, existing, open, onClose, onDone }: { institutionId: string; existing: LeaveType | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const blank = {
    code: '', name: '', annualQuota: '', halfDayAllowed: true, maxDaysAtOnce: '', minNoticeDays: '0', forCategory: '', active: true,
    carryForward: 'none' as LeaveType['carryForward'], carryForwardMax: '', prorateJoiners: false, documentAfterDays: '',
  };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(
        existing
          ? {
              code: existing.code, name: existing.name, annualQuota: existing.annualQuota === null ? '' : String(existing.annualQuota), halfDayAllowed: existing.halfDayAllowed,
              maxDaysAtOnce: existing.maxDaysAtOnce === null ? '' : String(existing.maxDaysAtOnce), minNoticeDays: String(existing.minNoticeDays),
              forCategory: existing.forCategory ?? '', active: existing.active, carryForward: existing.carryForward,
              carryForwardMax: existing.carryForwardMax === null ? '' : String(existing.carryForwardMax), prorateJoiners: existing.prorateJoiners,
              documentAfterDays: existing.documentAfterDays === null ? '' : String(existing.documentAfterDays),
            }
          : blank,
      );
    }
  }
  const n = (s: string) => (s.trim() === '' ? null : Number(s));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      name: v.name.trim(), annualQuota: n(v.annualQuota), halfDayAllowed: v.halfDayAllowed, maxDaysAtOnce: n(v.maxDaysAtOnce), minNoticeDays: Number(v.minNoticeDays || 0),
      forCategory: v.forCategory || null,
      carryForward: v.carryForward, carryForwardMax: v.carryForward === 'limit' ? n(v.carryForwardMax) : null, prorateJoiners: v.prorateJoiners,
      documentAfterDays: n(v.documentAfterDays),
    };
    try {
      if (existing) await api('PATCH', `/leave-types/${existing.id}`, { body: { ...body, active: v.active }, ifMatch: existing.version });
      else await post('/leave-types', { institutionId, code: v.code.trim(), ...body });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: 'code' | 'name' | 'annualQuota' | 'maxDaysAtOnce' | 'minNoticeDays' | 'carryForwardMax' | 'documentAfterDays', label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} required={props.required} hint={hint}>
      {(id) => <Input id={id} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New leave type'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          {text('code', 'Code', { required: true, maxLength: 16, disabled: !!existing, placeholder: 'CL' })}
          {text('name', 'Name', { required: true, minLength: 2, maxLength: 80, placeholder: 'Casual leave' })}
          {text('annualQuota', 'Days a year', { type: 'number', min: 0, max: 365, step: '0.5' }, 'Empty for no limit, such as duty leave')}
          {text('maxDaysAtOnce', 'Most days at a time', { type: 'number', min: 0.5, max: 365, step: '0.5' })}
          {text('minNoticeDays', "Days' notice", { type: 'number', min: 0, max: 90 })}
          {text('documentAfterDays', 'Document needed for more than (days)', { type: 'number', min: 0, max: 365, step: '0.5' }, 'Such as a medical certificate. Empty if none is needed.')}
          <Field label="At the year end">
            {(id) => (
              <Select id={id} value={v.carryForward} onChange={(e) => setV({ ...v, carryForward: e.target.value as LeaveType['carryForward'] })}>
                <option value="none">Unused days lapse</option>
                <option value="all">All unused days carry forward</option>
                <option value="limit">Unused days carry forward up to a limit</option>
              </Select>
            )}
          </Field>
          {v.carryForward === 'limit' ? text('carryForwardMax', 'Most days carried forward', { type: 'number', min: 0.5, max: 365, step: '0.5', required: true }) : null}
          <Field label="For">
            {(id) => (
              <Select id={id} value={v.forCategory} onChange={(e) => setV({ ...v, forCategory: e.target.value })}>
                <option value="">All staff</option>
                <option value="teaching">Teaching staff</option>
                <option value="non_teaching">Non-teaching staff</option>
              </Select>
            )}
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.halfDayAllowed} onChange={(e) => setV({ ...v, halfDayAllowed: e.target.checked })} />
          Half days allowed
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.prorateJoiners} onChange={(e) => setV({ ...v, prorateJoiners: e.target.checked })} />
          Staff who join during the year get a share for the whole months left
        </label>
        {existing ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            In use
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface YearEndView {
  leaveYear: number;
  endsOn: string;
  ended: boolean;
  closed: { closedAt: string; closedBy: string | null; entries: number; days: number } | null;
  data: { staffId: string; name: string; employeeCode: string; code: string; available: number; carry: number }[];
  totalDays: number;
}

/** Previews and closes a leave year, carrying unused leave into the next one. */
function YearEnd({ institutionId, rules }: { institutionId: string; rules: string }) {
  const [year, setYear] = useState(String(new Date().getFullYear() - 1));
  const valid = /^\d{4}$/.test(year);
  const r = useResource<YearEndView>(valid ? `/leave-year-end?institutionId=${institutionId}&leaveYear=${year}` : null);
  // A changed leave type changes what carries forward.
  const { reload } = r;
  useEffect(() => {
    if (rules) reload();
  }, [rules, reload]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const close = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await post<{ entries: number }>('/leave-year-end', { institutionId, leaveYear: Number(year) });
      setMsg({ tone: 'success', text: `Closed. ${res.entries} carry-forward ${res.entries === 1 ? 'entry was' : 'entries were'} added to the next year.` });
      r.reload();
    } catch (err) {
      setMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const d = r.data;
  return (
    <section aria-label="Year end" className="mt-6 rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-1 text-base font-semibold text-navy">Year end</h2>
      <p className="mb-3 text-muted">Once a leave year has ended, carry unused leave into the next year as each leave type allows. A year is closed once.</p>
      <div className="mb-3 max-w-[10rem]">
        <Field label="Leave year">{(id) => <Input id={id} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.trim())} />}</Field>
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {d ? (
        <>
          <p className="mb-2">
            The {d.leaveYear} leave year {d.ended ? 'ended' : 'ends'} on {d.endsOn}.{' '}
            {d.closed
              ? `Closed ${new Date(d.closed.closedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}${d.closed.closedBy ? ` by ${d.closed.closedBy}` : ''}: ${d.closed.entries} entries, ${d.closed.days} days.`
              : `${d.totalDays} days would carry forward.`}
          </p>
          {!d.closed && d.data.length ? (
            <table aria-label="Carry forward" className="mb-3 w-full">
              <thead className="text-left text-muted">
                <tr>
                  <th className="py-1">Staff</th>
                  <th className="py-1">Leave</th>
                  <th className="py-1">Unused</th>
                  <th className="py-1">Carries forward</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.data.map((x) => (
                  <tr key={`${x.staffId}-${x.code}`}>
                    <td className="py-1">
                      {x.name} <span className="text-muted">· {x.employeeCode}</span>
                    </td>
                    <td className="py-1">{x.code}</td>
                    <td className="py-1">{x.available}</td>
                    <td className="py-1 font-medium">{x.carry}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {!d.closed && d.ended ? (
            <Button busy={busy} onClick={close}>
              Close {d.leaveYear} and carry leave forward
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
