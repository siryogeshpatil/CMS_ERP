'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Fragment, useState } from 'react';
import { ConfirmAction, errorText, useResource } from '@/components/academics';
import { ResultBadge, RunBadge, when } from '@/components/exams';
import { FormDialog } from '@/components/form-dialog';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface SubjectResult {
  code: string;
  name: string;
  credits: number;
  heads: Record<string, { obtained: number; outOf: number; minimum: number | null; passed: boolean; absent: boolean }>;
  total: number;
  max: number;
  grace: number;
  percent: number;
  passed: boolean;
  grade: string;
  points: number;
  withheld: boolean;
}
interface Run {
  id: string;
  version: number;
  batchCode: string;
  periodSeq: number;
  revision: number;
  status: string;
  source: 'computed' | 'imported';
  computedAt: string | null;
  publishedAt: string | null;
  note: string | null;
  results: {
    enrolmentId: string;
    enrolmentNo: string;
    name: string;
    status: string;
    sgpa: number | null;
    cgpa: number | null;
    creditsAttempted: number;
    creditsEarned: number;
    backlogs: number;
    subjects: SubjectResult[];
  }[];
}

export default function ResultRunPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { can } = useSession();
  const run = useResource<Run>(`/result-runs/${id}`);
  const [open, setOpen] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (run.error) return <Alert>{run.error.status === 404 ? 'This result does not exist or is outside your access.' : errorText(run.error)}</Alert>;
  if (!run.data) return <p className="text-sm text-muted">Loading…</p>;
  const r = run.data;
  const imported = r.source === 'imported';
  const counts = r.results.reduce<Record<string, number>>((t, x) => ({ ...t, [x.status]: (t[x.status] ?? 0) + 1 }), {});

  const recompute = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(`/result-runs/${id}/compute`);
      run.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/results" className="text-brand hover:underline">
          Results
        </Link>
      </p>
      <PageHeader
        title={`${r.batchCode} · Period ${r.periodSeq} results`}
        description={`Revision ${r.revision} · ${imported ? 'imported' : 'computed'} ${when(r.computedAt)}${r.publishedAt ? ` · published ${when(r.publishedAt)}` : ''}${r.note ? ` · ${r.note}` : ''}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <RunBadge status={r.status} />
            {imported ? <span className="rounded bg-surface px-2 py-0.5 text-xs font-medium text-muted ring-1 ring-line">Imported</span> : null}
            {r.status === 'draft' && !imported && can('exm.result.compute') ? (
              <Button variant="secondary" busy={busy} onClick={recompute}>
                Recompute
              </Button>
            ) : null}
            {r.status === 'draft' && can('exm.result.publish') ? (
              <ConfirmAction
                label="Publish"
                title="Publish results"
                message="Students are told by email where an address is on record. Published results cannot change; corrections become a new revision."
                run={(reason) => api('POST', `/result-runs/${id}/publish`, { ifMatch: r.version, reason })}
                onDone={run.reload}
              />
            ) : null}
            {r.status === 'published' && !imported && can('exm.result.compute') ? <Button onClick={() => setRevising(true)}>Revise</Button> : null}
            {r.status === 'published' ? (
              <a className="rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-navy hover:bg-surface" href={`/api/v1/result-runs/${id}/grade-cards`} download>
                Grade cards (PDF)
              </a>
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {imported ? (
        <p className="mb-2 text-sm text-muted">
          Loaded from an earlier system as it was declared, not computed from marks here. To correct it, import a corrected file from the Results page.
        </p>
      ) : null}
      <p className="mb-4 text-sm">
        {r.results.length} students · {counts.pass ?? 0} pass · {counts.atkt ?? 0} ATKT · {counts.fail ?? 0} fail
        {counts.withheld ? ` · ${counts.withheld} withheld` : ''}
      </p>
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="px-4 py-2 font-medium">Student</th>
              <th className="px-4 py-2 font-medium">Enrolment no.</th>
              <th className="px-4 py-2 font-medium">Result</th>
              <th className="px-4 py-2 font-medium">SGPA</th>
              <th className="px-4 py-2 font-medium">CGPA</th>
              <th className="px-4 py-2 font-medium">Credits</th>
              <th className="px-4 py-2 font-medium">Backlogs</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {r.results.map((x) => (
              <Fragment key={x.enrolmentId}>
                <tr className="border-t border-line">
                  <td className="px-4 py-2 font-medium">{x.name}</td>
                  <td className="px-4 py-2 font-mono text-xs">{x.enrolmentNo}</td>
                  <td className="px-4 py-2">
                    <ResultBadge status={x.status} />
                  </td>
                  <td className="px-4 py-2">{x.sgpa ?? '—'}</td>
                  <td className="px-4 py-2">{x.cgpa ?? '—'}</td>
                  <td className="px-4 py-2">
                    {x.creditsEarned} / {x.creditsAttempted}
                  </td>
                  <td className="px-4 py-2">{x.backlogs}</td>
                  <td className="px-4 py-2 text-right">
                    {r.status === 'published' ? (
                      <a className="mr-3 text-brand hover:underline" href={`/api/v1/result-runs/${id}/grade-cards?enrolmentId=${x.enrolmentId}`} download>
                        Grade card<span className="sr-only"> for {x.name}</span>
                      </a>
                    ) : null}
                    <button type="button" className="text-brand hover:underline" aria-expanded={open === x.enrolmentId} onClick={() => setOpen(open === x.enrolmentId ? null : x.enrolmentId)}>
                      {open === x.enrolmentId ? 'Hide' : 'Subjects'}
                      <span className="sr-only"> for {x.name}</span>
                    </button>
                  </td>
                </tr>
                {open === x.enrolmentId ? (
                  <tr className="bg-surface">
                    <td colSpan={8} className="px-4 py-3">
                      <table className="w-full text-xs" aria-label={`Subjects for ${x.name}`}>
                        <thead className="text-left text-muted">
                          <tr>
                            <th className="py-1 pr-3 font-medium">Subject</th>
                            <th className="py-1 pr-3 font-medium">Heads</th>
                            <th className="py-1 pr-3 font-medium">Total</th>
                            <th className="py-1 pr-3 font-medium">Grace</th>
                            <th className="py-1 pr-3 font-medium">Grade</th>
                            <th className="py-1 pr-3 font-medium">Credits</th>
                          </tr>
                        </thead>
                        <tbody>
                          {x.subjects.map((s) => (
                            <tr key={s.code}>
                              <td className="py-1 pr-3">
                                {s.code} · {s.name}
                              </td>
                              <td className="py-1 pr-3">
                                {Object.entries(s.heads)
                                  .map(([h, v]) => `${h} ${v.absent ? 'AB' : v.obtained}/${v.outOf}${v.passed ? '' : ' ✗'}`)
                                  .join(', ') || '—'}
                              </td>
                              <td className="py-1 pr-3">{s.max ? `${s.total}/${s.max}` : '—'}</td>
                              <td className="py-1 pr-3">{s.grace || '—'}</td>
                              <td className="py-1 pr-3 font-medium">
                                {s.withheld ? 'Withheld' : `${s.grade} (${s.points})`}
                                {imported && !s.passed ? ' ✗' : ''}
                              </td>
                              <td className="py-1 pr-3">{s.credits}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <FormDialog
        open={revising}
        title="Revise published results"
        intro="A new draft revision is computed from the current approved marks. Publish it to replace this one. Correct the marks first by sending the sheet back."
        fields={[{ name: 'note', label: 'What is being corrected', type: 'textarea', required: true }]}
        submitLabel="Create revision"
        submit={async (v) => {
          const n = await post<{ id: string }>(`/result-runs/${id}/revise`, { note: v.note });
          router.push(`/results/${n.id}`);
        }}
        onClose={() => setRevising(false)}
        onDone={() => setRevising(false)}
      />
    </div>
  );
}
