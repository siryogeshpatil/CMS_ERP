'use client';

import { useEffect, useState } from 'react';
import { get, type Page, post } from '@/lib/api';
import { errorText } from './academics';
import { usePublishedVersions } from './students';
import { Alert, Button, Dialog, Field, Input, Select } from './ui';

interface Batch {
  id: string;
  code: string;
  name: string;
}
interface Division {
  id: string;
  code: string;
  capacity: number | null;
  enrolled: number;
}

/**
 * Enrols a student on a published programme version. `aadhaar` is passed only when linking a
 * person whose record another college of the group created.
 */
export function EnrolDialog({
  open,
  studentId,
  aadhaar,
  institutionId,
  onClose,
  onDone,
}: {
  open: boolean;
  studentId: string;
  aadhaar?: string;
  institutionId?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const versions = usePublishedVersions(open);
  const blank = { pv: '', batch: '', division: '', admittedOn: new Date().toISOString().slice(0, 10), prn: '', enrolmentNo: '' };
  const [form, setForm] = useState(blank);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [divisions, setDivisions] = useState<Division[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState(false);
  if (open !== last) {
    setLast(open);
    if (open) {
      setForm(blank);
      setError(null);
    }
  }
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    setBatches([]);
    if (!form.pv) return;
    get<Page<Batch>>(`/batches?programmeVersionId=${form.pv}&status=active&limit=200`)
      .then((r) => setBatches(r.data))
      .catch((e) => setError(errorText(e)));
  }, [form.pv]);
  useEffect(() => {
    setDivisions([]);
    if (!form.batch) return;
    get<{ divisions: (Division & { status: string })[] }>(`/batches/${form.batch}`)
      .then((r) => setDivisions(r.divisions.filter((d) => d.status === 'active')))
      .catch((e) => setError(errorText(e)));
  }, [form.batch]);

  const shown = versions?.filter((v) => !institutionId || v.institutionId === institutionId) ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/enrolments', {
        studentId,
        programmeVersionId: form.pv,
        batchId: form.batch,
        divisionId: form.division || null,
        admittedOn: form.admittedOn,
        ...(form.prn.trim() ? { prn: form.prn.trim() } : {}),
        ...(form.enrolmentNo.trim() ? { enrolmentNo: form.enrolmentNo.trim() } : {}),
        ...(aadhaar ? { aadhaar } : {}),
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title="Enrol on a programme" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        <Field label="Programme" required>
          {(fid) => (
            <Select id={fid} required value={form.pv} onChange={(e) => setForm({ ...form, pv: e.target.value, batch: '', division: '' })}>
              <option value="">{shown === null ? 'Loading…' : shown.length ? 'Select a published programme version…' : 'No published programme versions'}</option>
              {shown?.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Batch" required>
          {(fid) => (
            <Select id={fid} required value={form.batch} onChange={(e) => setForm({ ...form, batch: e.target.value, division: '' })} disabled={!form.pv}>
              <option value="">{form.pv && batches.length === 0 ? 'No batches yet; add one on the programme version' : 'Select a batch…'}</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} · {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Division">
          {(fid) => (
            <Select id={fid} value={form.division} onChange={set('division')} disabled={!form.batch}>
              <option value="">None</option>
              {divisions.map((d) => (
                <option key={d.id} value={d.id} disabled={d.capacity !== null && d.enrolled >= d.capacity}>
                  {d.code}
                  {d.capacity !== null ? ` (${d.enrolled}/${d.capacity})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Admitted on" required>
            {(fid) => <Input id={fid} type="date" required value={form.admittedOn} onChange={set('admittedOn')} />}
          </Field>
          <Field label="University PRN">
            {(fid) => <Input id={fid} value={form.prn} onChange={set('prn')} />}
          </Field>
        </div>
        <Field label="Enrolment number" hint="Leave empty to use the next number of the college">
          {(fid) => <Input id={fid} value={form.enrolmentNo} onChange={set('enrolmentNo')} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Enrol
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
