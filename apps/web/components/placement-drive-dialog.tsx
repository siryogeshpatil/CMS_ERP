'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { type Drive, localInput } from '@/components/placements';
import { Alert, Button, Dialog, Field, Input, Select, Textarea } from '@/components/ui';
import { api, type Page, post } from '@/lib/api';

const num = (s: string) => (s.trim() === '' ? null : Number(s));
const str = (n: number | null) => (n === null ? '' : String(n));

/** Create a drive, or edit one. Once a drive is published its rules, rounds and opening time are fixed. */
export function DriveDialog({ existing, open, onClose, onDone }: { existing: Drive | null; open: boolean; onClose: () => void; onDone: (d: Drive) => void }) {
  const choice = useInstitutionChoice();
  const institutionId = existing?.institutionId ?? choice.institutionId;
  const employers = useResource<{ data: { id: string; name: string; active: boolean }[] }>(open && institutionId ? `/placement-employers?institutionId=${institutionId}` : null);
  const batches = useResource<Page<{ id: string; code: string; name: string }>>(open && institutionId ? `/batches?institutionId=${institutionId}&status=active&limit=200` : null);
  const blank = () => {
    const now = new Date();
    return {
      employerId: '', kind: 'placement', title: '', description: '', location: '', payMin: '', payMax: '',
      applyFrom: localInput(now), applyUntil: localInput(new Date(now.getTime() + 7 * 86400000)), rounds: 'Aptitude test\nInterview',
      batchIds: [] as string[], minCgpa: '', maxBacklogs: '', minSecondaryPct: '', minHigherSecondaryPct: '', minSessionsAttended: '', sessionKinds: '', openToPlaced: false,
    };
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
              employerId: existing.employerId, kind: existing.kind, title: existing.title, description: existing.description, location: existing.location ?? '',
              payMin: str(existing.payMin), payMax: str(existing.payMax), applyFrom: localInput(new Date(existing.applyFrom)),
              applyUntil: localInput(new Date(existing.applyUntil)), rounds: existing.rounds.join('\n'), batchIds: existing.batchIds,
              minCgpa: str(existing.minCgpa), maxBacklogs: str(existing.maxBacklogs), minSecondaryPct: str(existing.minSecondaryPct),
              minHigherSecondaryPct: str(existing.minHigherSecondaryPct), minSessionsAttended: str(existing.minSessionsAttended),
              sessionKinds: existing.sessionKinds?.length === 1 ? existing.sessionKinds[0] : '', openToPlaced: existing.openToPlaced,
            }
          : blank(),
      );
    }
  }
  const fixed = !!existing && existing.status !== 'draft';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!v.batchIds.length) {
      setError('Choose at least one batch');
      return;
    }
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      employerId: v.employerId, kind: v.kind, title: v.title.trim(), description: v.description.trim(), location: v.location.trim() || null,
      payMin: num(v.payMin), payMax: num(v.payMax), applyUntil: new Date(v.applyUntil).toISOString(),
    };
    if (!fixed) {
      Object.assign(body, {
        applyFrom: new Date(v.applyFrom).toISOString(),
        rounds: v.rounds.split('\n').map((r) => r.trim()).filter(Boolean),
        batchIds: v.batchIds, minCgpa: num(v.minCgpa), maxBacklogs: num(v.maxBacklogs), minSecondaryPct: num(v.minSecondaryPct),
        minHigherSecondaryPct: num(v.minHigherSecondaryPct), minSessionsAttended: num(v.minSessionsAttended),
        sessionKinds: num(v.minSessionsAttended) && v.sessionKinds ? [v.sessionKinds] : null, openToPlaced: v.openToPlaced,
      });
    }
    if (fixed) {
      delete body.employerId;
      delete body.kind;
    }
    try {
      const d = existing
        ? await api<Drive>('PATCH', `/placement-drives/${existing.id}`, { body, ifMatch: existing.version })
        : await post<Drive>('/placement-drives', { institutionId, ...body });
      onDone(d);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof typeof v, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <Field label={label} required={props.required} hint={hint}>
      {(id) => <Input id={id} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} />}
    </Field>
  );
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.title}` : 'New drive'} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        {!existing ? choice.picker : null}
        {fixed ? <Alert tone="info">This drive is published, so its batches, rules, rounds and opening time can no longer change.</Alert> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Employer" required>
            {(id) => (
              <Select id={id} required disabled={fixed} value={v.employerId} onChange={(e) => setV({ ...v, employerId: e.target.value })}>
                <option value="">Select…</option>
                {(employers.data?.data ?? [])
                  .filter((m) => m.active || m.id === v.employerId)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Kind" required>
            {(id) => (
              <Select id={id} disabled={fixed} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
                <option value="placement">Placement</option>
                <option value="internship">Internship</option>
              </Select>
            )}
          </Field>
        </div>
        {input('title', 'Title', { required: true, minLength: 2, maxLength: 200 }, 'For example, Graduate Engineer Trainee 2027')}
        <Field label="Description">
          {(id) => <Textarea id={id} rows={3} maxLength={5000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          {input('location', 'Location', { maxLength: 200 })}
          {input('payMin', v.kind === 'internship' ? 'Stipend from (₹ a month)' : 'CTC from (₹ a year)', { type: 'number', min: 0, step: '0.01' })}
          {input('payMax', v.kind === 'internship' ? 'Stipend up to (₹ a month)' : 'CTC up to (₹ a year)', { type: 'number', min: 0, step: '0.01' })}
          {input('applyFrom', 'Applications open', { type: 'datetime-local', required: true, disabled: fixed })}
          {input('applyUntil', 'Applications close', { type: 'datetime-local', required: true })}
        </div>
        <Field label="Selection rounds" required hint="One per line, in order. The last round decides who is selected.">
          {(id) => <Textarea id={id} rows={3} required disabled={fixed} value={v.rounds} onChange={(e) => setV({ ...v, rounds: e.target.value })} />}
        </Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Open to batches</legend>
          <div className="flex flex-wrap gap-3 text-sm">
            {(batches.data?.data ?? []).map((b) => (
              <label key={b.id} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  disabled={fixed}
                  checked={v.batchIds.includes(b.id)}
                  onChange={(e) => setV({ ...v, batchIds: e.target.checked ? [...v.batchIds, b.id] : v.batchIds.filter((x) => x !== b.id) })}
                />
                {b.code}
              </label>
            ))}
            {batches.data && !batches.data.data.length ? <span className="text-muted">No active batches</span> : null}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Eligibility</legend>
          <p className="mb-2 text-sm text-muted">Leave a rule empty to not apply it. CGPA and backlogs come from the student&apos;s latest published result; Class 10 and 12 marks from their admission record.</p>
          <div className="grid grid-cols-2 gap-3">
            {input('minCgpa', 'Minimum CGPA', { type: 'number', min: 0, max: 10, step: '0.01', disabled: fixed })}
            {input('maxBacklogs', 'Most backlogs allowed', { type: 'number', min: 0, max: 50, disabled: fixed })}
            {input('minSecondaryPct', 'Minimum Class 10 %', { type: 'number', min: 0, max: 100, step: '0.01', disabled: fixed })}
            {input('minHigherSecondaryPct', 'Minimum Class 12 %', { type: 'number', min: 0, max: 100, step: '0.01', disabled: fixed })}
            {input('minSessionsAttended', 'Talks and training attended', { type: 'number', min: 1, max: 50, disabled: fixed })}
            {v.minSessionsAttended.trim() ? (
              <Field label="Sessions that count">
                {(id) => (
                  <Select id={id} disabled={fixed} value={v.sessionKinds} onChange={(e) => setV({ ...v, sessionKinds: e.target.value })}>
                    <option value="">Talks and training</option>
                    <option value="training">Only training</option>
                    <option value="talk">Only pre-placement talks</option>
                  </Select>
                )}
              </Field>
            ) : null}
          </div>
          {v.kind === 'placement' ? (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" disabled={fixed} checked={v.openToPlaced} onChange={(e) => setV({ ...v, openToPlaced: e.target.checked })} />
              Open to students who have already accepted an offer
            </label>
          ) : null}
        </fieldset>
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
