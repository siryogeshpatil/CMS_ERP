'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { fmt, LevelBadge, type Rules, type SchemeRow } from '@/components/attainment';
import { Alert, Button, Dialog, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Outcome {
  id: string;
  kind: string;
  code: string;
  statement: string;
  mappedCos: number;
  direct: number | null;
  indirect: { id: string; version: number; level: number; source: string } | null;
  final: number | null;
  met: boolean | null;
}
interface Report {
  programmeVersionId: string;
  academicYearId: string;
  programmeLabel: string;
  programmeName: string;
  yearLabel: string;
  rules: (Rules & { version: number }) | null;
  subjects: { schemeId: string; subjectCode: string; subjectName: string; cos: { id: string; code: string; level: number | null }[] }[];
  outcomes: Outcome[];
  frozen: { id: string; version: number; at: string; by: string | null; reason: string | null } | null;
  live?: boolean;
}

export default function PoAttainmentPage() {
  const { can } = useSession();
  const schemes = useResource<{ data: SchemeRow[] }>('/attainment/schemes');
  const [chosen, setChosen] = useState('');
  const [editing, setEditing] = useState<Outcome | null>(null);
  const [showLive, setShowLive] = useState(false);
  const [freezing, setFreezing] = useState<'freeze' | 'unfreeze' | null>(null);
  // Programme and year pairs that have approved schemes.
  const pairs = [...new Map((schemes.data?.data ?? []).map((s) => [`${s.programmeVersionId}|${s.academicYearId}`, s])).values()];
  const key = chosen || (pairs.length === 1 ? `${pairs[0].programmeVersionId}|${pairs[0].academicYearId}` : '');
  const [pv, year] = key ? key.split('|') : ['', ''];
  const r = useResource<Report>(key ? `/attainment/programme?programmeVersionId=${pv}&academicYearId=${year}${showLive ? '&live=true' : ''}` : null);
  const d = r.data && r.data.programmeVersionId === pv && r.data.academicYearId === year ? r.data : null;
  const manage = can('obe.settings.manage');
  return (
    <div>
      <PageHeader
        title="PO attainment"
        description="Programme outcomes and programme-specific outcomes, from the attainment of the course outcomes mapped to them (weighted by the CO–PO matrix) and indirect attainment from surveys."
      />
      {schemes.error ? <Alert>{errorText(schemes.error)}</Alert> : null}
      {schemes.data && !pairs.length ? <EmptyState title="No approved assessment schemes yet" /> : null}
      {pairs.length ? (
        <div className="mb-4 max-w-md">
          <Field label="Programme and year">
            {(id) => (
              <Select id={id} value={key} onChange={(e) => setChosen(e.target.value)}>
                <option value="">Select…</option>
                {pairs.map((p) => (
                  <option key={`${p.programmeVersionId}|${p.academicYearId}`} value={`${p.programmeVersionId}|${p.academicYearId}`}>
                    {p.programmeLabel} · {p.yearLabel}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      ) : null}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!key ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !d.rules ? (
        <Alert tone="info">
          The institution has not set its attainment rules yet. <Link href="/attainment-rules" className="underline">Set them</Link>.
        </Alert>
      ) : (
        <div className="space-y-6">
          <p className="text-sm text-muted">
            Direct attainment counts {d.rules.poDirectWeight ?? 0}% and indirect {100 - (d.rules.poDirectWeight ?? 0)}%; while no indirect level is recorded, direct attainment alone is shown. Target level{' '}
            {d.rules.targetLevel}.
          </p>
          <section aria-label="Freezing for accreditation" className="space-y-2">
            {d.frozen ? (
              <Alert tone="info">
                Frozen for accreditation on {new Date(d.frozen.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                {d.frozen.by ? ` by ${d.frozen.by}` : ''}
                {d.frozen.reason ? ` (${d.frozen.reason})` : ''}.{' '}
                {d.live
                  ? 'You are seeing live figures, which may differ from the frozen ones.'
                  : 'These are the figures as they were then; the mappings and indirect levels of this year are locked.'}
              </Alert>
            ) : (
              <p className="text-sm text-muted">Freeze this year once its figures are final, to keep them as they are for accreditation.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {d.frozen ? (
                <Button variant="secondary" onClick={() => setShowLive(!d.live)}>
                  {d.live ? 'Show frozen figures' : 'Show live figures'}
                </Button>
              ) : null}
              {manage ? (
                <Button variant={d.frozen ? 'danger' : 'primary'} onClick={() => setFreezing(d.frozen ? 'unfreeze' : 'freeze')}>
                  {d.frozen ? 'Unfreeze' : 'Freeze this year'}
                </Button>
              ) : null}
            </div>
          </section>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Outcome</th>
                  <th className="px-4 py-2">COs mapped</th>
                  <th className="px-4 py-2">Direct</th>
                  <th className="px-4 py-2">Indirect</th>
                  <th className="px-4 py-2">Attainment</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.outcomes.map((o) => (
                  <tr key={o.id} aria-label={o.code}>
                    <td className="px-4 py-2">
                      <span className="font-medium">{o.code}</span>
                      <p className="text-muted">{o.statement}</p>
                    </td>
                    <td className="px-4 py-2">{o.mappedCos}</td>
                    <td className="px-4 py-2">{fmt(o.direct)}</td>
                    <td className="px-4 py-2">
                      {o.indirect ? (
                        <>
                          {o.indirect.level}
                          <p className="text-muted">{o.indirect.source}</p>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <span className="mr-2 font-semibold">{fmt(o.final)}</span>
                      {o.final !== null ? <LevelBadge level={o.final} met={o.met} /> : <LevelBadge level={null} met={null} />}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {manage && !d.frozen ? (
                        <Button variant="secondary" onClick={() => setEditing(o)}>
                          Indirect
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <section aria-label="Course outcomes by subject">
            <h2 className="mb-2 text-lg font-semibold text-navy">Course outcomes by subject</h2>
            <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
              {d.subjects.map((s) => (
                <li key={s.schemeId} className="flex flex-wrap items-center gap-3 px-4 py-2">
                  <Link href={`/co-attainment/${s.schemeId}`} className="font-medium text-brand underline">
                    {s.subjectCode} · {s.subjectName}
                  </Link>
                  <span className="text-muted">{s.cos.length ? s.cos.map((c) => `${c.code}: ${c.level ?? '—'}`).join(' · ') : 'No course outcomes'}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
      {d ? (
        <FreezeDialog
          mode={freezing}
          report={d}
          onClose={() => setFreezing(null)}
          onDone={() => {
            setFreezing(null);
            setShowLive(false);
            r.reload();
          }}
        />
      ) : null}
      {d ? (
        <IndirectDialog
          outcome={editing}
          academicYearId={d.academicYearId}
          max={d.rules?.levels.length ?? 3}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            r.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function FreezeDialog({ mode, report, onClose, onDone }: { mode: 'freeze' | 'unfreeze' | null; report: Report; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<typeof mode>(null);
  if (mode !== last) {
    setLast(mode);
    setReason('');
    setError(null);
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'freeze') {
        await api('POST', '/attainment/freezes', {
          body: { programmeVersionId: report.programmeVersionId, academicYearId: report.academicYearId, ...(reason.trim() ? { reason: reason.trim() } : {}) },
        });
      } else if (report.frozen) {
        await api('POST', `/attainment/freezes/${report.frozen.id}/unfreeze`, { body: { reason: reason.trim() }, ifMatch: report.frozen.version });
      }
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={mode !== null} title={mode === 'unfreeze' ? 'Unfreeze attainment' : `Freeze ${report.programmeLabel} · ${report.yearLabel}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-sm text-muted">
          {mode === 'unfreeze'
            ? 'Live figures will be shown again and this year’s mappings and indirect levels can change. The freeze stays in the history with your reason.'
            : 'The CO and PO attainment shown now is kept for accreditation, and this year’s mappings and indirect levels are locked until someone unfreezes it.'}
        </p>
        <Field label={mode === 'unfreeze' ? 'Why unfreeze?' : 'Reason (optional)'} required={mode === 'unfreeze'}>
          {(id) => <Input id={id} required={mode === 'unfreeze'} minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant={mode === 'unfreeze' ? 'danger' : 'primary'} busy={busy}>
            {mode === 'unfreeze' ? 'Unfreeze' : 'Freeze'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function IndirectDialog({ outcome, academicYearId, max, onClose, onDone }: { outcome: Outcome | null; academicYearId: string; max: number; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ level: '', source: '' });
  const [last, setLast] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (outcome !== last) {
    setLast(outcome);
    if (outcome) {
      setError(null);
      setV({ level: outcome.indirect ? String(outcome.indirect.level) : '', source: outcome.indirect?.source ?? '' });
    }
  }
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={outcome !== null} title={outcome ? `Indirect attainment of ${outcome.code}` : 'Indirect attainment'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (outcome) void run(() => api('PUT', '/attainment/po-indirect', { body: { poId: outcome.id, academicYearId, level: Number(v.level), source: v.source.trim() } }));
        }}
        className="space-y-4"
      >
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-sm text-muted">The level from indirect evidence for this year, such as a programme exit survey, alumni or employer feedback.</p>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Level" required>
            {(id) => <Input id={id} type="number" min={0} max={max} step="0.01" required value={v.level} onChange={(e) => setV({ ...v, level: e.target.value })} />}
          </Field>
          <div className="col-span-2">
            <Field label="Source" required>
              {(id) => <Input id={id} required minLength={3} maxLength={300} value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })} />}
            </Field>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          {outcome?.indirect ? (
            <Button
              type="button"
              variant="danger"
              busy={busy}
              onClick={() => void run(() => api('DELETE', `/attainment/po-indirect/${outcome.indirect!.id}`, { ifMatch: outcome.indirect!.version }))}
            >
              Remove
            </Button>
          ) : null}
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
