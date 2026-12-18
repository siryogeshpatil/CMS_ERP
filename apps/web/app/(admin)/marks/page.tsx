'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { BatchYearPicker, SheetBadge, useClassFromUrl } from '@/components/exams';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { post } from '@/lib/api';

interface ClassComponent {
  componentId: string;
  name: string;
  maxMarks: number;
  scheduledOn: string | null;
  examTypeCode: string;
  head: string;
  subjectCode: string;
  subjectName: string;
  periodSeq: number;
  sheetId: string | null;
  sheetStatus: string | null;
  canEnter: boolean;
}

export default function MarksPage() {
  return (
    <Suspense>
      <Marks />
    </Suspense>
  );
}

function Marks() {
  const router = useRouter();
  const [cls, setCls] = useClassFromUrl();
  const ready = cls.batchId && cls.academicYearId;
  const list = useResource<{ data: ClassComponent[] }>(ready ? `/mark-sheets?batchId=${cls.batchId}&academicYearId=${cls.academicYearId}` : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState('');

  const open = async (c: ClassComponent) => {
    setBusy(c.componentId);
    setError(null);
    try {
      const s = await post<{ id: string }>('/mark-sheets', { componentId: c.componentId, batchId: cls.batchId });
      router.push(`/marks/${s.id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy('');
    }
  };

  return (
    <div>
      <PageHeader
        title="Marks"
        description="Exams from the approved assessment schemes for a batch. Teachers enter marks for the subjects they teach; the sheet then goes for review and approval."
      />
      <BatchYearPicker value={cls} onChange={setCls} />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {!ready ? (
        <p className="text-sm text-muted">Choose a batch and an academic year.</p>
      ) : list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : list.data.data.length === 0 ? (
        <EmptyState title="No approved schemes">Approve the assessment schemes for this year first.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Period</th>
                <th className="px-4 py-2 font-medium">Subject</th>
                <th className="px-4 py-2 font-medium">Exam</th>
                <th className="px-4 py-2 font-medium">Head</th>
                <th className="px-4 py-2 font-medium">Max</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((c) => (
                <tr key={c.componentId} className="border-t border-line">
                  <td className="px-4 py-2">{c.periodSeq}</td>
                  <td className="px-4 py-2">
                    {c.subjectCode} · {c.subjectName}
                  </td>
                  <td className="px-4 py-2 font-medium">{c.name}</td>
                  <td className="px-4 py-2">{c.head}</td>
                  <td className="px-4 py-2">{c.maxMarks}</td>
                  <td className="px-4 py-2">
                    <SheetBadge status={c.sheetStatus} />
                  </td>
                  <td className="px-4 py-2 text-right">
                    {c.sheetId ? (
                      <Link href={`/marks/${c.sheetId}`} className="text-brand hover:underline">
                        Open sheet<span className="sr-only"> for {c.subjectCode} {c.name}</span>
                      </Link>
                    ) : c.canEnter ? (
                      <Button variant="secondary" busy={busy === c.componentId} onClick={() => open(c)}>
                        Start entry<span className="sr-only"> for {c.subjectCode} {c.name}</span>
                      </Button>
                    ) : (
                      <span className="text-muted">Not started</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
