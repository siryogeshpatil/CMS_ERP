'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { kinds, type Rule, ruleText, SeverityBadge } from '@/components/early-warning';
import { FormDialog } from '@/components/form-dialog';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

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
            ? { name: editing.name, kind: editing.kind, severity: editing.severity, studentMessage: editing.studentMessage ?? '', ...Object.fromEntries(Object.entries(editing.params).map(([k, v]) => [k, String(v)])) }
            : { severity: 'medium' }
        }
        fields={[
          { name: 'name', label: 'Name', required: true },
          ...(kind ? [] : [{ name: 'kind', label: 'Flag students when', type: 'select' as const, required: true, options: kinds.map((k) => ({ value: k.value, label: k.label })) }]),
          ...kinds.flatMap((k) =>
            k.params.map((p) => ({ name: p.name, label: p.label, type: 'number' as const, required: true, when: (v: Record<string, string>) => (kind ?? v.kind) === k.value })),
          ),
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
          const params = Object.fromEntries((kinds.find((x) => x.value === k)?.params ?? []).map((p) => [p.name, Number(v[p.name])]));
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
