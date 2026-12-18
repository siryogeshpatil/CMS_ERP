'use client';

import { errorText, useResource } from '@/components/academics';
import { ResultBadge } from '@/components/exams';
import { useEnrolment } from '@/components/portal';
import { Alert } from '@/components/ui';

interface Result {
  periodSeq: number;
  revision: number;
  publishedAt: string;
  status: string;
  sgpa: number | null;
  cgpa: number | null;
  creditsAttempted: number;
  creditsEarned: number;
  backlogs: number;
  subjects: { code: string; name: string; credits: number; total: number; max: number; grace: number; grade: string; points: number; withheld: boolean }[];
}

export default function PortalResults() {
  const e = useEnrolment()!;
  const r = useResource<{ data: Result[] }>(`/me/enrolments/${e.enrolmentId}/results`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Results</h1>
      {!r.data.data.length ? <p className="text-sm text-muted">No results have been published yet.</p> : null}
      {[...r.data.data].reverse().map((x) => (
        <section key={x.periodSeq} aria-label={`Period ${x.periodSeq}`} className="rounded-lg border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">Period {x.periodSeq}</h2>
            <ResultBadge status={x.status} />
          </div>
          <p className="text-xs text-muted">
            Published {new Date(x.publishedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
            {x.revision > 1 ? ` · revision ${x.revision}` : ''}
          </p>
          <dl className="mt-3 grid grid-cols-4 gap-2 text-center text-sm">
            {[
              ['SGPA', x.sgpa ?? '—'],
              ['CGPA', x.cgpa ?? '—'],
              ['Credits', `${x.creditsEarned}/${x.creditsAttempted}`],
              ['Backlogs', x.backlogs],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md bg-surface p-2">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <ul className="mt-3 divide-y divide-line">
            {x.subjects.map((s) => (
              <li key={s.code} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {s.code} · {s.name}
                  </p>
                  <p className="text-muted">
                    {s.total}/{s.max}
                    {s.grace ? ` + ${s.grace} grace` : ''} · {s.credits} credits
                  </p>
                </div>
                <span className="shrink-0 font-semibold">{s.withheld ? 'Withheld' : `${s.grade} (${s.points})`}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
