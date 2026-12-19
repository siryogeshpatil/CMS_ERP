'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ConfirmAction, errorText, structureLabels, useResource, VersionBadge } from '@/components/academics';
import { FormDialog } from '@/components/form-dialog';
import { ImportButton } from '@/components/imports';
import { StatusBadge } from '@/components/resource';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select } from '@/components/ui';
import { api, get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface CurriculumRow {
  id: string;
  version: number;
  subjectId: string;
  code: string;
  name: string;
  subjectType: string;
  isElective: boolean;
  electiveGroup: string | null;
  effectiveCredits: number;
}
interface Period {
  id: string;
  version: number;
  seqNo: number;
  label: string;
  creditsRequired: number | null;
  subjects: CurriculumRow[];
  coreCredits: number;
}
interface Structure {
  programme: { id: string; code: string; name: string; institutionId: string };
  programmeVersion: {
    id: string;
    version: number;
    versionLabel: string;
    status: string;
    structureType: string;
    periodCount: number;
    durationValue: number;
    durationUnit: string;
    minCredits: number;
    appliesFromBatch: number;
    appliesToBatch: number | null;
  };
  periods: Period[];
}

export default function ProgrammeVersionPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const s = useResource<Structure>(`/programme-versions/${id}/structure`);
  const [adding, setAdding] = useState<Period | null>(null);
  const [addingPeriod, setAddingPeriod] = useState(false);
  const [addingBatch, setAddingBatch] = useState(false);
  const batches = useResource<Page<{ id: string; code: string; name: string; admissionYear: number; status: string }>>(
    `/batches?programmeVersionId=${id}&limit=200`,
  );
  const [error, setError] = useState<string | null>(null);

  if (s.error) return <Alert>{s.error.status === 404 ? 'This programme version does not exist or is outside your access.' : errorText(s.error)}</Alert>;
  if (!s.data) return <p className="text-sm text-muted">Loading…</p>;
  const { programme, programmeVersion: pv, periods } = s.data;
  const draft = pv.status === 'draft';
  const canEdit = draft && can('acad.programme.manage');
  const total = periods.reduce((t, p) => t + p.coreCredits, 0);
  const empty = periods.filter((p) => p.subjects.length === 0).map((p) => p.label);
  const missing = Array.from({ length: pv.periodCount }, (_, i) => i + 1).filter((n) => !periods.some((p) => p.seqNo === n));

  const remove = async (row: CurriculumRow) => {
    setError(null);
    try {
      await api('DELETE', `/curriculum-subjects/${row.id}`, { ifMatch: row.version });
      s.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/programmes" className="text-brand hover:underline">
          Programmes
        </Link>{' '}
        /{' '}
        <Link href={`/programmes/${programme.id}`} className="text-brand hover:underline">
          {programme.name}
        </Link>
      </p>
      <PageHeader
        title={`${programme.code} · version ${pv.versionLabel}`}
        description={`${pv.periodCount} × ${structureLabels[pv.structureType] ?? pv.structureType} · ${pv.durationValue} ${pv.durationUnit} · batches ${pv.appliesFromBatch}${pv.appliesToBatch ? `–${pv.appliesToBatch}` : ' onwards'} · minimum ${pv.minCredits} credits`}
        actions={
          <div className="flex items-center gap-2">
            <VersionBadge status={pv.status} />
            <Link
              href={`/programme-versions/${id}/outcomes`}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand/10"
            >
              Outcomes
            </Link>
            {canEdit ? <ImportButton template="SB-v1" context={{ programmeVersionId: id }} title="Import subjects and curriculum from Excel" onDone={s.reload} /> : null}
            {draft && can('acad.programme.publish') ? (
              <ConfirmAction
                label="Publish"
                title="Publish this programme version?"
                message={
                  <>
                    <p>Its structure and curriculum will be frozen, and students can be admitted to it. Changes later need a new version.</p>
                    {empty.length ? (
                      <p className="mt-2 font-medium text-danger">
                        {empty.join(', ')} {empty.length === 1 ? 'has' : 'have'} no subjects yet and will stay empty.
                      </p>
                    ) : null}
                  </>
                }
                run={(reason) => api('POST', `/programme-versions/${id}/publish`, { ifMatch: pv.version, reason, body: {} })}
                onDone={s.reload}
              />
            ) : null}
            {pv.status === 'published' && can('acad.programme.publish') ? (
              <ConfirmAction
                label="Retire"
                danger
                title="Retire this programme version?"
                message="No new batches can be admitted to it. Students already on it are not affected."
                run={(reason) => api('POST', `/programme-versions/${id}/retire`, { ifMatch: pv.version, reason, body: {} })}
                onDone={s.reload}
              />
            ) : null}
          </div>
        }
      />
      {error ? <div className="mb-4"><Alert><span className="whitespace-pre-line">{error}</span></Alert></div> : null}
      {draft && missing.length ? (
        <div className="mb-4">
          <Alert tone="warning">
            Periods {missing.join(', ')} are not defined yet. All {pv.periodCount} periods are needed before publishing.
            {canEdit ? (
              <Button variant="secondary" className="ml-3" onClick={() => setAddingPeriod(true)}>
                Add a period
              </Button>
            ) : null}
          </Alert>
        </div>
      ) : null}
      {!draft ? <div className="mb-4"><Alert tone="info">This version is {pv.status}. Its structure can no longer change.</Alert></div> : null}
      <p className="mb-4 text-sm text-muted">Core credits across all periods: {total}</p>
      <div className="space-y-4">
        {periods.map((p) => (
          <section key={p.id} aria-label={p.label} className="rounded-lg border border-line bg-white">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h2 className="font-semibold text-navy">{p.label}</h2>
              <div className="flex items-center gap-3 text-sm text-muted">
                <span>
                  {p.coreCredits} core credits{p.creditsRequired !== null ? ` · needs ${p.creditsRequired}` : ''}
                </span>
                {canEdit ? (
                  <Button variant="secondary" onClick={() => setAdding(p)}>
                    Add subject
                  </Button>
                ) : null}
              </div>
            </div>
            {p.subjects.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted">No subjects yet.</p>
            ) : (
              <table className="w-full text-sm">
                <tbody>
                  {p.subjects.map((c) => (
                    <tr key={c.id} className="border-t border-line first:border-0">
                      <td className="w-32 px-4 py-2 font-mono text-xs">{c.code}</td>
                      <td className="px-4 py-2">{c.name}</td>
                      <td className="px-4 py-2 text-muted">{c.isElective ? `Elective${c.electiveGroup ? ` · ${c.electiveGroup}` : ''}` : 'Core'}</td>
                      <td className="w-24 px-4 py-2">{c.effectiveCredits} cr</td>
                      <td className="w-24 px-4 py-2 text-right">
                        {canEdit ? (
                          <Button variant="ghost" aria-label={`Remove ${c.code} from ${p.label}`} onClick={() => void remove(c)}>
                            Remove
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        ))}
      </div>
      {pv.status !== 'draft' ? (
        <section aria-label="Batches" className="mt-6 rounded-lg border border-line bg-white">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 className="font-semibold text-navy">Batches</h2>
            {pv.status === 'published' && can('acad.batch.manage') ? (
              <Button variant="secondary" onClick={() => setAddingBatch(true)}>
                New batch
              </Button>
            ) : null}
          </div>
          {!batches.data?.data.length ? (
            <p className="px-4 py-3 text-sm text-muted">No batches yet. Add one for each admission year.</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {batches.data.data.map((b) => (
                  <tr key={b.id} className="border-t border-line first:border-0">
                    <td className="px-4 py-2">
                      <Link href={`/batches/${b.id}`} className="font-medium text-brand hover:underline">
                        {b.code}
                      </Link>
                    </td>
                    <td className="px-4 py-2">{b.name}</td>
                    <td className="px-4 py-2">Admitted {b.admissionYear}</td>
                    <td className="w-28 px-4 py-2">
                      <StatusBadge value={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
      <FormDialog
        open={addingBatch}
        title="New batch"
        submitLabel="Create"
        initial={{ admissionYear: String(new Date().getFullYear()) }}
        fields={[
          { name: 'code', label: 'Code', required: true, hint: 'e.g. BCOM-2026' },
          { name: 'name', label: 'Name', required: true },
          { name: 'admissionYear', label: 'Admission year', type: 'number', required: true },
        ]}
        submit={(v) => post('/batches', { programmeVersionId: id, code: v.code.trim(), name: v.name.trim(), admissionYear: Number(v.admissionYear) })}
        onClose={() => setAddingBatch(false)}
        onDone={() => {
          setAddingBatch(false);
          batches.reload();
        }}
      />
      <AddSubjectDialog
        period={adding}
        institutionId={programme.institutionId}
        taken={new Set(adding?.subjects.map((x) => x.subjectId) ?? [])}
        onClose={() => setAdding(null)}
        onAdded={() => {
          setAdding(null);
          s.reload();
        }}
      />
      <AddPeriodDialog
        open={addingPeriod}
        versionId={id}
        nextSeq={missing[0] ?? 1}
        onClose={() => setAddingPeriod(false)}
        onAdded={() => {
          setAddingPeriod(false);
          s.reload();
        }}
      />
    </div>
  );
}

function AddSubjectDialog({
  period,
  institutionId,
  taken,
  onClose,
  onAdded,
}: {
  period: Period | null;
  institutionId: string;
  taken: Set<string>;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [subjects, setSubjects] = useState<{ id: string; code: string; name: string; credits: number }[] | null>(null);
  const [subjectId, setSubjectId] = useState('');
  const [elective, setElective] = useState(false);
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!period) return;
    setSubjectId('');
    setElective(false);
    setGroup('');
    setError(null);
    get<Page<{ id: string; code: string; name: string; credits: number }>>(`/subjects?institutionId=${institutionId}&status=active&limit=200`)
      .then((r) => setSubjects(r.data))
      .catch((e) => setError(errorText(e)));
  }, [period, institutionId]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!period) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/programme-periods/${period.id}/subjects`, { subjectId, isElective: elective, electiveGroup: elective && group ? group : null });
      onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const available = subjects?.filter((x) => !taken.has(x.id)) ?? null;
  return (
    <Dialog open={!!period} title={`Add a subject to ${period?.label ?? ''}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <Field label="Subject" required>
          {(id) => (
            <Select id={id} required value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="">{available === null ? 'Loading…' : available.length ? 'Select a subject…' : 'No more subjects; add them under Subjects'}</option>
              {available?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.code} · {x.name} ({x.credits} cr)
                </option>
              ))}
            </Select>
          )}
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={elective} onChange={(e) => setElective(e.target.checked)} />
          Elective
        </label>
        {elective ? (
          <Field label="Elective group" hint="Students choose among subjects in the same group, e.g. Language">
            {(id) => <Input id={id} value={group} onChange={(e) => setGroup(e.target.value)} />}
          </Field>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AddPeriodDialog({ open, versionId, nextSeq, onClose, onAdded }: { open: boolean; versionId: string; nextSeq: number; onClose: () => void; onAdded: () => void }) {
  const [seqNo, setSeqNo] = useState(String(nextSeq));
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setSeqNo(String(nextSeq));
      setLabel('');
      setError(null);
    }
  }, [open, nextSeq]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await post(`/programme-versions/${versionId}/periods`, { seqNo: Number(seqNo), label });
      onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} title="Add a period" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <Field label="Number" required>
          {(id) => <Input id={id} type="number" min={1} required value={seqNo} onChange={(e) => setSeqNo(e.target.value)} />}
        </Field>
        <Field label="Name" required hint="e.g. Year 1, Module A">
          {(id) => <Input id={id} required value={label} onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
