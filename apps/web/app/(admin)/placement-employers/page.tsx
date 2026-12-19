'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Employer {
  id: string;
  version: number;
  name: string;
  sector: string | null;
  website: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  notes: string;
  active: boolean;
  drives: number;
}

export default function PlacementEmployersPage() {
  const { can } = useSession();
  const list = useResource<{ data: Employer[] }>('/placement-employers');
  const [editing, setEditing] = useState<Employer | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Employers"
        description="Companies and organisations that recruit or take interns from the college."
        actions={can('plc.drive.manage') ? <Button onClick={() => setEditing('new')}>New employer</Button> : null}
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No employers yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Name</th>
                <th className="px-4 py-2">Contact</th>
                <th className="px-4 py-2">Drives</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((m) => (
                <tr key={m.id} aria-label={m.name}>
                  <td className="px-4 py-2">
                    <p className="font-medium">
                      {m.name} {!m.active ? <Badge>Inactive</Badge> : null}
                    </p>
                    <p className="text-muted">{[m.sector, m.website].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-4 py-2">
                    {m.contactName ?? '—'}
                    <p className="text-muted">{[m.contactEmail, m.contactPhone].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-4 py-2">{m.drives}</td>
                  <td className="px-4 py-2 text-right">
                    {can('plc.drive.manage') ? (
                      <Button variant="secondary" onClick={() => setEditing(m)}>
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
      <EmployerDialog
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

function EmployerDialog({ existing, open, onClose, onDone }: { existing: Employer | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const { institutionId, picker } = useInstitutionChoice();
  const blank = { name: '', sector: '', website: '', contactName: '', contactEmail: '', contactPhone: '', notes: '', active: true };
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
          ? { name: existing.name, sector: existing.sector ?? '', website: existing.website ?? '', contactName: existing.contactName ?? '', contactEmail: existing.contactEmail ?? '', contactPhone: existing.contactPhone ?? '', notes: existing.notes, active: existing.active }
          : blank,
      );
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const o = (s: string) => s.trim() || null;
    const body = { name: v.name.trim(), sector: o(v.sector), website: o(v.website), contactName: o(v.contactName), contactEmail: o(v.contactEmail), contactPhone: o(v.contactPhone), notes: v.notes.trim() };
    try {
      if (existing) await api('PATCH', `/placement-employers/${existing.id}`, { body: { ...body, active: v.active }, ifMatch: existing.version });
      else await post('/placement-employers', { institutionId, ...body });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={props.required}>
      {(id) => <Input id={id} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New employer'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? picker : null}
        {text('name', 'Name', { required: true, minLength: 2, maxLength: 200 })}
        <div className="grid grid-cols-2 gap-3">
          {text('sector', 'Sector', { maxLength: 100 })}
          {text('website', 'Website', { type: 'url', maxLength: 500 })}
          {text('contactName', 'Contact person', { maxLength: 120 })}
          {text('contactEmail', 'Contact email', { type: 'email', maxLength: 200 })}
          {text('contactPhone', 'Contact phone', { maxLength: 20 })}
        </div>
        <Field label="Notes">
          {(id) => <Textarea id={id} rows={2} maxLength={2000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}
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
          <Button type="submit" busy={busy} disabled={!existing && !institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
