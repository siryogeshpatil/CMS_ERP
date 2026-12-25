'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { type Criterion, type DataSource, type Metric, ordered, StatusBadge, valueTypes, type VersionDetail } from '@/components/accreditation';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Badge, Button, EmptyState, PageHeader, Select } from '@/components/ui';
import { api } from '@/lib/api';

type Editing =
  | { kind: 'criterion'; parent: Criterion | null; item: Criterion | null }
  | { kind: 'metric'; criterion: Criterion; item: Metric | null }
  | { kind: 'label' }
  | null;

export default function AccreditationVersionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const r = useResource<VersionDetail>(`/accreditation/versions/${id}`);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  const v = r.data;
  const editable = !!v && v.status === 'draft' && v.framework.canManage;
  const sources = useResource<DataSource[]>('/accreditation/sources');
  // The data source can be linked on a published manual too: it changes how values are gathered, not what is asked.
  const canLink = !!v && v.status !== 'retired' && v.framework.canManage;
  const link = async (m: Metric, source: string) => {
    setError(null);
    try {
      await api('PUT', `/accreditation/metrics/${m.id}/source`, { ifMatch: m.version, body: { source: source || null } });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = async (path: string, version: number) => {
    setError(null);
    try {
      await api('DELETE', path, { ifMatch: version });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const done = () => {
    setEditing(null);
    r.reload();
  };
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/accreditation-frameworks" className="text-brand underline">
          Accreditation frameworks
        </Link>
        {v ? (
          <>
            {' / '}
            <Link href={`/accreditation-frameworks/${v.frameworkId}`} className="text-brand underline">
              {v.framework.code}
            </Link>
          </>
        ) : null}
      </p>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {!v ? (
        r.error ? null : <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <PageHeader
            title={`${v.framework.code} · ${v.label}`}
            description={
              v.status === 'draft'
                ? 'A draft: add the criteria, key indicators and metrics of this manual, then publish it. Once published it is frozen.'
                : v.status === 'published'
                  ? 'Published and frozen: institutions record values and evidence against it. Retire it when a newer manual replaces it.'
                  : 'Retired: kept with its data for reference; it takes no new values.'
            }
            actions={
              v.framework.canManage ? (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={v.status} />
                  {v.status === 'draft' ? (
                    <>
                      <Button variant="secondary" onClick={() => setEditing({ kind: 'label' })}>
                        Rename
                      </Button>
                      <ConfirmAction
                        label="Delete draft"
                        title="Delete this draft version"
                        danger
                        message="The draft and all its criteria and metrics are removed."
                        run={() => api('DELETE', `/accreditation/versions/${v.id}`, { ifMatch: v.version })}
                        onDone={() => router.push(`/accreditation-frameworks/${v.frameworkId}`)}
                      />
                      <ConfirmAction
                        label="Publish"
                        title="Publish this version"
                        message="Once published, its criteria and metrics cannot change; institutions can record values and evidence against it."
                        run={(reason) => api('POST', `/accreditation/versions/${v.id}/publish`, { ifMatch: v.version, reason })}
                        onDone={() => r.reload()}
                      />
                    </>
                  ) : v.status === 'published' ? (
                    <ConfirmAction
                      label="Retire"
                      title="Retire this version"
                      danger
                      message="Its values and evidence stay for reference, but no new values can be recorded."
                      run={(reason) => api('POST', `/accreditation/versions/${v.id}/retire`, { ifMatch: v.version, reason })}
                      onDone={() => r.reload()}
                    />
                  ) : null}
                </div>
              ) : (
                <StatusBadge status={v.status} />
              )
            }
          />
          {error ? (
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
            </Alert>
          ) : null}
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-navy">Criteria and metrics</h2>
            {editable ? <Button onClick={() => setEditing({ kind: 'criterion', parent: null, item: null })}>Add criterion</Button> : null}
          </div>
          {!v.criteria.length ? (
            <EmptyState title="No criteria yet" />
          ) : (
            <div className="space-y-3">
              {ordered(v.criteria).map((c) => {
                const metrics = v.metrics.filter((m) => m.criterionId === c.id);
                return (
                  <section key={c.id} aria-label={`Criterion ${c.code}`} className={`rounded-lg border border-line bg-white ${c.depth ? 'ml-6' : ''}`}>
                    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
                      <span className="font-semibold">{c.code}</span>
                      <span className="flex-1">{c.title}</span>
                      {c.depth ? <Badge>Key indicator</Badge> : null}
                      {editable ? (
                        <>
                          {!c.depth ? (
                            <Button variant="ghost" onClick={() => setEditing({ kind: 'criterion', parent: c, item: null })}>
                              Add key indicator
                            </Button>
                          ) : null}
                          <Button variant="ghost" onClick={() => setEditing({ kind: 'metric', criterion: c, item: null })}>
                            Add metric
                          </Button>
                          <Button variant="ghost" onClick={() => setEditing({ kind: 'criterion', parent: null, item: c })}>
                            Edit
                          </Button>
                          <Button variant="ghost" onClick={() => void remove(`/accreditation/criteria/${c.id}`, c.version)}>
                            Remove
                          </Button>
                        </>
                      ) : null}
                    </div>
                    {metrics.length ? (
                      <ul className="divide-y divide-line text-sm">
                        {metrics.map((m) => (
                          <li key={m.id} aria-label={`Metric ${m.code}`} className="flex flex-wrap items-start gap-3 px-4 py-2">
                            <span className="w-16 font-medium">{m.code}</span>
                            <div className="min-w-0 flex-1">
                              <p>{m.title}</p>
                              <p className="text-muted">
                                {m.kind === 'quantitative' ? 'Quantitative' : 'Qualitative'} · {valueTypes.find((t) => t.value === m.valueType)?.label}
                                {m.unit ? ` (${m.unit})` : ''}
                                {m.weightage !== null ? ` · weightage ${m.weightage}` : ''}
                              </p>
                              {m.description ? <p className="whitespace-pre-line text-muted">{m.description}</p> : null}
                              <MetricSource m={m} sources={sources.data ?? []} canLink={canLink} onLink={(s) => void link(m, s)} />
                            </div>
                            {editable ? (
                              <div className="flex gap-1">
                                <Button variant="ghost" onClick={() => setEditing({ kind: 'metric', criterion: c, item: m })}>
                                  Edit
                                </Button>
                                <Button variant="ghost" onClick={() => void remove(`/accreditation/metrics/${m.id}`, m.version)}>
                                  Remove
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
          <FormDialog
            open={editing?.kind === 'label'}
            title="Rename version"
            initial={{ label: v.label }}
            fields={[{ name: 'label', label: 'Label', required: true }]}
            submit={(x) => api('PATCH', `/accreditation/versions/${v.id}`, { ifMatch: v.version, body: { label: x.label.trim() } })}
            onClose={() => setEditing(null)}
            onDone={done}
          />
          <FormDialog
            open={editing?.kind === 'criterion'}
            title={
              editing?.kind === 'criterion'
                ? editing.item
                  ? `Edit ${editing.item.code}`
                  : editing.parent
                    ? `Add a key indicator under ${editing.parent.code}`
                    : 'Add criterion'
                : ''
            }
            initial={editing?.kind === 'criterion' && editing.item ? { code: editing.item.code, title: editing.item.title, seq: String(editing.item.seq) } : { seq: '0' }}
            fields={[
              { name: 'code', label: 'Code', required: true, hint: 'For example 1 or 1.1' },
              { name: 'title', label: 'Title', required: true },
              { name: 'seq', label: 'Order', type: 'number' },
            ]}
            submit={(x) => {
              if (editing?.kind !== 'criterion') return Promise.resolve();
              const body = { code: x.code.trim(), title: x.title.trim(), seq: Number(x.seq || 0) };
              return editing.item
                ? api('PATCH', `/accreditation/criteria/${editing.item.id}`, { ifMatch: editing.item.version, body })
                : api('POST', `/accreditation/versions/${v.id}/criteria`, { body: { ...body, parentId: editing.parent?.id ?? null } });
            }}
            onClose={() => setEditing(null)}
            onDone={done}
          />
          <FormDialog
            open={editing?.kind === 'metric'}
            wide
            title={editing?.kind === 'metric' ? (editing.item ? `Edit metric ${editing.item.code}` : `Add a metric under ${editing.criterion.code}`) : ''}
            initial={
              editing?.kind === 'metric' && editing.item
                ? {
                    code: editing.item.code,
                    title: editing.item.title,
                    kind: editing.item.kind,
                    valueType: editing.item.valueType,
                    unit: editing.item.unit,
                    weightage: editing.item.weightage === null ? '' : String(editing.item.weightage),
                    description: editing.item.description,
                    seq: String(editing.item.seq),
                  }
                : { kind: 'quantitative', valueType: 'number', seq: '0' }
            }
            fields={[
              { name: 'code', label: 'Code', required: true, hint: 'For example 1.1.1' },
              { name: 'title', label: 'Metric', required: true },
              {
                name: 'kind',
                label: 'Kind',
                type: 'select',
                required: true,
                options: [
                  { value: 'quantitative', label: 'Quantitative' },
                  { value: 'qualitative', label: 'Qualitative' },
                ],
              },
              { name: 'valueType', label: 'Value', type: 'select', required: true, options: valueTypes },
              { name: 'unit', label: 'Unit', hint: 'For example students or lakh ₹' },
              { name: 'weightage', label: 'Weightage', type: 'number' },
              { name: 'description', label: 'What it asks for and which documents prove it' },
              { name: 'seq', label: 'Order', type: 'number' },
            ]}
            submit={(x) => {
              if (editing?.kind !== 'metric') return Promise.resolve();
              const body = {
                code: x.code.trim(),
                title: x.title.trim(),
                kind: x.kind,
                valueType: x.valueType,
                unit: (x.unit ?? '').trim(),
                weightage: x.weightage ? Number(x.weightage) : null,
                description: (x.description ?? '').trim(),
                seq: Number(x.seq || 0),
              };
              return editing.item
                ? api('PATCH', `/accreditation/metrics/${editing.item.id}`, { ifMatch: editing.item.version, body })
                : api('POST', `/accreditation/criteria/${editing.criterion.id}/metrics`, { body });
            }}
            onClose={() => setEditing(null)}
            onDone={done}
          />
        </>
      )}
    </div>
  );
}

function MetricSource({ m, sources, canLink, onLink }: { m: Metric; sources: DataSource[]; canLink: boolean; onLink: (source: string) => void }) {
  const fits = sources.filter((s) => s.valueType === m.valueType);
  const current = sources.find((s) => s.key === m.source);
  if (!canLink) return current ? <p className="mt-1 text-muted">Filled from data: {current.label}</p> : null;
  if (!fits.length && !current) return null;
  return (
    <label className="mt-2 flex flex-wrap items-center gap-2 text-muted">
      <span>Fill from data</span>
      <Select className="w-auto max-w-full" aria-label={`Data source for ${m.code}`} value={m.source ?? ''} onChange={(e) => onLink(e.target.value)}>
        <option value="">Entered by hand</option>
        {[...new Set(fits.map((s) => s.area))].map((area) => (
          <optgroup key={area} label={area}>
            {fits
              .filter((s) => s.area === area)
              .map((s) => (
                <option key={s.key} value={s.key} title={s.description}>
                  {s.label}
                </option>
              ))}
          </optgroup>
        ))}
      </Select>
    </label>
  );
}
