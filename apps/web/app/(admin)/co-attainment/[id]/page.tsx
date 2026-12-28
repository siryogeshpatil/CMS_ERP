'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { fmt, LevelBadge, type Rules, rulesText } from '@/components/attainment';
import { Alert, Button, Dialog, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Detail {
  programmeLabel: string;
  subjectCode: string;
  subjectName: string;
  yearLabel: string;
  rules: Rules | null;
  components: { id: string; seq: number; name: string; maxMarks: number; examTypeName: string; mode: string; fromQuestions: boolean; coIds: string[]; parts: Part[]; sheets: number; approvedSheets: number }[];
  courseOutcomes: { id: string; code: string; statement: string }[];
  outcomes:
    | { id: string; code: string; statement: string; components: number; students: number; attained: number; percent: number | null; averagePercent: number | null; level: number | null; met: boolean | null; heads: { head: string; weight: number | null; students: number; attained: number; percent: number | null; level: number | null }[] | null; directLevel: number | null; indirect: { respondents: number; attained: number; percent: number | null; level: number | null } | null }[]
    | null;
}

interface Part {
  id?: string;
  label: string;
  maxMarks: number;
  coIds: string[];
}

export default function SchemeAttainmentPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<Detail>(`/attainment/schemes/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [splitting, setSplitting] = useState<Detail['components'][number] | null>(null);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('obe.mapping.manage');
  const headNames = d.outcomes?.[0]?.heads?.map((h) => h.head) ?? [];
  const surveyed = d.rules?.coDirectWeight !== null && d.rules?.coDirectWeight !== undefined;
  const save = async (componentId: string, body: { coIds: string[]; fromQuestions?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<Detail>('PUT', `/attainment/schemes/${id}/components/${componentId}/outcomes`, { body });
      r.setData(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6">
      <PageHeader title={`${d.subjectCode} · ${d.subjectName}`} description={`${d.programmeLabel} · ${d.yearLabel}`} />
      <section aria-label="Mapping">
        <h2 className="mb-1 text-lg font-semibold text-navy">Which outcomes each assessment assesses</h2>
        <p className="mb-2 text-sm text-muted">
          Tick the course outcomes each assessment tests. An online exam can instead count by its questions&apos; outcome tags: each
          student&apos;s marks on the questions tagged with an outcome, out of those questions&apos; marks. Students who did not sit it are
          then left out for those outcomes. Changes count straight away.
        </p>
        {error ? (
          <div className="mb-2">
            <Alert>{error}</Alert>
          </div>
        ) : null}
        {!d.courseOutcomes.length ? (
          <Alert tone="info">This subject has no course outcomes in this programme version yet.</Alert>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Assessment</th>
                  <th className="px-4 py-2">Marks approved</th>
                  {d.courseOutcomes.map((o) => (
                    <th key={o.id} className="px-4 py-2 text-center" title={o.statement}>
                      {o.code}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.components.map((c) => (
                  <tr key={c.id} aria-label={c.name}>
                    <td className="px-4 py-2">
                      {c.name}
                      <p className="text-muted">
                        {c.examTypeName} · out of {c.maxMarks}
                      </p>
                      {c.mode === 'online' ? (
                        <label className="mt-1 flex items-center gap-2 text-muted">
                          <input
                            type="checkbox"
                            disabled={!manage || busy}
                            checked={c.fromQuestions}
                            onChange={(e) => void save(c.id, { coIds: e.target.checked ? [] : c.coIds, fromQuestions: e.target.checked })}
                          />
                          Count by question tags
                        </label>
                      ) : null}
                      {c.mode !== 'online' && manage ? (
                        <Button variant="secondary" className="mt-1" disabled={busy} onClick={() => setSplitting(c)}>
                          {c.parts.length ? 'Edit questions' : 'Split into questions'}
                        </Button>
                      ) : null}
                    </td>
                    <td className="px-4 py-2">
                      {c.approvedSheets} of {c.sheets} {c.sheets === 1 ? 'sheet' : 'sheets'}
                    </td>
                    {c.parts.length ? (
                      <td colSpan={d.courseOutcomes.length} className="px-4 py-2 text-center text-muted">
                        By question:{' '}
                        {c.parts
                          .map((p) => `${p.label} (${p.maxMarks}) ${p.coIds.map((x) => d.courseOutcomes.find((o) => o.id === x)?.code ?? '').join(', ') || 'no outcome'}`)
                          .join(' · ')}
                      </td>
                    ) : c.fromQuestions ? (
                      <td colSpan={d.courseOutcomes.length} className="px-4 py-2 text-center text-muted">
                        By the outcomes tagged on its questions
                      </td>
                    ) : (
                      d.courseOutcomes.map((o) => (
                        <td key={o.id} className="px-4 py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={`${c.name} assesses ${o.code}`}
                            disabled={!manage || busy}
                            checked={c.coIds.includes(o.id)}
                            onChange={(e) =>
                              void save(c.id, { coIds: e.target.checked ? [...c.coIds, o.id] : c.coIds.filter((x) => x !== o.id) })
                            }
                          />
                        </td>
                      ))
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <PartsDialog
        component={splitting}
        outcomes={d.courseOutcomes}
        onClose={() => setSplitting(null)}
        onSave={async (parts) => {
          if (!splitting) return;
          const next = await api<Detail>('PUT', `/attainment/schemes/${id}/components/${splitting.id}/parts`, { body: { parts } });
          r.setData(next);
          setSplitting(null);
        }}
      />
      <section aria-label="Attainment">
        <h2 className="mb-1 text-lg font-semibold text-navy">Attainment</h2>
        {!d.rules || !d.outcomes ? (
          <Alert tone="info">The institution has not set its attainment rules yet.</Alert>
        ) : (
          <>
            <p className="mb-2 text-sm text-muted">{rulesText(d.rules)}</p>
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2">Outcome</th>
                    <th className="px-4 py-2">Assessments</th>
                    <th className="px-4 py-2">Students</th>
                    <th className="px-4 py-2">Attained</th>
                    <th className="px-4 py-2">Average marks</th>
                    {headNames.map((h) => (
                      <th key={h} className="px-4 py-2 capitalize">
                        {h}
                        {d.rules?.headWeights?.[h] ? ` (${d.rules.headWeights[h]})` : ' (not weighted)'}
                      </th>
                    ))}
                    {surveyed ? (
                      <>
                        <th className="px-4 py-2">Direct level</th>
                        <th className="px-4 py-2">Course-end survey</th>
                      </>
                    ) : null}
                    <th className="px-4 py-2">Level</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {d.outcomes.map((o) => (
                    <tr key={o.id} aria-label={o.code}>
                      <td className="px-4 py-2">
                        <span className="font-medium">{o.code}</span>
                        <p className="text-muted">{o.statement}</p>
                      </td>
                      <td className="px-4 py-2">{o.components}</td>
                      <td className="px-4 py-2">{o.students}</td>
                      <td className="px-4 py-2">{o.students ? `${o.attained} (${fmt(o.percent)}%)` : '—'}</td>
                      <td className="px-4 py-2">{o.averagePercent === null ? '—' : `${o.averagePercent}%`}</td>
                      {headNames.map((h) => {
                        const x = o.heads?.find((y) => y.head === h);
                        return (
                          <td key={h} className="px-4 py-2">
                            {!x || x.level === null ? '—' : `Level ${x.level} · ${x.attained} of ${x.students}`}
                          </td>
                        );
                      })}
                      {surveyed ? (
                        <>
                          <td className="px-4 py-2">{fmt(o.directLevel)}</td>
                          <td className="px-4 py-2">
                            {!o.indirect || o.indirect.level === null
                              ? 'No survey results'
                              : `Level ${o.indirect.level} · ${o.indirect.attained} of ${o.indirect.respondents}`}
                          </td>
                        </>
                      ) : null}
                      <td className="px-4 py-2">
                        <LevelBadge level={o.level} met={o.met} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** The questions of a paper, each with its marks and the outcomes it assesses, for question-wise marks. */
function PartsDialog({
  component,
  outcomes,
  onClose,
  onSave,
}: {
  component: { id: string; name: string; maxMarks: number; parts: Part[] } | null;
  outcomes: { id: string; code: string }[];
  onClose: () => void;
  onSave: (parts: Part[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<{ label: string; maxMarks: string; coIds: string[] }[]>([]);
  const [last, setLast] = useState<typeof component>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (component !== last) {
    setLast(component);
    setError(null);
    if (component) {
      setRows(
        component.parts.length
          ? component.parts.map((p) => ({ label: p.label, maxMarks: String(p.maxMarks), coIds: p.coIds }))
          : [{ label: 'Q1', maxMarks: '', coIds: [] }],
      );
    }
  }
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async (parts: Part[]) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(parts);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={component !== null} title={component ? `Questions of ${component.name}` : 'Questions'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(rows.map((r) => ({ label: r.label.trim(), maxMarks: Number(r.maxMarks), coIds: r.coIds })));
        }}
        className="space-y-3 text-sm"
      >
        {error ? <Alert>{error}</Alert> : null}
        <p className="text-muted">
          List the paper&apos;s questions with their marks and the outcomes each assesses. Teachers then enter marks question by question, and
          each outcome counts only the marks of its questions. The assessment is out of {component?.maxMarks}.
        </p>
        {rows.map((r, i) => (
          <fieldset key={i} aria-label={`Question ${i + 1}`} className="flex flex-wrap items-end gap-2 rounded border border-line p-2">
            <label className="w-20">
              <span className="block text-muted">Label</span>
              <Input aria-label={`Question ${i + 1} label`} required maxLength={20} value={r.label} onChange={(e) => set(i, { label: e.target.value })} />
            </label>
            <label className="w-24">
              <span className="block text-muted">Marks</span>
              <Input
                aria-label={`Question ${i + 1} marks`}
                type="number"
                min={0.01}
                max={component?.maxMarks}
                step="any"
                required
                value={r.maxMarks}
                onChange={(e) => set(i, { maxMarks: e.target.value })}
              />
            </label>
            <div className="flex flex-wrap gap-2 pb-2">
              {outcomes.map((o) => (
                <label key={o.id} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    aria-label={`Question ${i + 1} assesses ${o.code}`}
                    checked={r.coIds.includes(o.id)}
                    onChange={(e) => set(i, { coIds: e.target.checked ? [...r.coIds, o.id] : r.coIds.filter((x) => x !== o.id) })}
                  />
                  {o.code}
                </label>
              ))}
            </div>
            <Button type="button" variant="ghost" aria-label={`Remove question ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </fieldset>
        ))}
        <Button type="button" variant="secondary" onClick={() => setRows([...rows, { label: `Q${rows.length + 1}`, maxMarks: '', coIds: [] }])}>
          Add a question
        </Button>
        <div className="flex justify-end gap-2">
          {component?.parts.length ? (
            <Button type="button" variant="danger" busy={busy} onClick={() => void save([])}>
              Use the whole assessment
            </Button>
          ) : null}
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={!rows.length}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
