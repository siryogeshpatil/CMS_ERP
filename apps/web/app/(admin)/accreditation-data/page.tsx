'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type FrameworkRow, ordered, readyPercent, showValue, type Tally, ValueBadge, type Workspace } from '@/components/accreditation';
import { EvidenceDialog } from '@/components/evidence-dialog';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, type Page } from '@/lib/api';

type Row = Workspace['metrics'][number];
type FillResult = { filled: { code: string; value: number; detail: string }[]; skipped: { code: string; reason: string }[] };
const linkButton = 'rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-navy hover:bg-surface';

export default function AccreditationDataPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const fws = useResource<{ data: FrameworkRow[] }>(institutionId ? `/accreditation/frameworks?institutionId=${institutionId}` : null);
  const years = useResource<Page<{ id: string; label: string }>>(institutionId ? `/academic-years?institutionId=${institutionId}&limit=200` : null);
  const progs = useResource<Page<{ id: string; code: string; name: string }>>(institutionId ? `/programmes?institutionId=${institutionId}&limit=200` : null);
  const [pick, setPick] = useState({ versionId: '', yearId: '', programmeId: '' });
  const versions = (fws.data?.data ?? []).flatMap((f) => f.versions.filter((v) => v.status !== 'draft').map((v) => ({ ...v, framework: f })));
  const version = versions.find((v) => v.id === pick.versionId) ?? (versions.length === 1 ? versions[0] : undefined);
  const yearList = years.data?.data ?? [];
  const yearId = pick.yearId || (yearList.length === 1 ? yearList[0].id : '');
  const perProgramme = version?.framework.unit === 'programme';
  const ready = version && yearId && (!perProgramme || pick.programmeId);
  const path = ready
    ? `/accreditation/workspace?versionId=${version.id}&institutionId=${institutionId}&academicYearId=${yearId}${perProgramme ? `&programmeId=${pick.programmeId}` : ''}`
    : null;
  const ws = useResource<Workspace>(path);
  const d = ws.data && path && ws.data.version.id === version?.id && ws.data.academicYearId === yearId && ws.data.institutionId === institutionId ? ws.data : null;
  const [editing, setEditing] = useState<Row | null>(null);
  const [evidenceFor, setEvidenceFor] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filled, setFilled] = useState<FillResult | null>(null);
  const [filling, setFilling] = useState(false);
  const query = path ? path.slice(path.indexOf('?') + 1) : '';
  const fill = async () => {
    if (!d) return;
    setError(null);
    setFilled(null);
    setFilling(true);
    try {
      setFilled(
        await api<FillResult>('POST', '/accreditation/fill', {
          body: { versionId: d.version.id, institutionId: d.institutionId, academicYearId: d.academicYearId, ...(d.programmeId ? { programmeId: d.programmeId } : {}) },
        }),
      );
      ws.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFilling(false);
    }
  };
  const status = async (m: Row, to: 'finalise' | 'reopen') => {
    setError(null);
    try {
      await api('POST', `/accreditation/values/${m.value!.id}/${to}`, { ifMatch: m.value!.version });
      ws.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div>
      <PageHeader
        title="Accreditation data"
        description="Record each metric's value for the academic year, attach the evidence that proves it, and finalise it. Readiness counts metrics with a final value and evidence."
      />
      {picker}
      {fws.error ? <Alert>{errorText(fws.error)}</Alert> : null}
      {institutionId && fws.data && !versions.length ? <EmptyState title="No published accreditation framework for this institution yet" /> : null}
      {versions.length ? (
        <div className="mb-4 grid max-w-3xl gap-3 sm:grid-cols-3">
          <Field label="Framework version">
            {(id) => (
              <Select id={id} value={version?.id ?? ''} onChange={(e) => setPick({ ...pick, versionId: e.target.value })}>
                <option value="">Select…</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.framework.code} · {v.label}
                    {v.status === 'retired' ? ' (retired)' : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Academic year">
            {(id) => (
              <Select id={id} value={yearId} onChange={(e) => setPick({ ...pick, yearId: e.target.value })}>
                <option value="">Select…</option>
                {yearList.map((y) => (
                  <option key={y.id} value={y.id}>
                    {y.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {perProgramme ? (
            <Field label="Programme">
              {(id) => (
                <Select id={id} value={pick.programmeId} onChange={(e) => setPick({ ...pick, programmeId: e.target.value })}>
                  <option value="">Select…</option>
                  {(progs.data?.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
        </div>
      ) : null}
      {ws.error ? <Alert>{errorText(ws.error)}</Alert> : null}
      {error ? (
        <Alert>
          <span className="whitespace-pre-line">{error}</span>
        </Alert>
      ) : null}
      {!path ? null : !d ? (
        ws.error ? null : <p className="text-sm text-muted">Loading…</p>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            {d.canManage && d.version.status === 'published' && d.metrics.some((m) => m.source) ? (
              <Button onClick={() => void fill()} disabled={filling}>
                {filling ? 'Filling…' : 'Fill from data'}
              </Button>
            ) : null}
            <a className={linkButton} href={`/api/v1/accreditation/export?${query}&format=xlsx`} download>
              Download Excel
            </a>
            <a className={linkButton} href={`/api/v1/accreditation/export?${query}&format=pdf`} download>
              Download PDF
            </a>
            <span className="text-sm text-muted">Attach these to the SSR, SAR or AQAR, or use them to check the figures before you submit.</span>
          </div>
          {filled ? (
            <div role="status" className="rounded-lg border border-line bg-white px-4 py-3 text-sm">
              <p className="font-medium text-navy">
                Filled {filled.filled.length} {filled.filled.length === 1 ? 'metric' : 'metrics'} from data as drafts. Check them, then finalise.
              </p>
              {filled.skipped.length ? (
                <ul className="mt-1 list-disc pl-5 text-muted">
                  {filled.skipped.map((x) => (
                    <li key={x.code}>
                      {x.code} was left as it is: {x.reason}.
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <section aria-label="Readiness">
            <h2 className="mb-2 text-lg font-semibold text-navy">Readiness</h2>
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2">Criterion</th>
                    <th className="px-4 py-2">Metrics</th>
                    <th className="px-4 py-2">With a value</th>
                    <th className="px-4 py-2">Final</th>
                    <th className="px-4 py-2">With evidence</th>
                    <th className="px-4 py-2">Ready</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.readiness.map((c) => (
                    <TallyRow key={c.criterionId} label={`${c.code} · ${c.title}`} t={c} />
                  ))}
                  <TallyRow label="All criteria" t={d.total} strong />
                </tbody>
              </table>
            </div>
          </section>
          {ordered(d.criteria).map((c) => {
            const rows = d.metrics.filter((m) => m.criterionId === c.id);
            if (!rows.length) return null;
            return (
              <section key={c.id} aria-label={`Criterion ${c.code}`}>
                <h3 className="mb-2 font-semibold text-navy">
                  {c.code} · {c.title}
                </h3>
                <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
                  {rows.map((m) => (
                    <li key={m.id} aria-label={`Metric ${m.code}`} className="flex flex-wrap items-start gap-3 px-4 py-3">
                      <span className="w-16 font-medium">{m.code}</span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <p>{m.title}</p>
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="whitespace-pre-line font-semibold">{showValue(m, m.value)}</span>
                          <ValueBadge v={m.value} />
                          {m.value?.status === 'final' && m.value.finalisedBy ? <span className="text-muted">by {m.value.finalisedBy}</span> : null}
                        </p>
                        {m.value?.notes ? <p className="text-muted">{m.value.notes}</p> : null}
                        <p className="text-muted">
                          Evidence:{' '}
                          {m.evidence.length
                            ? m.evidence.map((e, i) => (
                                <span key={e.id}>
                                  {i ? ', ' : ''}
                                  <a className="text-brand underline" href={e.url ?? `/api/v1/accreditation/evidence/${e.id}/file`} target={e.url ? '_blank' : undefined} rel="noreferrer">
                                    {e.title}
                                  </a>
                                </span>
                              ))
                            : 'none yet'}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {d.canManage && d.version.status === 'published' && m.value?.status !== 'final' ? (
                          <Button variant="secondary" onClick={() => setEditing(m)}>
                            {m.value ? 'Change' : 'Record'}
                          </Button>
                        ) : null}
                        {d.canManage && d.version.status === 'published' ? (
                          <Button variant="ghost" onClick={() => setEvidenceFor(m)}>
                            Add evidence
                          </Button>
                        ) : null}
                        {d.canVerify && m.value?.status === 'draft' && d.version.status === 'published' ? (
                          <Button variant="ghost" onClick={() => void status(m, 'finalise')}>
                            Finalise
                          </Button>
                        ) : null}
                        {d.canVerify && m.value?.status === 'final' ? (
                          <Button variant="ghost" onClick={() => void status(m, 'reopen')}>
                            Reopen
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          <ValueDialog
            metric={editing}
            base={{ institutionId: d.institutionId, academicYearId: d.academicYearId, programmeId: d.programmeId }}
            onClose={() => setEditing(null)}
            onDone={() => {
              setEditing(null);
              ws.reload();
            }}
          />
          <EvidenceDialog
            open={evidenceFor !== null}
            institutionId={d.institutionId}
            academicYearId={d.academicYearId}
            programmeId={d.programmeId}
            metrics={d.metrics}
            initialMetricIds={evidenceFor ? [evidenceFor.id] : []}
            onClose={() => setEvidenceFor(null)}
            onDone={() => {
              setEvidenceFor(null);
              ws.reload();
            }}
          />
        </div>
      )}
    </div>
  );
}

function TallyRow({ label, t, strong }: { label: string; t: Tally; strong?: boolean }) {
  return (
    <tr aria-label={label} className={strong ? 'font-semibold' : undefined}>
      <td className="px-4 py-2">{label}</td>
      <td className="px-4 py-2">{t.metrics}</td>
      <td className="px-4 py-2">{t.withValue}</td>
      <td className="px-4 py-2">{t.final}</td>
      <td className="px-4 py-2">{t.withEvidence}</td>
      <td className="px-4 py-2">
        {t.ready} ({readyPercent(t)}%)
      </td>
    </tr>
  );
}

function ValueDialog({
  metric,
  base,
  onClose,
  onDone,
}: {
  metric: Row | null;
  base: { institutionId: string; academicYearId: string; programmeId: string | null };
  onClose: () => void;
  onDone: () => void;
}) {
  const [v, setV] = useState({ value: '', notes: '' });
  const [last, setLast] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (metric !== last) {
    setLast(metric);
    if (metric) {
      setError(null);
      const x = metric.value;
      setV({
        value: !x ? '' : metric.valueType === 'yes_no' ? String(x.boolValue) : metric.valueType === 'text' ? (x.textValue ?? '') : String(x.numberValue ?? ''),
        notes: x?.notes ?? '',
      });
    }
  }
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!metric) return;
    setBusy(true);
    setError(null);
    try {
      const value = metric.valueType === 'yes_no' ? v.value === 'true' : metric.valueType === 'text' ? v.value : Number(v.value);
      await api('PUT', '/accreditation/values', {
        ifMatch: metric.value?.version,
        body: { ...base, metricId: metric.id, value, notes: v.notes.trim() },
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={metric !== null} title={metric ? `${metric.code} · value` : 'Value'} onClose={onClose} wide={metric?.valueType === 'text'}>
      <form onSubmit={save} className="space-y-4">
        {error ? (
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        ) : null}
        {metric ? <p className="text-sm">{metric.title}</p> : null}
        {metric?.description ? <p className="whitespace-pre-line text-sm text-muted">{metric.description}</p> : null}
        <Field label={metric?.valueType === 'percent' ? 'Value (%)' : metric?.unit ? `Value (${metric.unit})` : 'Value'} required>
          {(id) =>
            metric?.valueType === 'yes_no' ? (
              <Select id={id} required value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })}>
                <option value="">Select…</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            ) : metric?.valueType === 'text' ? (
              <Textarea id={id} required rows={8} maxLength={20000} value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })} />
            ) : (
              <Input
                id={id}
                type="number"
                step="any"
                required
                min={metric?.valueType === 'percent' ? 0 : undefined}
                max={metric?.valueType === 'percent' ? 100 : undefined}
                value={v.value}
                onChange={(e) => setV({ ...v, value: e.target.value })}
              />
            )
          }
        </Field>
        <Field label="Notes" hint="Where the figure comes from">
          {(id) => <Input id={id} maxLength={2000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
