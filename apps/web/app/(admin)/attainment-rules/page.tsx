'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import type { Rules } from '@/components/attainment';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Button, Field, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

type Settings = Rules & { institutionId: string };

export default function AttainmentRulesPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const r = useResource<Settings>(institutionId ? `/attainment/settings?institutionId=${institutionId}` : null);
  const d = r.data?.institutionId === institutionId ? r.data : null;
  // The form remounts with the saved version, so the confirmation lives here.
  const [saved, setSaved] = useState(false);
  return (
    <div>
      <PageHeader
        title="Attainment rules"
        description="How course and programme outcome attainment is worked out for this institution: the marks a student needs, the attainment levels, the target, and how much direct and indirect evidence count."
      />
      {picker}
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!institutionId ? null : !d ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <Form
          key={d.version ?? 0}
          d={d}
          saved={saved}
          onSaved={() => {
            setSaved(true);
            r.reload();
          }}
        />
      )}
    </div>
  );
}

function Form({ d, saved, onSaved }: { d: Settings; saved: boolean; onSaved: () => void }) {
  const { can } = useSession();
  // A new institution starts from the levels commonly used for NBA; every value can be changed.
  const [v, setV] = useState({
    targetPercent: String(d.targetPercent ?? 60),
    levels: (d.levels.length ? d.levels : [{ level: 1, minPercent: 40 }, { level: 2, minPercent: 60 }, { level: 3, minPercent: 80 }]).map((l) => String(l.minPercent)),
    targetLevel: String(d.targetLevel ?? 2),
    poDirectWeight: String(d.poDirectWeight ?? 80),
    internalWeight: d.headWeights?.internal === undefined ? '' : String(d.headWeights.internal),
    externalWeight: d.headWeights?.external === undefined ? '' : String(d.headWeights.external),
    coDirectWeight: d.coDirectWeight === null || d.coDirectWeight === undefined ? '' : String(d.coDirectWeight),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manage = can('obe.settings.manage');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // Heads other than internal and external keep the weights they were given.
    const heads: Record<string, number> = Object.fromEntries(Object.entries(d.headWeights ?? {}).filter(([h]) => h !== 'internal' && h !== 'external'));
    if (v.internalWeight.trim()) heads.internal = Number(v.internalWeight);
    if (v.externalWeight.trim()) heads.external = Number(v.externalWeight);
    try {
      await api('PUT', '/attainment/settings', {
        body: {
          institutionId: d.institutionId, targetPercent: Number(v.targetPercent), levels: v.levels.map((p, i) => ({ level: i + 1, minPercent: Number(p) })),
          targetLevel: Number(v.targetLevel), poDirectWeight: Number(v.poDirectWeight),
          headWeights: Object.keys(heads).length ? heads : null,
          coDirectWeight: v.coDirectWeight.trim() ? Number(v.coDirectWeight) : null,
        },
        ifMatch: d.version ?? undefined,
      });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} aria-label="Attainment rules" className="max-w-2xl space-y-4 rounded-lg border border-line bg-white p-4">
      {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : saved ? <Alert tone="success">Saved</Alert> : null}
      {d.version === null ? <Alert tone="info">No rules are set yet, so no attainment is worked out. Check the values below and save them.</Alert> : null}
      <Field label="Marks a student needs to attain an outcome (%)" required hint="Of the marks of the assessments mapped to that outcome.">
        {(id) => <Input id={id} type="number" min={1} max={100} step="0.01" required disabled={!manage} value={v.targetPercent} onChange={(e) => setV({ ...v, targetPercent: e.target.value })} />}
      </Field>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Attainment levels</legend>
        <p className="mb-2 text-sm text-muted">The share of students who must attain an outcome for it to reach each level. Each level needs more than the one below.</p>
        <div className="space-y-2">
          {v.levels.map((p, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label={`Level ${i + 1}: students attaining (%)`} required>
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    required
                    disabled={!manage}
                    value={p}
                    onChange={(e) => setV({ ...v, levels: v.levels.map((x, j) => (j === i ? e.target.value : x)) })}
                  />
                )}
              </Field>
            </div>
          ))}
        </div>
        {manage ? (
          <div className="mt-2 flex gap-2">
            {v.levels.length < 5 ? (
              <Button type="button" variant="secondary" onClick={() => setV({ ...v, levels: [...v.levels, ''] })}>
                Add a level
              </Button>
            ) : null}
            {v.levels.length > 1 ? (
              <Button type="button" variant="secondary" onClick={() => setV({ ...v, levels: v.levels.slice(0, -1) })}>
                Remove the top level
              </Button>
            ) : null}
          </div>
        ) : null}
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Target level" required hint="Outcomes below it are flagged.">
          {(id) => <Input id={id} type="number" min={0.01} max={v.levels.length} step="0.01" required disabled={!manage} value={v.targetLevel} onChange={(e) => setV({ ...v, targetLevel: e.target.value })} />}
        </Field>
        <Field label="Weight of direct attainment in PO attainment (%)" required hint="Indirect attainment (surveys) gets the rest.">
          {(id) => <Input id={id} type="number" min={0} max={100} step="0.01" required disabled={!manage} value={v.poDirectWeight} onChange={(e) => setV({ ...v, poDirectWeight: e.target.value })} />}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Internal and external attainment</legend>
        <p className="mb-2 text-sm text-muted">
          To work out each outcome&apos;s level separately from internal and external assessments and then blend them (for example 40 and
          60), give each a weight. Leave both empty to pool all of an outcome&apos;s marks. A head an outcome is not assessed in is left out
          of its blend.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Weight of internal attainment">
            {(id) => <Input id={id} type="number" min={0.01} max={100} step="0.01" disabled={!manage} value={v.internalWeight} onChange={(e) => setV({ ...v, internalWeight: e.target.value })} />}
          </Field>
          <Field label="Weight of external attainment">
            {(id) => <Input id={id} type="number" min={0.01} max={100} step="0.01" disabled={!manage} value={v.externalWeight} onChange={(e) => setV({ ...v, externalWeight: e.target.value })} />}
          </Field>
        </div>
      </fieldset>
      <Field
        label="Weight of direct attainment in CO attainment (%)"
        hint="Course-end surveys get the rest: rating questions that name a course outcome, such as CO1. Leave empty to use marks only."
      >
        {(id) => <Input id={id} type="number" min={0} max={100} step="0.01" disabled={!manage} value={v.coDirectWeight} onChange={(e) => setV({ ...v, coDirectWeight: e.target.value })} />}
      </Field>
      {manage ? (
        <Button type="submit" busy={busy}>
          Save
        </Button>
      ) : null}
    </form>
  );
}
