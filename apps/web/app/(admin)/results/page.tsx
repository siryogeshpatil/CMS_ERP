'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ImportButton } from '@/components/imports';
import { BatchYearPicker, RunBadge, useClassFromUrl, when } from '@/components/exams';
import { Alert, Button, EmptyState, Field, Input, PageHeader } from '@/components/ui';
import { type Page, post } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Run {
  id: string;
  periodSeq: number;
  revision: number;
  status: string;
  source: 'computed' | 'imported';
  computedAt: string | null;
  publishedAt: string | null;
  note: string | null;
}

export default function ResultsPage() {
  return (
    <Suspense>
      <Results />
    </Suspense>
  );
}

function Results() {
  const { can } = useSession();
  const router = useRouter();
  const [cls, setCls] = useClassFromUrl();
  const [period, setPeriod] = useState('1');
  const runs = useResource<Page<Run>>(cls.batchId ? `/result-runs?batchId=${cls.batchId}&limit=100` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const compute = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ id: string }>('/result-runs', { batchId: cls.batchId, academicYearId: cls.academicYearId, periodSeq: Number(period) });
      router.push(`/results/${r.id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Results"
        description="Results are worked out from approved marks and each student's regulation: passing rules, grace, grades, SGPA, CGPA and ATKT. Published results are frozen; corrections are new revisions."
      />
      <BatchYearPicker value={cls} onChange={setCls}>
        <Field label="Period (semester or year)">
          {(id) => <Input id={id} type="number" min={1} max={40} value={period} onChange={(e) => setPeriod(e.target.value)} />}
        </Field>
      </BatchYearPicker>
      {can('exm.result.compute') ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button onClick={compute} busy={busy} disabled={!cls.batchId || !cls.academicYearId || !period}>
            Compute results
          </Button>
          {cls.batchId ? (
            <ImportButton template="AR-v1" context={{ batchId: cls.batchId }} title="Import past results from Excel" label="Import past results" onDone={() => runs.reload()} />
          ) : null}
        </div>
      ) : null}
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {!cls.batchId ? (
        <p className="text-sm text-muted">Choose a batch.</p>
      ) : runs.error ? (
        <Alert>{errorText(runs.error)}</Alert>
      ) : !runs.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : runs.data.data.length === 0 ? (
        <EmptyState title="No results yet">Compute them once every exam's marks are approved, or import past results from an earlier system.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Period</th>
                <th className="px-4 py-2 font-medium">Revision</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Source</th>
                <th className="px-4 py-2 font-medium">Computed</th>
                <th className="px-4 py-2 font-medium">Published</th>
                <th className="px-4 py-2 font-medium">Note</th>
              </tr>
            </thead>
            <tbody>
              {[...runs.data.data]
                .sort((a, b) => a.periodSeq - b.periodSeq || b.revision - a.revision)
                .map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="px-4 py-2">
                      <Link href={`/results/${r.id}`} className="font-medium text-brand hover:underline">
                        Period {r.periodSeq}
                      </Link>
                    </td>
                    <td className="px-4 py-2">{r.revision}</td>
                    <td className="px-4 py-2">
                      <RunBadge status={r.status} />
                    </td>
                    <td className="px-4 py-2">{r.source === 'imported' ? 'Imported' : 'Computed'}</td>
                    <td className="px-4 py-2">{when(r.computedAt)}</td>
                    <td className="px-4 py-2">{when(r.publishedAt)}</td>
                    <td className="px-4 py-2">{r.note ?? '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
