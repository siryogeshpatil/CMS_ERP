'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { hoursLabel } from '@/components/grievances';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

interface Category {
  id: string;
  version: number;
  institutionId: string;
  code: string;
  name: string;
  description: string;
  slaHours: number;
  reopenDays: number;
  allowConfidential: boolean;
  handlerUserId: string | null;
  handlerName: string | null;
  escalateToUserId: string | null;
  escalateToName: string | null;
  active: boolean;
}

export default function GrievanceCategoriesPage() {
  const list = useResource<{ data: Category[] }>('/grievance-categories');
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  return (
    <div>
      <PageHeader
        title="Grievance categories"
        description="What students can raise grievances about, who handles each kind first, who it escalates to when it is not decided in time, and how long a student may reopen a decision."
        actions={<Button onClick={() => setEditing('new')}>New category</Button>}
      />
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No categories yet">Students cannot raise grievances until there is at least one active category.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-2">Category</th>
                <th className="px-4 py-2">Decide within</th>
                <th className="px-4 py-2">Reopen within</th>
                <th className="px-4 py-2">First handler</th>
                <th className="px-4 py-2">Escalates to</th>
                <th className="px-4 py-2">Confidential</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.data.map((c) => (
                <tr key={c.id} aria-label={c.name}>
                  <td className="px-4 py-2">
                    <span className="font-medium">{c.name}</span> <span className="text-muted">{c.code}</span>{' '}
                    {!c.active ? <Badge>Inactive</Badge> : null}
                  </td>
                  <td className="px-4 py-2">{hoursLabel(c.slaHours)}</td>
                  <td className="px-4 py-2">
                    {c.reopenDays} day{c.reopenDays === 1 ? '' : 's'}
                  </td>
                  <td className="px-4 py-2">{c.handlerName ?? <span className="text-muted">All handlers</span>}</td>
                  <td className="px-4 py-2">{c.escalateToName ?? <span className="text-muted">All handlers</span>}</td>
                  <td className="px-4 py-2">{c.allowConfidential ? 'Allowed' : 'No'}</td>
                  <td className="px-4 py-2 text-right">
                    <Button variant="secondary" onClick={() => setEditing(c)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <CategoryDialog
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

const empty = { institutionId: '', code: '', name: '', description: '', slaHours: '72', reopenDays: '7', allowConfidential: true, handlerUserId: '', escalateToUserId: '', active: true };

function CategoryDialog({ existing, open, onClose, onDone }: { existing: Category | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const institutions = useResource<Page<{ id: string; name: string }>>(open ? '/institutions?limit=200' : null);
  const [v, setV] = useState(empty);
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
              institutionId: existing.institutionId, code: existing.code, name: existing.name, description: existing.description,
              slaHours: String(existing.slaHours), reopenDays: String(existing.reopenDays), allowConfidential: existing.allowConfidential,
              handlerUserId: existing.handlerUserId ?? '', escalateToUserId: existing.escalateToUserId ?? '', active: existing.active,
            }
          : empty,
      );
    }
  }
  const insts = institutions.data?.data ?? [];
  const institutionId = existing?.institutionId ?? (v.institutionId || (insts.length === 1 ? insts[0].id : ''));
  const handlers = useResource<{ data: { id: string; name: string }[] }>(open && institutionId ? `/grievances/handlers?institutionId=${institutionId}` : null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fields = {
      name: v.name, description: v.description, slaHours: Number(v.slaHours), reopenDays: Number(v.reopenDays), allowConfidential: v.allowConfidential,
      handlerUserId: v.handlerUserId || null, escalateToUserId: v.escalateToUserId || null,
    };
    try {
      if (existing) await api('PATCH', `/grievance-categories/${existing.id}`, { body: { ...fields, active: v.active }, ifMatch: existing.version });
      else await post('/grievance-categories', { ...fields, institutionId, code: v.code });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const people = (value: string, set: (x: string) => void) => (id: string) => (
    <Select id={id} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">Everyone who can handle grievances</option>
      {handlers.data?.data.map((h) => (
        <option key={h.id} value={h.id}>
          {h.name}
        </option>
      ))}
    </Select>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : 'New grievance category'} onClose={onClose} wide>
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
            <Field label="Code" required hint="Letters, digits, _ or -, up to 20.">
              {(id, d) => <Input id={id} aria-describedby={d} required maxLength={20} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
            </Field>
          </div>
        ) : null}
        <Field label="Name" required>
          {(id) => <Input id={id} required minLength={2} maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="Description" hint="Shown to students when they choose the category.">
          {(id, d) => <Textarea id={id} aria-describedby={d} rows={2} maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Decide within (hours)" required hint="After this it escalates, and again after each further period.">
            {(id, d) => (
              <Input id={id} aria-describedby={d} type="number" required min={1} max={2160} value={v.slaHours} onChange={(e) => setV({ ...v, slaHours: e.target.value })} />
            )}
          </Field>
          <Field label="Student may reopen within (days)" required hint="After this a decision closes by itself.">
            {(id, d) => (
              <Input id={id} aria-describedby={d} type="number" required min={0} max={90} value={v.reopenDays} onChange={(e) => setV({ ...v, reopenDays: e.target.value })} />
            )}
          </Field>
          <Field label="First handler">{people(v.handlerUserId, (x) => setV({ ...v, handlerUserId: x }))}</Field>
          <Field label="Escalates to">{people(v.escalateToUserId, (x) => setV({ ...v, escalateToUserId: x }))}</Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.allowConfidential} onChange={(e) => setV({ ...v, allowConfidential: e.target.checked })} />
          Students may ask to keep their name confidential
        </label>
        {existing ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
            Active (students can choose it)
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
