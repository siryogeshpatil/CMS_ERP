'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ImportButton } from '@/components/imports';
import { DIFFICULTY_LABELS, type Question, QuestionDialog, QuestionStatus, TYPE_LABELS } from '@/components/qbank';
import { Alert, Button, EmptyState, PageHeader, Select } from '@/components/ui';
import type { Page } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Subject {
  id: string;
  code: string;
  name: string;
}

export default function QuestionBankPage() {
  return (
    <Suspense>
      <QuestionBank />
    </Suspense>
  );
}

function QuestionBank() {
  const { can } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const subjectId = params.get('subjectId') ?? '';
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [creating, setCreating] = useState(false);
  const subjects = useResource<Page<Subject>>('/subjects?limit=200&status=active');
  const meta = useResource<{ canManage: boolean }>(subjectId ? `/questions/subjects/${subjectId}` : null);
  const list = useResource<Page<Question>>(
    subjectId ? `/questions?subjectId=${subjectId}&limit=200${status ? `&status=${status}` : ''}${type ? `&type=${type}` : ''}` : null,
  );
  const writes = can('qbk.question.manage_own') || can('qbk.question.manage_any');

  return (
    <div>
      <PageHeader
        title="Question bank"
        description="Questions by subject, with unit, difficulty, Bloom level and course outcomes. Exams use only approved questions; a question students have seen is never edited, only replaced by a new version."
        actions={
          writes && subjectId && meta.data?.canManage ? (
            <div className="flex gap-2">
              <ImportButton template="QB-v1" context={{ subjectId }} title="Import questions from Excel" onDone={list.reload} />
              <Button onClick={() => setCreating(true)}>New question</Button>
            </div>
          ) : null
        }
      />
      <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-3">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Subject</span>
          <Select aria-label="Subject" value={subjectId} onChange={(e) => router.replace(`/question-bank${e.target.value ? `?subjectId=${e.target.value}` : ''}`)}>
            <option value="">{subjects.data ? 'Select a subject…' : 'Loading…'}</option>
            {subjects.data?.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Status</span>
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any</option>
            <option value="draft">Waiting for approval</option>
            <option value="approved">Approved</option>
            <option value="retired">Retired</option>
          </Select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Type</span>
          <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Any</option>
            {Object.entries(TYPE_LABELS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {!subjectId ? (
        <p className="text-sm text-muted">Choose a subject.</p>
      ) : list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="No questions yet" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Question</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium">Marks</th>
                <th className="px-4 py-2 font-medium">Difficulty</th>
                <th className="px-4 py-2 font-medium">Unit</th>
                <th className="px-4 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.data.map((q) => (
                <tr key={q.id} className="border-t border-line align-top">
                  <td className="max-w-md px-4 py-2">
                    <Link href={`/question-bank/${q.id}`} className="line-clamp-2 text-brand hover:underline">
                      {q.body}
                    </Link>
                    {q.versionNo > 1 ? <span className="text-xs text-muted">version {q.versionNo}</span> : null}
                  </td>
                  <td className="px-4 py-2">{TYPE_LABELS[q.type]}</td>
                  <td className="px-4 py-2 tabular-nums">
                    {q.marks}
                    {q.negativeMarks ? <span className="text-muted"> (−{q.negativeMarks})</span> : null}
                  </td>
                  <td className="px-4 py-2">{DIFFICULTY_LABELS[q.difficulty]}</td>
                  <td className="px-4 py-2">{q.unitNo ?? '—'}</td>
                  <td className="px-4 py-2">
                    <QuestionStatus status={q.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <QuestionDialog open={creating} subjectId={subjectId} onClose={() => setCreating(false)} onDone={(q) => router.push(`/question-bank/${q.id}`)} />
    </div>
  );
}
