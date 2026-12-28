'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import type { Step } from '@/components/requests';
import { Alert, Badge, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

interface Workflow {
  id: string;
  version: number;
  name: string;
  description: string;
  active: boolean;
  steps: Step[];
  requestTypes: number;
  openRequests: number;
}
type Draft = {
  name: string;
  roleId: string;
  scope: 'department' | 'institution';
  slaHours: string;
  minAmount: string;
  escalateRoleId: string;
  minDays: string;
  leaveTypeIds: string[];
  categoryIds: string[];
  programmeIds: string[];
  studyYears: number[];
};
const blank = (): Draft => ({
  name: '', roleId: '', scope: 'institution', slaHours: '48', minAmount: '', escalateRoleId: '', minDays: '', leaveTypeIds: [], categoryIds: [], programmeIds: [], studyYears: [],
});
const YEARS = [1, 2, 3, 4, 5, 6];
const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
const yearsText = (ys: number[]) => `${ys.map(ordinal).join(', ')} year`;
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export default function WorkflowsPage() {
  const institutions = useResource<Page<{ id: string; name: string }>>('/institutions?limit=200');
  const insts = institutions.data?.data ?? [];
  const [picked, setPicked] = useState('');
  const institutionId = picked || (insts.length === 1 ? insts[0].id : '');
  const list = useResource<{ data: Workflow[] }>(institutionId ? `/workflows?institutionId=${institutionId}` : null);
  const roles = useResource<{ data: { id: string; name: string }[] }>(institutionId ? `/workflows/roles?institutionId=${institutionId}` : null);
  const [edit, setEdit] = useState<Workflow | 'new' | null>(null);
  const categories = useResource<Page<{ id: string; code: string; name: string }>>(institutionId ? '/reservation-categories?status=active&limit=200' : null);
  const leaveTypes = useResource<{ data: { id: string; name: string; active: boolean }[] }>(institutionId ? `/leave-types?institutionId=${institutionId}` : null);
  const programmes = useResource<Page<{ id: string; code: string; name: string }>>(institutionId ? `/programmes?institutionId=${institutionId}&limit=200` : null);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Approval workflows"
        description="The steps a request goes through. Each step is decided by whoever holds a role, in the requester's department or across the institution, within a deadline."
        actions={institutionId ? <Button onClick={() => setEdit('new')}>New workflow</Button> : null}
      />
      <div className="mb-4 max-w-md">
        <Field label="Institution">
          {(id) => (
            <Select id={id} value={institutionId} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Select…</option>
              {insts.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
      {list.data ? (
        <ul className="space-y-3">
          {list.data.data.map((w) => (
            <li key={w.id} aria-label={w.name} className="rounded-lg border border-line bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-navy">
                    {w.name} {w.active ? null : <Badge>Inactive</Badge>}
                  </h2>
                  {w.description ? <p className="text-sm text-muted">{w.description}</p> : null}
                  <p className="text-xs text-muted">
                    Used by {w.requestTypes} request type{w.requestTypes === 1 ? '' : 's'} · {w.openRequests} open request{w.openRequests === 1 ? '' : 's'}
                  </p>
                </div>
                <button type="button" className="text-sm text-brand underline" onClick={() => setEdit(w)}>
                  Edit
                </button>
              </div>
              <ol className="mt-2 list-decimal pl-5 text-sm">
                {w.steps.map((s) => (
                  <li key={s.seq}>
                    {s.name}: {s.roleName}, {s.scope === 'department' ? "requester's department" : 'whole institution'}, within {s.slaHours} hours
                    {s.minAmount ? `, only from ${rupees(s.minAmount)}` : ''}
                    {s.minDays ? `, only for leave of ${days(s.minDays)} or more` : ''}
                    {s.leaveTypeNames?.length ? `, only for ${s.leaveTypeNames.join(', ')}` : ''}
                    {s.categoryNames?.length ? `, only for students in ${s.categoryNames.join(', ')}` : ''}
                    {s.programmeNames?.length ? `, only for ${s.programmeNames.join(', ')} students` : ''}
                    {s.studyYears?.length ? `, only in the ${yearsText(s.studyYears)}` : ''}
                    {s.escalateRoleName ? `; if overdue, also ${s.escalateRoleName}` : ''}
                  </li>
                ))}
              </ol>
            </li>
          ))}
          {!list.data.data.length ? <p className="text-sm text-muted">No workflows yet.</p> : null}
        </ul>
      ) : !institutionId ? (
        <p className="text-sm text-muted">Choose an institution.</p>
      ) : null}
      <WorkflowDialog
        open={edit !== null}
        institutionId={institutionId}
        current={edit === 'new' ? null : edit}
        roles={roles.data?.data ?? []}
        leaveTypes={leaveTypes.data?.data ?? []}
        categories={categories.data?.data ?? []}
        programmes={programmes.data?.data ?? []}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          list.reload();
        }}
      />
    </div>
  );
}

function WorkflowDialog({
  open,
  institutionId,
  current,
  roles,
  leaveTypes,
  categories,
  programmes,
  onClose,
  onDone,
}: {
  open: boolean;
  institutionId: string;
  current: Workflow | null;
  roles: { id: string; name: string }[];
  leaveTypes: { id: string; name: string; active: boolean }[];
  categories: { id: string; code: string; name: string }[];
  programmes: { id: string; code: string; name: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ name: '', description: '', active: true });
  const [steps, setSteps] = useState<Draft[]>([blank()]);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (open !== last) {
    setLast(open);
    if (open) {
      setV({ name: current?.name ?? '', description: current?.description ?? '', active: current?.active ?? true });
      setSteps(current ? current.steps.map((s) => ({ name: s.name, roleId: s.roleId, scope: s.scope, slaHours: String(s.slaHours), minAmount: s.minAmount ? String(s.minAmount) : '', escalateRoleId: s.escalateRoleId ?? '', minDays: s.minDays ? String(s.minDays) : '', leaveTypeIds: s.leaveTypeIds ?? [], categoryIds: s.categoryIds ?? [], programmeIds: s.programmeIds ?? [], studyYears: s.studyYears ?? [] })) : [blank()]);
      setError('');
    }
  }
  const setStep = (i: number, patch: Partial<Draft>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setSteps(next);
  };
  const save = async () => {
    setBusy(true);
    setError('');
    const body = { ...v, steps: steps.map((s) => ({ ...s, slaHours: Number(s.slaHours), minAmount: s.minAmount.trim() ? Number(s.minAmount) : null, escalateRoleId: s.escalateRoleId || null, minDays: s.minDays.trim() ? Number(s.minDays) : null, leaveTypeIds: s.leaveTypeIds.length ? s.leaveTypeIds : null, categoryIds: s.categoryIds.length ? s.categoryIds : null, programmeIds: s.programmeIds.length ? s.programmeIds : null, studyYears: s.studyYears.length ? [...s.studyYears].sort((a, b) => a - b) : null })) };
    try {
      if (current) await api('PATCH', `/workflows/${current.id}`, { body, ifMatch: current.version });
      else await post('/workflows', { ...body, institutionId });
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={current ? `Edit ${current.name}` : 'New workflow'} onClose={onClose} wide>
      <div className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {current?.openRequests ? (
          <Alert tone="info">Requests already raised keep the steps they started with; changes apply to new requests.</Alert>
        ) : null}
        <Field label="Name" required>
          {(id) => <Input id={id} value={v.name} maxLength={120} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="Description">{(id) => <Textarea id={id} rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}</Field>
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-medium">Steps, in order</legend>
          {steps.map((s, i) => (
            <div key={i} role="group" aria-label={`Step ${i + 1}`} className="grid gap-2 rounded-md border border-line p-3 md:grid-cols-[1fr_1fr_1fr_5rem_8rem_auto]">
              <Field label="Step name" required>
                {(id) => <Input id={id} value={s.name} maxLength={80} onChange={(e) => setStep(i, { name: e.target.value })} />}
              </Field>
              <Field label="Decided by" required>
                {(id) => (
                  <Select id={id} value={s.roleId} onChange={(e) => setStep(i, { roleId: e.target.value })}>
                    <option value="">Select a role…</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Where">
                {(id) => (
                  <Select id={id} value={s.scope} onChange={(e) => setStep(i, { scope: e.target.value as Draft['scope'] })}>
                    <option value="department">Requester&apos;s department</option>
                    <option value="institution">Whole institution</option>
                  </Select>
                )}
              </Field>
              <Field label="Hours">
                {(id) => <Input id={id} type="number" min={1} max={2160} value={s.slaHours} onChange={(e) => setStep(i, { slaHours: e.target.value })} />}
              </Field>
              <Field label="Only from ₹" hint="Fee relief of at least this amount; empty for every request">
                {(id, desc) => (
                  <Input id={id} aria-describedby={desc} type="number" min={0.01} step="0.01" value={s.minAmount} onChange={(e) => setStep(i, { minAmount: e.target.value })} />
                )}
              </Field>
              <div className="flex items-end gap-1 pb-1 text-sm">
                <button type="button" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} className="px-1 disabled:opacity-30">
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move step ${i + 1} down`}
                  disabled={i === steps.length - 1}
                  onClick={() => move(i, 1)}
                  className="px-1 disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove step ${i + 1}`}
                  disabled={steps.length === 1}
                  onClick={() => setSteps(steps.filter((_, j) => j !== i))}
                  className="px-1 text-danger disabled:opacity-30"
                >
                  ✕
                </button>
              </div>
              <div className="md:col-span-full md:max-w-sm">
                <Field label="If overdue, also" hint="Once the deadline passes, holders of this role across the institution can decide the step too">
                  {(id, desc) => (
                    <Select id={id} aria-describedby={desc} value={s.escalateRoleId} onChange={(e) => setStep(i, { escalateRoleId: e.target.value })}>
                      <option value="">No one else</option>
                      {roles
                        .filter((r) => r.id !== s.roleId)
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </Select>
                  )}
                </Field>
              </div>
              <div className="grid gap-2 md:col-span-full md:grid-cols-[12rem_1fr]">
                <Field label="Only for leave from (days)" hint="Leave of at least this many days; empty for every request">
                  {(id, desc) => (
                    <Input id={id} aria-describedby={desc} type="number" min={0.5} max={365} step="0.5" value={s.minDays} onChange={(e) => setStep(i, { minDays: e.target.value })} />
                  )}
                </Field>
                {leaveTypes.length ? (
                  <fieldset>
                    <legend className="mb-1 text-sm font-medium">Only for these leave types</legend>
                    <p className="mb-1 text-xs text-muted">None ticked: every request</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      {leaveTypes
                        .filter((t) => t.active || s.leaveTypeIds.includes(t.id))
                        .map((t) => (
                          <label key={t.id} className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              checked={s.leaveTypeIds.includes(t.id)}
                              onChange={(e) =>
                                setStep(i, { leaveTypeIds: e.target.checked ? [...s.leaveTypeIds, t.id] : s.leaveTypeIds.filter((x) => x !== t.id) })
                              }
                            />
                            {t.name}
                          </label>
                        ))}
                    </div>
                  </fieldset>
                ) : null}
              </div>
              {categories.length || s.categoryIds.length ? (
                <fieldset className="md:col-span-full">
                  <legend className="mb-1 text-sm font-medium">Only for students in these categories</legend>
                  <p className="mb-1 text-xs text-muted">For fee relief, attendance corrections and requests students raise; none ticked: every request</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    {categories.map((c) => (
                      <label key={c.id} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={s.categoryIds.includes(c.id)}
                          onChange={(e) => setStep(i, { categoryIds: e.target.checked ? [...s.categoryIds, c.id] : s.categoryIds.filter((x) => x !== c.id) })}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              {programmes.length || s.programmeIds.length ? (
                <fieldset className="md:col-span-full">
                  <legend className="mb-1 text-sm font-medium">Only for students of these programmes</legend>
                  <p className="mb-1 text-xs text-muted">For fee relief, attendance corrections and requests students raise; none ticked: every request</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    {programmes.map((p) => (
                      <label key={p.id} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={s.programmeIds.includes(p.id)}
                          onChange={(e) => setStep(i, { programmeIds: e.target.checked ? [...s.programmeIds, p.id] : s.programmeIds.filter((x) => x !== p.id) })}
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
              <fieldset className="md:col-span-full">
                <legend className="mb-1 text-sm font-medium">Only for students in these years of study</legend>
                <p className="mb-1 text-xs text-muted">Worked out from the student’s current semester or term and the programme’s length; none ticked: every request</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {YEARS.map((y) => (
                    <label key={y} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={s.studyYears.includes(y)}
                        onChange={(e) => setStep(i, { studyYears: e.target.checked ? [...s.studyYears, y] : s.studyYears.filter((x) => x !== y) })}
                      />
                      {ordinal(y)} year
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          ))}
          {steps.length < 10 ? (
            <button type="button" className="text-sm text-brand underline" onClick={() => setSteps([...steps, blank()])}>
              Add a step
            </button>
          ) : null}
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
          In use (untick to stop new requests on it)
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} busy={busy}>
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
