'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource, VersionBadge } from '@/components/academics';
import { Alert, Button, Dialog, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface ProgrammeOutcome {
  id: string;
  version: number;
  kind: 'PO' | 'PSO';
  code: string;
  statement: string;
}
interface CourseOutcome {
  id: string;
  version: number;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  code: string;
  statement: string;
  bloomLevel: string | null;
}
interface Outcomes {
  programmeVersion: { id: string; status: string; versionLabel: string };
  programmeOutcomes: ProgrammeOutcome[];
  courseOutcomes: CourseOutcome[];
  mappings: { coId: string; poId: string; strength: number }[];
}
interface Structure {
  programme: { id: string; code: string; name: string };
  periods: { label: string; subjects: { subjectId: string; code: string; name: string }[] }[];
}

const bloomLevels = ['remember', 'understand', 'apply', 'analyse', 'evaluate', 'create'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Programme outcomes (PO/PSO), course outcomes per subject, and the CO–PO mapping matrix of one programme version. */
export default function OutcomesPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const o = useResource<Outcomes>(`/programme-versions/${id}/outcomes`);
  const st = useResource<Structure>(`/programme-versions/${id}/structure`);
  const [dialog, setDialog] = useState<'po' | 'co' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const err = o.error ?? st.error;
  if (err) return <Alert>{err.status === 404 ? 'This programme version does not exist or is outside your access.' : errorText(err)}</Alert>;
  if (!o.data || !st.data) return <p className="text-sm text-muted">Loading…</p>;
  const { programmeVersion: pv, programmeOutcomes: pos, courseOutcomes: cos, mappings } = o.data;
  const canEdit = pv.status === 'draft' && can('acad.outcome.manage');
  const strength = new Map(mappings.map((m) => [`${m.coId}:${m.poId}`, m.strength]));
  const subjects = st.data.periods.flatMap((p) => p.subjects.map((x) => ({ ...x, period: p.label })));

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      o.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const setCell = (co: CourseOutcome, poId: string, value: number) => {
    const row = pos.map((p) => ({ poId: p.id, strength: p.id === poId ? value : (strength.get(`${co.id}:${p.id}`) ?? 0) })).filter((m) => m.strength > 0);
    setSaving(co.id);
    void run(async () => {
      await api('PUT', `/course-outcomes/${co.id}/mappings`, { body: { mappings: row } });
      // Show the saved row at once, so a quick change to the next cell builds on it rather than on the
      // matrix as it was before the reload lands (which would drop this change).
      o.setData((d) => d && { ...d, mappings: [...d.mappings.filter((m) => m.coId !== co.id), ...row.map((m) => ({ coId: co.id, poId: m.poId, strength: m.strength }))] });
    }).finally(() => setSaving(null));
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/programmes" className="text-brand hover:underline">
          Programmes
        </Link>{' '}
        /{' '}
        <Link href={`/programmes/${st.data.programme.id}`} className="text-brand hover:underline">
          {st.data.programme.name}
        </Link>{' '}
        /{' '}
        <Link href={`/programme-versions/${id}`} className="text-brand hover:underline">
          Version {pv.versionLabel}
        </Link>
      </p>
      <PageHeader
        title={`Outcomes · ${st.data.programme.code} ${pv.versionLabel}`}
        description="Programme outcomes, course outcomes for each subject, and how strongly each course outcome supports each programme outcome (1 low, 2 medium, 3 high)."
        actions={<VersionBadge status={pv.status} />}
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {pv.status !== 'draft' ? (
        <div className="mb-4">
          <Alert tone="info">This version is {pv.status}. Its outcomes and mappings can no longer change.</Alert>
        </div>
      ) : null}

      <section aria-label="Programme outcomes" className="mb-6 rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold text-navy">Programme outcomes</h2>
          {canEdit ? <Button variant="secondary" onClick={() => setDialog('po')}>Add programme outcome</Button> : null}
        </div>
        {pos.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">None yet.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {pos.map((p) => (
                <tr key={p.id} className="border-t border-line first:border-0">
                  <td className="w-24 px-4 py-2 font-mono text-xs">{p.code}</td>
                  <td className="w-16 px-4 py-2 text-muted">{p.kind}</td>
                  <td className="px-4 py-2">{p.statement}</td>
                  <td className="w-24 px-4 py-2 text-right">
                    {canEdit ? (
                      <Button variant="ghost" aria-label={`Delete ${p.code}`} onClick={() => void run(() => api('DELETE', `/programme-outcomes/${p.id}`, { ifMatch: p.version }))}>
                        Delete
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="Course outcomes" className="mb-6 rounded-lg border border-line bg-white">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold text-navy">Course outcomes</h2>
          {canEdit ? <Button variant="secondary" onClick={() => setDialog('co')}>Add course outcome</Button> : null}
        </div>
        {cos.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">None yet. Course outcomes belong to subjects in this version's curriculum.</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {cos.map((c) => (
                <tr key={c.id} className="border-t border-line first:border-0">
                  <td className="w-28 px-4 py-2 font-mono text-xs">{c.subjectCode}</td>
                  <td className="w-24 px-4 py-2 font-mono text-xs">{c.code}</td>
                  <td className="px-4 py-2">{c.statement}</td>
                  <td className="w-28 px-4 py-2 text-muted">{c.bloomLevel ? cap(c.bloomLevel) : '—'}</td>
                  <td className="w-24 px-4 py-2 text-right">
                    {canEdit ? (
                      <Button variant="ghost" aria-label={`Delete ${c.subjectCode} ${c.code}`} onClick={() => void run(() => api('DELETE', `/course-outcomes/${c.id}`, { ifMatch: c.version }))}>
                        Delete
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-label="CO-PO matrix" className="rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">CO–PO matrix</h2>
        {pos.length === 0 || cos.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">Add programme and course outcomes to map them.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="text-sm">
              <thead>
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Course outcome</th>
                  {pos.map((p) => (
                    <th key={p.id} className="px-2 py-2 text-center font-mono text-xs font-medium" title={p.statement}>
                      {p.code}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cos.map((c) => (
                  <tr key={c.id} className="border-t border-line">
                    <th scope="row" className="px-4 py-2 text-left font-mono text-xs font-normal" title={c.statement}>
                      {c.subjectCode} {c.code}
                    </th>
                    {pos.map((p) => {
                      const v = strength.get(`${c.id}:${p.id}`) ?? 0;
                      return (
                        <td key={p.id} className="px-2 py-1 text-center">
                          {canEdit ? (
                            <select
                              aria-label={`${c.subjectCode} ${c.code} to ${p.code}`}
                              className="rounded border border-line bg-white px-1 py-0.5"
                              value={v}
                              disabled={saving === c.id}
                              onChange={(e) => setCell(c, p.id, Number(e.target.value))}
                            >
                              <option value={0}>–</option>
                              <option value={1}>1</option>
                              <option value={2}>2</option>
                              <option value={3}>3</option>
                            </select>
                          ) : (
                            <span aria-label={`${c.subjectCode} ${c.code} to ${p.code}`}>{v || '–'}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <OutcomeDialog
        kind={dialog}
        subjects={subjects}
        onClose={() => setDialog(null)}
        save={(body) => post(dialog === 'co' ? `/programme-versions/${id}/course-outcomes` : `/programme-versions/${id}/programme-outcomes`, body)}
        onSaved={() => {
          setDialog(null);
          o.reload();
        }}
      />
    </div>
  );
}

function OutcomeDialog({
  kind,
  subjects,
  onClose,
  save,
  onSaved,
}: {
  kind: 'po' | 'co' | null;
  subjects: { subjectId: string; code: string; name: string; period: string }[];
  onClose: () => void;
  save: (body: Record<string, unknown>) => Promise<unknown>;
  onSaved: () => void;
}) {
  const blank = { poKind: 'PO', subjectId: '', code: '', statement: '', bloom: '' };
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<typeof kind>(null);
  if (kind !== last) {
    setLast(kind);
    setForm(blank);
    setError(null);
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save(
        kind === 'co'
          ? { subjectId: form.subjectId, code: form.code, statement: form.statement, bloomLevel: form.bloom || null }
          : { kind: form.poKind, code: form.code, statement: form.statement },
      );
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={kind !== null} title={kind === 'co' ? 'Add a course outcome' : 'Add a programme outcome'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {kind === 'co' ? (
          <Field label="Subject" required>
            {(fid) => (
              <Select id={fid} required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">{subjects.length ? 'Select a subject…' : 'Add subjects to the curriculum first'}</option>
                {subjects.map((x) => (
                  <option key={x.subjectId} value={x.subjectId}>
                    {x.code} · {x.name} ({x.period})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <Field label="Kind" required>
            {(fid) => (
              <Select id={fid} value={form.poKind} onChange={(e) => setForm({ ...form, poKind: e.target.value })}>
                <option value="PO">Programme outcome (PO)</option>
                <option value="PSO">Programme-specific outcome (PSO)</option>
              </Select>
            )}
          </Field>
        )}
        <Field label="Code" required hint={kind === 'co' ? 'e.g. CO1' : 'e.g. PO1 or PSO1'}>
          {(fid) => <Input id={fid} required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />}
        </Field>
        <Field label="Statement" required>
          {(fid) => <Textarea id={fid} required rows={3} value={form.statement} onChange={(e) => setForm({ ...form, statement: e.target.value })} />}
        </Field>
        {kind === 'co' ? (
          <Field label="Bloom's level">
            {(fid) => (
              <Select id={fid} value={form.bloom} onChange={(e) => setForm({ ...form, bloom: e.target.value })}>
                <option value="">Not set</option>
                {bloomLevels.map((b) => (
                  <option key={b} value={b}>
                    {cap(b)}
                  </option>
                ))}
              </Select>
            )}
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
