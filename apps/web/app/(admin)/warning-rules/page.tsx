'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Condition, kinds, type Rule, ruleText, SeverityBadge, type SimpleKind } from '@/components/early-warning';
import { FormDialog } from '@/components/form-dialog';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

/** A combined rule has two to four conditions; the last two are optional. */
const SLOTS = [1, 2, 3, 4];
const slotField = (i: number, name: string) => `c${i}_${name}`;

/** The form's values for a rule being edited. */
function initialOf(x: Rule): Record<string, string> {
  const v: Record<string, string> = { name: x.name, kind: x.kind, severity: x.severity, studentMessage: x.studentMessage ?? '' };
  if (x.kind === 'combined') {
    (x.params.conditions ?? []).forEach((c, n) => {
      v[slotField(n + 1, 'kind')] = c.kind;
      for (const [k, val] of Object.entries(c.params)) v[slotField(n + 1, `${c.kind}.${k}`)] = String(val);
    });
  } else {
    for (const [k, val] of Object.entries(x.params)) v[k] = String(val);
  }
  return v;
}

/** The rule's settings from the form's values. */
function paramsOf(kind: Rule['kind'], v: Record<string, string>): Rule['params'] {
  const numbers = (k: SimpleKind, name: (p: string) => string) =>
    Object.fromEntries((kinds.find((x) => x.value === k)?.params ?? []).map((p) => [p.name, Number(v[name(p.name)])]));
  if (kind !== 'combined') return numbers(kind, (p) => p);
  const conditions: Condition[] = SLOTS.filter((i) => v[slotField(i, 'kind')]).map((i) => {
    const k = v[slotField(i, 'kind')] as SimpleKind;
    return { kind: k, params: numbers(k, (p) => slotField(i, `${k}.${p}`)) };
  });
  return { conditions } as Rule['params'];
}

const severities = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

export default function WarningRulesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<{ data: Rule[]; canManage: boolean }>(institutionId ? `/early-warning/rules?institutionId=${institutionId}` : null);
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = r.data?.data ?? [];
  const kind = editing && editing !== 'new' ? editing.kind : null;
  const toggle = async (x: Rule) => {
    setError(null);
    try {
      await api('PATCH', `/early-warning/rules/${x.id}`, { ifMatch: x.version, body: { active: !x.active } });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div>
      <PageHeader
        title="Early-warning rules"
        description="When a student is flagged for a mentor's attention. Every threshold is the institution's own; rules are checked daily and whenever someone runs the check."
        actions={r.data?.canManage ? <Button onClick={() => setEditing('new')}>New rule</Button> : null}
      />
      {picker}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {r.data && !rows.length ? <EmptyState title="No rules yet" /> : null}
      {rows.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
          {rows.map((x) => (
            <li key={x.id} aria-label={x.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {x.name} <SeverityBadge s={x.severity} /> {x.active ? null : <Badge>Off</Badge>}
                </p>
                <p className="text-muted">{ruleText(x)}</p>
                <p className="text-muted">{x.studentMessage ? `Students see their flag: “${x.studentMessage}”` : 'Flags are seen by staff only'}</p>
                <p className="text-muted">
                  {x.liveFlags} live flag{x.liveFlags === 1 ? '' : 's'}
                  {x.lastRunAt ? ` · last checked ${new Date(x.lastRunAt).toLocaleString('en-IN')}` : ' · not checked yet'}
                </p>
              </div>
              {r.data?.canManage ? (
                <div className="flex gap-1">
                  <Button variant="ghost" onClick={() => setEditing(x)}>
                    Edit
                  </Button>
                  <Button variant="ghost" onClick={() => void toggle(x)}>
                    {x.active ? 'Switch off' : 'Switch on'}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <FormDialog
        open={editing !== null}
        title={editing === 'new' ? 'New early-warning rule' : 'Edit rule'}
        initial={
          editing && editing !== 'new'
            ? initialOf(editing)
            : { severity: 'medium' }
        }
        fields={[
          { name: 'name', label: 'Name', required: true },
          ...(kind
            ? []
            : [
                {
                  name: 'kind', label: 'Flag students when', type: 'select' as const, required: true,
                  options: [...kinds.map((k) => ({ value: k.value, label: k.label })), { value: 'combined', label: 'All of two to four conditions hold' }],
                },
              ]),
          ...kinds.flatMap((k) =>
            k.params.map((p) => ({ name: p.name, label: p.label, type: 'number' as const, required: true, when: (v: Record<string, string>) => (kind ?? v.kind) === k.value })),
          ),
          ...SLOTS.flatMap((i) => [
            {
              name: slotField(i, 'kind'),
              label: i <= 2 ? `Condition ${i}` : `Condition ${i} (optional)`,
              type: 'select' as const,
              required: i <= 2,
              options: kinds.map((k) => ({ value: k.value, label: k.label })),
              when: (v: Record<string, string>) => (kind ?? v.kind) === 'combined' && (i <= 2 || !!v[slotField(i - 1, 'kind')]),
            },
            ...kinds.flatMap((k) =>
              k.params.map((p) => ({
                name: slotField(i, `${k.value}.${p.name}`),
                label: `Condition ${i}: ${p.label}`,
                type: 'number' as const,
                required: true,
                when: (v: Record<string, string>) => (kind ?? v.kind) === 'combined' && v[slotField(i, 'kind')] === k.value,
              })),
            ),
          ]),
          { name: 'severity', label: 'Severity', type: 'select', required: true, options: severities },
          {
            name: 'studentMessage',
            label: 'Message to the student',
            type: 'textarea',
            hint: 'Students see their own flag on the portal with this message, what was measured and who their mentor is. Leave it blank to keep this rule’s flags to staff.',
          },
        ]}
        submit={(v) => {
          const k = kind ?? (v.kind as Rule['kind']);
          const params = paramsOf(k, v);
          const studentMessage = (v.studentMessage ?? '').trim() || null;
          return editing && editing !== 'new'
            ? api('PATCH', `/early-warning/rules/${editing.id}`, { ifMatch: editing.version, body: { name: v.name.trim(), severity: v.severity, params, studentMessage } })
            : api('POST', '/early-warning/rules', { body: { institutionId, name: v.name.trim(), kind: k, severity: v.severity, params, studentMessage } });
        }}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          r.reload();
        }}
      />
    </div>
  );
}
