'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { errorText, structureLabels, useResource, VersionBadge } from '@/components/academics';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { get, type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Programme {
  id: string;
  code: string;
  name: string;
  groupId: string;
  institutionId: string;
}
interface ProgrammeVersion {
  id: string;
  versionLabel: string;
  structureType: string;
  periodCount: number;
  durationValue: number;
  durationUnit: string;
  minCredits: number;
  appliesFromBatch: number;
  appliesToBatch: number | null;
  status: string;
  regulationVersionId: string;
}
interface RegOption {
  id: string;
  label: string;
  allowed: string[];
}


export default function ProgrammePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const prog = useResource<Programme>(`/programmes/${id}`);
  const versions = useResource<Page<ProgrammeVersion>>(`/programme-versions?programmeId=${id}&limit=100`);
  const [creating, setCreating] = useState(false);

  if (prog.error) return <Alert>{prog.error.status === 404 ? 'This programme does not exist or is outside your access.' : errorText(prog.error)}</Alert>;
  if (!prog.data) return <p className="text-sm text-muted">Loading…</p>;
  const list = versions.data?.data ?? [];

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/programmes" className="text-brand hover:underline">
          Programmes
        </Link>
      </p>
      <PageHeader
        title={prog.data.name}
        description={`${prog.data.code} · each version fixes the structure, duration, regulation and curriculum for a range of admission batches`}
        actions={can('acad.programme.manage') ? <Button onClick={() => setCreating(true)}>New version</Button> : undefined}
      />
      {list.length === 0 ? (
        <EmptyState title="No versions yet">Create the first version to define semesters or years and the subjects in each.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-muted">
              <tr>
                <th className="px-4 py-3 font-medium">Version</th>
                <th className="px-4 py-3 font-medium">Structure</th>
                <th className="px-4 py-3 font-medium">Duration</th>
                <th className="px-4 py-3 font-medium">Batches</th>
                <th className="px-4 py-3 font-medium">Min credits</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id} className="border-t border-line">
                  <td className="px-4 py-3 font-medium">{v.versionLabel}</td>
                  <td className="px-4 py-3">
                    {v.periodCount} × {structureLabels[v.structureType] ?? v.structureType}
                  </td>
                  <td className="px-4 py-3">
                    {v.durationValue} {v.durationUnit}
                  </td>
                  <td className="px-4 py-3">
                    {v.appliesFromBatch}
                    {v.appliesToBatch ? `–${v.appliesToBatch}` : ' onwards'}
                  </td>
                  <td className="px-4 py-3">{v.minCredits}</td>
                  <td className="px-4 py-3">
                    <VersionBadge status={v.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link className="font-medium text-brand hover:underline" href={`/programme-versions/${v.id}`}>
                      Structure
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewVersionDialog
        open={creating}
        programme={prog.data}
        onClose={() => setCreating(false)}
        onCreated={(vid) => router.push(`/programme-versions/${vid}`)}
      />
    </div>
  );
}

function NewVersionDialog({ open, programme, onClose, onCreated }: { open: boolean; programme: Programme; onClose: () => void; onCreated: (id: string) => void }) {
  const [regs, setRegs] = useState<RegOption[] | null>(null);
  const [form, setForm] = useState({
    versionLabel: '',
    regulationVersionId: '',
    structureType: 'semester',
    periodCount: '6',
    durationValue: '3',
    durationUnit: 'years',
    minCredits: '0',
    appliesFromBatch: String(new Date().getFullYear()),
    appliesToBatch: '',
    periodLabel: 'Semester',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    if (!open) return;
    setError(null);
    Promise.all([
      get<Page<{ id: string; name: string; code: string }>>(`/regulations?groupId=${programme.groupId}&limit=200`),
      get<Page<{ id: string; regulationId: string; versionNo: number; status: string; rules: { structure: { allowed: string[] } } }>>(
        `/regulation-versions?limit=200`,
      ),
    ])
      .then(([r, v]) => {
        const names = new Map(r.data.map((x) => [x.id, x.name]));
        setRegs(
          v.data
            .filter((x) => x.status !== 'retired' && names.has(x.regulationId))
            .map((x) => ({
              id: x.id,
              label: `${names.get(x.regulationId)} · version ${x.versionNo}${x.status === 'draft' ? ' (draft)' : ''}`,
              allowed: x.rules.structure.allowed,
            })),
        );
      })
      .catch((e) => setError(errorText(e)));
  }, [open, programme.groupId]);

  const chosen = regs?.find((r) => r.id === form.regulationVersionId);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const v = await post<{ id: string }>('/programme-versions', {
        programmeId: programme.id,
        versionLabel: form.versionLabel,
        regulationVersionId: form.regulationVersionId,
        structureType: form.structureType,
        periodCount: Number(form.periodCount),
        durationValue: Number(form.durationValue),
        durationUnit: form.durationUnit,
        minCredits: Number(form.minCredits || 0),
        appliesFromBatch: Number(form.appliesFromBatch),
        appliesToBatch: form.appliesToBatch ? Number(form.appliesToBatch) : null,
        periodLabel: form.periodLabel || undefined,
      });
      onCreated(v.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} title="New programme version" onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Version label" required hint="Usually the syllabus year, e.g. 2026">
            {(id) => <Input id={id} required value={form.versionLabel} onChange={set('versionLabel')} />}
          </Field>
          <Field label="Regulation" required>
            {(id) => (
              <Select id={id} required value={form.regulationVersionId} onChange={set('regulationVersionId')}>
                <option value="">{regs === null ? 'Loading…' : regs.length ? 'Select a regulation version…' : 'No regulation versions yet'}</option>
                {regs?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Structure" required hint={chosen ? `This regulation allows: ${chosen.allowed.map((a) => structureLabels[a] ?? a).join(', ')}` : undefined}>
            {(id) => (
              <Select id={id} value={form.structureType} onChange={set('structureType')}>
                {Object.entries(structureLabels).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Number of periods" required hint="e.g. 6 semesters or 3 years">
            {(id) => <Input id={id} type="number" min={1} max={40} required value={form.periodCount} onChange={set('periodCount')} />}
          </Field>
          <Field label="Period name" hint="Periods are created as “Semester 1”, “Semester 2”… Leave empty to add them yourself">
            {(id) => <Input id={id} value={form.periodLabel} onChange={set('periodLabel')} />}
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Duration" required>
              {(id) => <Input id={id} type="number" min={0.25} step="any" required value={form.durationValue} onChange={set('durationValue')} />}
            </Field>
            <Field label="Unit" required>
              {(id) => (
                <Select id={id} value={form.durationUnit} onChange={set('durationUnit')}>
                  <option value="years">Years</option>
                  <option value="months">Months</option>
                  <option value="weeks">Weeks</option>
                  <option value="hours">Hours</option>
                </Select>
              )}
            </Field>
          </div>
          <Field label="Minimum credits to complete" hint="0 if the programme does not use credits">
            {(id) => <Input id={id} type="number" min={0} step="any" value={form.minCredits} onChange={set('minCredits')} />}
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="First batch" required>
              {(id) => <Input id={id} type="number" required value={form.appliesFromBatch} onChange={set('appliesFromBatch')} />}
            </Field>
            <Field label="Last batch" hint="Empty = still current">
              {(id) => <Input id={id} type="number" value={form.appliesToBatch} onChange={set('appliesToBatch')} />}
            </Field>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Create draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
