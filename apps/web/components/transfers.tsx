'use client';

import { useEffect, useState } from 'react';
import { errorText } from './academics';
import { FormDialog } from './form-dialog';
import { Alert, Button, Dialog, Field, Input, Select } from './ui';
import { get, type Page, post } from '@/lib/api';

export interface Transfer {
  id: string;
  kind: 'division' | 'batch' | 'institution';
  status: 'pending' | 'completed' | 'rejected' | 'cancelled';
  reason: string;
  effectiveOn: string;
  fromInstitutionId: string;
  fromInstitution: string;
  toInstitutionId: string;
  toInstitution: string;
  studentName: string;
  fromEnrolmentNo: string;
  fromProgramme: string;
  fromBatch: string;
  fromPeriodSeq: number;
  fromDivision: string | null;
  toDivision: string | null;
  toEnrolmentNo: string | null;
  toBatch: string | null;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decisionNote: string | null;
  passed: { subjectId: string; code: string; name: string; credits: number; grade: string | null; periodSeq: number }[];
  credits: { subjectId: string; code: string; name: string; fromSubjectCode: string; credits: number; grade: string | null }[];
}
type Option = { value: string; label: string };
const today = () => new Date().toISOString().slice(0, 10);
export const transferKinds: Option[] = [
  { value: 'division', label: 'Another division of the same batch' },
  { value: 'batch', label: 'Another batch or programme of this college' },
  { value: 'institution', label: 'Another college of the group' },
];

/** Starts a transfer for one enrolment. Division and batch moves happen at once; a move to another college waits for that college. */
export function TransferDialog({
  enrolment,
  onClose,
  onDone,
}: {
  enrolment: { id: string; enrolmentNo: string; batchId: string; institutionId: string; currentPeriodSeq: number } | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [divisions, setDivisions] = useState<Option[]>([]);
  const [batches, setBatches] = useState<Option[]>([]);
  const [colleges, setColleges] = useState<Option[]>([]);
  useEffect(() => {
    if (!enrolment) return;
    get<{ divisions: { id: string; code: string; status: string }[] }>(`/batches/${enrolment.batchId}`)
      .then((b) => setDivisions(b.divisions.filter((d) => d.status === 'active').map((d) => ({ value: d.id, label: `Division ${d.code}` }))))
      .catch(() => setDivisions([]));
    get<Page<{ id: string; code: string; name: string }>>(`/batches?institutionId=${enrolment.institutionId}&status=active&limit=200`)
      .then((r) => setBatches(r.data.filter((b) => b.id !== enrolment.batchId).map((b) => ({ value: b.id, label: `${b.code} · ${b.name}` }))))
      .catch(() => setBatches([]));
    get<Page<{ id: string; name: string }>>('/institutions?limit=200')
      .then((r) => setColleges(r.data.filter((i) => i.id !== enrolment.institutionId).map((i) => ({ value: i.id, label: i.name }))))
      .catch(() => setColleges([]));
  }, [enrolment]);
  if (!enrolment) return null;
  return (
    <FormDialog
      open
      title={`Transfer ${enrolment.enrolmentNo}`}
      intro={<p className="text-sm">A move to another batch or college closes this enrolment as transferred and opens a new one. The reason is kept in the history.</p>}
      submitLabel="Transfer"
      initial={{ kind: 'division', effectiveOn: today(), periodSeq: String(enrolment.currentPeriodSeq) }}
      fields={[
        { name: 'kind', label: 'Move to', type: 'select', required: true, options: transferKinds },
        { name: 'toDivisionId', label: 'Division', type: 'select', required: true, options: divisions, when: (v) => v.kind === 'division' },
        { name: 'batchId', label: 'Batch', type: 'select', required: true, options: batches, when: (v) => v.kind === 'batch' },
        { name: 'periodSeq', label: 'Joins in period', type: 'number', required: true, when: (v) => v.kind === 'batch' },
        { name: 'toInstitutionId', label: 'College', type: 'select', required: true, options: colleges, when: (v) => v.kind === 'institution' },
        { name: 'effectiveOn', label: 'From', type: 'date', required: true },
        { name: 'reason', label: 'Reason', required: true },
      ]}
      submit={(v) =>
        post(
          `/enrolments/${enrolment.id}/transfers`,
          v.kind === 'division'
            ? { kind: 'division', toDivisionId: v.toDivisionId, effectiveOn: v.effectiveOn, reason: v.reason.trim() }
            : v.kind === 'batch'
              ? { kind: 'batch', batchId: v.batchId, periodSeq: Number(v.periodSeq), effectiveOn: v.effectiveOn, reason: v.reason.trim() }
              : { kind: 'institution', toInstitutionId: v.toInstitutionId, effectiveOn: v.effectiveOn, reason: v.reason.trim() },
        )
      }
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/** The receiving college places an incoming student in a batch and chooses which passed subjects carry over. */
export function PlaceDialog({ transfer, onClose, onDone }: { transfer: Transfer | null; onClose: () => void; onDone: () => void }) {
  const [batches, setBatches] = useState<{ id: string; code: string; name: string; programmeVersionId: string }[]>([]);
  const [batchId, setBatchId] = useState('');
  const [divisions, setDivisions] = useState<Option[]>([]);
  const [divisionId, setDivisionId] = useState('');
  const [period, setPeriod] = useState('1');
  const [targets, setTargets] = useState<Option[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!transfer) return;
    setBatchId('');
    setMap({});
    setError(null);
    setPeriod(String(transfer.fromPeriodSeq));
    get<Page<{ id: string; code: string; name: string; programmeVersionId: string }>>(`/batches?institutionId=${transfer.toInstitutionId}&status=active&limit=200`)
      .then((r) => setBatches(r.data))
      .catch(() => setBatches([]));
  }, [transfer]);
  const batch = batches.find((b) => b.id === batchId);
  useEffect(() => {
    setDivisionId('');
    if (!batch) {
      setDivisions([]);
      setTargets([]);
      return;
    }
    get<{ divisions: { id: string; code: string; status: string }[] }>(`/batches/${batch.id}`)
      .then((b) => setDivisions(b.divisions.filter((d) => d.status === 'active').map((d) => ({ value: d.id, label: `Division ${d.code}` }))))
      .catch(() => setDivisions([]));
    get<{ periods: { label: string; subjects: { subjectId: string; code: string; name: string }[] }[] }>(`/programme-versions/${batch.programmeVersionId}/structure`)
      .then((s) => setTargets(s.periods.flatMap((p) => p.subjects.map((x) => ({ value: x.subjectId, label: `${x.code} · ${x.name} (${p.label})` })))))
      .catch(() => setTargets([]));
  }, [batch]);
  if (!transfer) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/transfers/${transfer.id}/accept`, {
        batchId, divisionId: divisionId || null, periodSeq: Number(period),
        credits: Object.entries(map).filter(([, to]) => to).map(([fromSubjectId, toSubjectId]) => ({ fromSubjectId, toSubjectId })),
      });
      onDone();
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open title={`Place ${transfer.studentName}`} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-sm">
          From {transfer.fromInstitution}, {transfer.fromProgramme} ({transfer.fromBatch}, period {transfer.fromPeriodSeq}). Reason: {transfer.reason}
        </p>
        <Field label="Batch" required>
          {(id) => (
            <Select id={id} required value={batchId} onChange={(e) => setBatchId(e.target.value)}>
              <option value="">Select…</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} · {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {divisions.length ? (
          <Field label="Division">
            {(id) => (
              <Select id={id} value={divisionId} onChange={(e) => setDivisionId(e.target.value)}>
                <option value="">None</option>
                {divisions.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Joins in period" required>
          {(id) => <Input id={id} type="number" min={1} max={40} required value={period} onChange={(e) => setPeriod(e.target.value)} />}
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Credits to carry over</legend>
          {!transfer.passed.length ? <p className="text-sm text-muted">No passed subjects in published results.</p> : null}
          {transfer.passed.map((s) => (
            <Field key={s.subjectId} label={`${s.code} · ${s.name} (${s.credits} credits${s.grade ? `, ${s.grade}` : ''}) counts as`}>
              {(id) => (
                <Select id={id} value={map[s.subjectId] ?? ''} disabled={!batch} onChange={(e) => setMap({ ...map, [s.subjectId]: e.target.value })}>
                  <option value="">Not carried over</option>
                  {targets.map((x) => (
                    <option key={x.value} value={x.value}>
                      {x.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ))}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!batchId}>
            Place student
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
