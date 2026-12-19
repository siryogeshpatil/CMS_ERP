'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

interface Head {
  id: string;
  version: number;
  institutionId: string;
  code: string;
  name: string;
  description: string;
  refundable: boolean;
  active: boolean;
}

export default function FeeHeadsPage() {
  const list = useResource<{ data: Head[] }>('/fee-heads');
  const [editing, setEditing] = useState<Head | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Fee heads"
        description="The parts a fee is made of, such as tuition, examination or development fees. Fee structures put an amount against each head."
        actions={<Button onClick={() => setEditing('new')}>New fee head</Button>}
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No fee heads yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Code</th>
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Refundable</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((h) => (
                <tr key={h.id} aria-label={h.name}>
                  <td className="px-4 py-2 font-medium">{h.code}</td>
                  <td className="px-4 py-2">
                    {h.name} {!h.active ? <Badge>Inactive</Badge> : null}
                    {h.description ? <p className="text-muted">{h.description}</p> : null}
                  </td>
                  <td className="px-4 py-2">{h.refundable ? 'Yes' : 'No'}</td>
                  <td className="px-4 py-2 text-right">
                    <Button variant="secondary" onClick={() => setEditing(h)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <HeadDialog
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

function HeadDialog({ existing, open, onClose, onDone }: { existing: Head | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const institutions = useResource<Page<{ id: string; name: string }>>(open && !existing ? '/institutions?limit=200' : null);
  const blank = { institutionId: '', code: '', name: '', description: '', refundable: true, active: true };
  const [v, setV] = useState(blank);
  const [last, setLast] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (open !== last) {
    setLast(open);
    if (open) {
      setError(null);
      setV(existing ? { ...existing } : blank);
    }
  }
  const insts = institutions.data?.data ?? [];
  const institutionId = v.institutionId || (insts.length === 1 ? insts[0].id : '');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (existing)
        await api('PATCH', `/fee-heads/${existing.id}`, { body: { name: v.name, description: v.description, refundable: v.refundable, active: v.active }, ifMatch: existing.version });
      else await post('/fee-heads', { institutionId, code: v.code, name: v.name, description: v.description, refundable: v.refundable });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New fee head'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? (
          <>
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
          </>
        ) : null}
        <Field label="Name" required>
          {(id) => <Input id={id} required minLength={2} maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={2} maxLength={1000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.refundable} onChange={(e) => setV({ ...v, refundable: e.target.checked })} />
          Refundable
        </label>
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
