'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { BatchYearPicker, useClassFromUrl, when } from '@/components/exams';
import { ExamDialog, ExamStatus } from '@/components/online';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';

interface Row {
  componentId: string;
  componentName: string;
  maxMarks: number;
  examTypeCode: string;
  subjectCode: string;
  subjectName: string;
  periodSeq: number;
  examId: string | null;
  title: string | null;
  status: string | null;
  opensAt: string | null;
  closesAt: string | null;
  resultsReleasedAt: string | null;
  canManage: boolean;
}

export default function OnlineExamsPage() {
  return (
    <Suspense>
      <OnlineExams />
    </Suspense>
  );
}

function OnlineExams() {
  const router = useRouter();
  const [cls, setCls] = useClassFromUrl();
  const ready = cls.batchId && cls.academicYearId;
  const list = useResource<{ data: Row[] }>(ready ? `/online-exams?batchId=${cls.batchId}&academicYearId=${cls.academicYearId}` : null);
  const [creating, setCreating] = useState<Row | null>(null);

  return (
    <div>
      <PageHeader
        title="Online exams"
        description="Online components of the approved assessment schemes for a batch. Set the paper from the question bank; students take the exam in their portal, and the marks go into the mark sheet for approval."
      />
      <BatchYearPicker value={cls} onChange={setCls} />
      {!ready ? (
        <p className="text-sm text-muted">Choose a batch and an academic year.</p>
      ) : list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No online components">Online exams come from components whose exam type is online, in an approved assessment scheme.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Subject</th>
                <th className="px-4 py-2 font-medium">Component</th>
                <th className="px-4 py-2 font-medium">Exam</th>
                <th className="px-4 py-2 font-medium">Window</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((r) => (
                <tr key={r.componentId} className="border-t border-line">
                  <td className="px-4 py-2">
                    {r.subjectCode} · {r.subjectName}
                  </td>
                  <td className="px-4 py-2">
                    {r.componentName} <span className="text-muted">(out of {r.maxMarks})</span>
                  </td>
                  <td className="px-4 py-2">
                    {r.examId ? (
                      <Link href={`/online-exams/${r.examId}`} className="font-medium text-brand hover:underline">
                        {r.title}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-4 py-2">{r.opensAt ? `${when(r.opensAt)} to ${when(r.closesAt)}` : '—'}</td>
                  <td className="px-4 py-2">
                    <ExamStatus status={r.status} released={!!r.resultsReleasedAt} />
                  </td>
                  <td className="px-4 py-2 text-right">
                    {!r.examId && r.canManage ? (
                      <Button variant="secondary" onClick={() => setCreating(r)} aria-label={`Set an exam for ${r.subjectCode} ${r.componentName}`}>
                        Set exam
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ExamDialog
        open={creating !== null}
        create={creating ? { componentId: creating.componentId, batchId: cls.batchId, title: `${creating.subjectCode} ${creating.componentName}` } : undefined}
        onClose={() => setCreating(null)}
        onDone={(e) => router.push(`/online-exams/${e.id}`)}
      />
    </div>
  );
}
