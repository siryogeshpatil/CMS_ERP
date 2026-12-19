'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { fmt, LevelBadge, type Rules, rulesText } from '@/components/attainment';
import { Alert, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Detail {
  programmeLabel: string;
  subjectCode: string;
  subjectName: string;
  yearLabel: string;
  rules: Rules | null;
  components: { id: string; seq: number; name: string; maxMarks: number; examTypeName: string; coIds: string[]; sheets: number; approvedSheets: number }[];
  courseOutcomes: { id: string; code: string; statement: string }[];
  outcomes:
    | { id: string; code: string; statement: string; components: number; students: number; attained: number; percent: number | null; averagePercent: number | null; level: number | null; met: boolean | null }[]
    | null;
}

export default function SchemeAttainmentPage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<Detail>(`/attainment/schemes/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = r.data;
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!d) return <p className="text-sm text-muted">Loading…</p>;
  const manage = can('obe.mapping.manage');
  const toggle = async (componentId: string, coIds: string[], co: string, on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<Detail>('PUT', `/attainment/schemes/${id}/components/${componentId}/outcomes`, {
        body: { coIds: on ? [...coIds, co] : coIds.filter((x) => x !== co) },
      });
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
        <p className="mb-2 text-sm text-muted">Tick the course outcomes each assessment tests. Changes count straight away.</p>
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
                    </td>
                    <td className="px-4 py-2">
                      {c.approvedSheets} of {c.sheets} {c.sheets === 1 ? 'sheet' : 'sheets'}
                    </td>
                    {d.courseOutcomes.map((o) => (
                      <td key={o.id} className="px-4 py-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`${c.name} assesses ${o.code}`}
                          disabled={!manage || busy}
                          checked={c.coIds.includes(o.id)}
                          onChange={(e) => void toggle(c.id, c.coIds, o.id, e.target.checked)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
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
