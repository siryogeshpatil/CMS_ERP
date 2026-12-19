'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { FUNDED, KIND, rupees } from '@/components/fees';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Scheme {
  id: string;
  version: number;
  institutionId: string;
  code: string;
  name: string;
  kind: string;
  fundedBy: string;
  basis: 'fixed' | 'percent' | 'full';
  value: number | null;
  headIds: string[];
  headNames: string[];
  description: string;
  active: boolean;
}

interface Settings {
  institutionId: string;
  version: number | null;
  concessionWorkflowId: string | null;
  concessionWorkflowName: string | null;
}

/** The approval workflow that relief goes through, per institution. */
function ReliefWorkflow() {
  const { institutionId, picker } = useInstitutionChoice();
  const settings = useResource<Settings>(institutionId ? `/fee-settings?institutionId=${institutionId}` : null);
  const [saved, setSaved] = useState(false);
  const s = settings.data?.institutionId === institutionId ? settings.data : null;
  return (
    <div className="mb-6">
      {picker}
      {settings.error ? <Alert>{errorText(settings.error)}</Alert> : null}
      {s ? (
        <WorkflowForm
          key={`${s.institutionId}:${s.version ?? 0}`}
          s={s}
          saved={saved}
          onSaved={() => {
            setSaved(true);
            settings.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function WorkflowForm({ s, saved, onSaved }: { s: Settings; saved: boolean; onSaved: () => void }) {
  const { can } = useSession();
  const [workflow, setWorkflow] = useState(s.concessionWorkflowId ?? '');
  const editable = can('fin.config.manage') && can('wfl.workflow.manage');
  const workflows = useResource<{ data: { id: string; name: string; active: boolean }[] }>(editable ? `/workflows?institutionId=${s.institutionId}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editable) {
    return (
      <p className="text-sm">
        Approval workflow for relief: {s.concessionWorkflowName ?? 'none; a second person decides it in Fee approvals'}.
      </p>
    );
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/fee-settings', { body: { institutionId: s.institutionId, concessionWorkflowId: workflow || null }, ifMatch: s.version ?? undefined });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Relief approval" className="flex max-w-3xl flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-4 text-sm">
      {error ? <Alert>{error}</Alert> : saved ? <Alert tone="success">Saved</Alert> : null}
      <div className="min-w-72 flex-1">
        <Field label="Approval workflow for relief" hint="Each scholarship, freeship, discount or concession then goes through the workflow's steps in Approvals.">
          {(id) => (
            <Select id={id} value={workflow} onChange={(e) => setWorkflow(e.target.value)}>
              <option value="">None: a second person decides it in Fee approvals</option>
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
      <Button type="submit" busy={busy}>
        Save
      </Button>
    </form>
  );
}

const worth = (s: Scheme) => {
  const heads = s.headNames.length ? s.headNames.join(', ') : 'all fee heads';
  return s.basis === 'fixed' ? `${rupees(s.value)} off the invoice` : s.basis === 'percent' ? `${s.value}% of ${heads}` : `${heads} waived in full`;
};

export default function FeeSchemesPage() {
  const list = useResource<{ data: Scheme[] }>('/fee-schemes');
  const [editing, setEditing] = useState<Scheme | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Scholarships, freeships and discounts"
        description="Schemes that reduce what a student pays. Applying one to an invoice needs a second person to approve it, or the approval workflow chosen below."
        actions={<Button onClick={() => setEditing('new')}>New scheme</Button>}
      />
      <ReliefWorkflow />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No schemes yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Scheme</th>
                <th className="px-4 py-2">Kind</th>
                <th className="px-4 py-2">Funded by</th>
                <th className="px-4 py-2">Worth</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((s) => (
                <tr key={s.id} aria-label={s.name}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{s.name}</span> <span className="text-muted">{s.code}</span> {!s.active ? <Badge>Inactive</Badge> : null}
                  </td>
                  <td className="px-4 py-2">{KIND[s.kind]}</td>
                  <td className="px-4 py-2">{FUNDED[s.fundedBy]}</td>
                  <td className="px-4 py-2">{worth(s)}</td>
                  <td className="px-4 py-2 text-right">
                    <Button variant="secondary" onClick={() => setEditing(s)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SchemeDialog
        existing={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          list.reload();
        }}
      />
    </div>
  );
}

const blank = { institutionId: '', code: '', name: '', kind: 'scholarship', fundedBy: 'government', basis: 'percent', value: '', headIds: [] as string[], description: '', active: true };

function SchemeDialog({ existing, open, onClose, onDone }: { existing: Scheme | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const institutions = useResource<Page<{ id: string; name: string }>>(open ? '/institutions?limit=200' : null);
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(existing ? { ...existing, value: existing.value === null ? '' : String(existing.value) } : blank);
    }
  }
  const insts = institutions.data?.data ?? [];
  const institutionId = existing?.institutionId ?? (v.institutionId || (insts.length === 1 ? insts[0].id : ''));
  const heads = useResource<{ data: { id: string; name: string; institutionId: string; active: boolean }[] }>(
    open && institutionId ? `/fee-heads?institutionId=${institutionId}` : null,
  );
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fields = {
      name: v.name, kind: v.kind, fundedBy: v.fundedBy, basis: v.basis, value: v.basis === 'full' ? null : Number(v.value),
      headIds: v.basis === 'fixed' ? [] : v.headIds, description: v.description,
    };
    try {
      if (existing) await api('PATCH', `/fee-schemes/${existing.id}`, { body: { ...fields, active: v.active }, ifMatch: existing.version });
      else await post('/fee-schemes', { ...fields, institutionId, code: v.code });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const pick = (id: string, on: boolean) => setV({ ...v, headIds: on ? [...v.headIds, id] : v.headIds.filter((x) => x !== id) });
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New scheme'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Institution" required>
              {(id) => (
                <Select id={id} required value={institutionId} onChange={(e) => setV({ ...v, institutionId: e.target.value })}>
                  <option value="">Select…</option>
                  {insts.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Code" required>
              {(id) => <Input id={id} required maxLength={20} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
            </Field>
          </div>
        ) : null}
        <Field label="Name" required>
          {(id) => <Input id={id} required minLength={2} maxLength={200} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Kind" required>
            {(id) => (
              <Select id={id} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                {Object.entries(KIND).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Funded by" required>
            {(id) => (
              <Select id={id} value={v.fundedBy} onChange={(e) => setV({ ...v, fundedBy: e.target.value })}>
                {Object.entries(FUNDED).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Worth" required>
            {(id) => (
              <Select id={id} value={v.basis} onChange={(e) => setV({ ...v, basis: e.target.value })}>
                <option value="percent">A percentage of chosen heads</option>
                <option value="full">Chosen heads waived in full</option>
                <option value="fixed">A fixed amount</option>
              </Select>
            )}
          </Field>
        </div>
        {v.basis !== 'full' ? (
          <Field label={v.basis === 'fixed' ? 'Amount (₹)' : 'Percentage'} required>
            {(id) => (
              <Input id={id} type="number" required min={0.01} max={v.basis === 'percent' ? 100 : 100000000} step="0.01" value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })} />
            )}
          </Field>
        ) : null}
        {v.basis !== 'fixed' ? (
          <fieldset className="text-sm">
            <legend className="mb-1 font-medium">Fee heads it covers (none ticked: all heads)</legend>
            <div className="flex flex-wrap gap-4">
              {heads.data?.data
                .filter((h) => h.active)
                .map((h) => (
                  <label key={h.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={v.headIds.includes(h.id)} onChange={(e) => pick(h.id, e.target.checked)} />
                    {h.name}
                  </label>
                ))}
            </div>
          </fieldset>
        ) : null}
        <Field label="Description">
          {(id) => <Textarea id={id} rows={2} maxLength={1000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        {existing ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            Active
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
