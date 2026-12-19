'use client';

import { useState } from 'react';
import { errorText } from '@/components/academics';
import type { Criterion } from '@/components/hr';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Dialog, Field, Input, Select } from '@/components/ui';
import { api, post } from '@/lib/api';

export interface Cycle {
  id: string;
  version: number;
  institutionId: string;
  title: string;
  periodFrom: string;
  periodTo: string;
  criteria: Criterion[];
  forCategory: string | null;
  selfDue: string | null;
  status: string;
}

const keyOf = (label: string, used: Set<string>) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 36) || 'item';
  let k = base;
  for (let i = 2; used.has(k); i++) k = `${base}_${i}`;
  used.add(k);
  return k;
};

/** Create or edit a draft appraisal cycle with its criteria. */
export function CycleDialog({ existing, open, onClose, onDone }: { existing: Cycle | null; open: boolean; onClose: () => void; onDone: (c: Cycle) => void }) {
  const choice = useInstitutionChoice();
  const institutionId = existing?.institutionId ?? choice.institutionId;
  const blank = {
    title: '', periodFrom: '', periodTo: '', forCategory: 'teaching', selfDue: '',
    criteria: [
      { label: 'Teaching and learning', max: '40' },
      { label: 'Research and publications', max: '30' },
      { label: 'Service to the institution', max: '30' },
    ],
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
              title: existing.title, periodFrom: existing.periodFrom, periodTo: existing.periodTo, forCategory: existing.forCategory ?? '', selfDue: existing.selfDue ?? '',
              criteria: existing.criteria.map((c) => ({ label: c.label, max: String(c.max) })),
            }
          : blank,
      );
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const used = new Set<string>();
    const criteria = v.criteria
      .filter((c) => c.label.trim())
      .map((c) => {
        const prior = existing?.criteria.find((x) => x.label === c.label.trim());
        const key = prior && !used.has(prior.key) ? (used.add(prior.key), prior.key) : keyOf(c.label, used);
        return { key, label: c.label.trim(), max: Number(c.max) };
      });
    const body = { title: v.title.trim(), periodFrom: v.periodFrom, periodTo: v.periodTo, criteria, forCategory: v.forCategory || null, selfDue: v.selfDue || null };
    try {
      const c = existing ? await api<Cycle>('PATCH', `/appraisal-cycles/${existing.id}`, { body, ifMatch: existing.version }) : await post<Cycle>('/appraisal-cycles', { institutionId, ...body });
      onDone(c);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const total = v.criteria.reduce((t, c) => t + (Number(c.max) || 0), 0);
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.title}` : 'New appraisal cycle'} onClose={onClose} wide>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? choice.picker : null}
        <Field label="Title" required>
          {(id) => <Input id={id} required minLength={2} maxLength={120} placeholder="Annual appraisal 2026-27" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Period from" required>{(id) => <Input id={id} type="date" required value={v.periodFrom} onChange={(e) => setV({ ...v, periodFrom: e.target.value })} />}</Field>
          <Field label="Period to" required>{(id) => <Input id={id} type="date" required value={v.periodTo} onChange={(e) => setV({ ...v, periodTo: e.target.value })} />}</Field>
          <Field label="Self-appraisal due">{(id) => <Input id={id} type="date" value={v.selfDue} onChange={(e) => setV({ ...v, selfDue: e.target.value })} />}</Field>
          <Field label="For">
            {(id) => (
              <Select id={id} value={v.forCategory} onChange={(e) => setV({ ...v, forCategory: e.target.value })}>
                <option value="teaching">Teaching staff</option>
                <option value="non_teaching">Non-teaching staff</option>
                <option value="">All staff</option>
              </Select>
            )}
          </Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Criteria (total {total})</legend>
          <ul className="space-y-2">
            {v.criteria.map((c, i) => (
              <li key={i} className="flex gap-2">
                <Input aria-label={`Criterion ${i + 1}`} className="flex-1" maxLength={200} value={c.label} onChange={(e) => setV({ ...v, criteria: v.criteria.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                <Input aria-label={`Criterion ${i + 1} out of`} type="number" min={1} max={1000} className="w-24" value={c.max} onChange={(e) => setV({ ...v, criteria: v.criteria.map((x, j) => (j === i ? { ...x, max: e.target.value } : x)) })} />
                <Button type="button" variant="secondary" aria-label={`Remove criterion ${i + 1}`} onClick={() => setV({ ...v, criteria: v.criteria.filter((_, j) => j !== i) })}>
                  ✕
                </Button>
              </li>
            ))}
          </ul>
          {v.criteria.length < 20 ? (
            <Button type="button" variant="secondary" className="mt-2" onClick={() => setV({ ...v, criteria: [...v.criteria, { label: '', max: '10' }] })}>
              Add criterion
            </Button>
          ) : null}
        </fieldset>
        <p className="text-sm text-muted">Once the cycle is opened, its period and criteria are fixed.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!institutionId}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
