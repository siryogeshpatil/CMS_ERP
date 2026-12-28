'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { answerText, BLOOM_LABELS, DIFFICULTY_LABELS, type Question, QuestionDialog, QuestionPicture, QuestionStatus, TYPE_LABELS } from '@/components/qbank';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';

export default function QuestionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useResource<Question>(`/questions/${id}`);
  const [editing, setEditing] = useState<'edit' | 'version' | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (q.error) return <Alert>{errorText(q.error)}</Alert>;
  if (!q.data) return <p className="text-sm text-muted">Loading…</p>;
  const x = q.data;

  const act = async (what: 'approve' | 'retire') => {
    setBusy(what);
    setError(null);
    try {
      await api('POST', `/questions/${id}/${what}`, { body: {}, ifMatch: x.version });
      q.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href={`/question-bank?subjectId=${x.subjectId}`} className="text-brand hover:underline">
          Question bank · {x.subjectCode}
        </Link>
      </p>
      <PageHeader
        title={`${TYPE_LABELS[x.type]} · ${x.marks} mark${x.marks === 1 ? '' : 's'}`}
        description={`${x.subjectCode} ${x.subjectName} · version ${x.versionNo}${x.createdBy ? ` · written by ${x.createdBy}` : ''}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {x.canManage && x.status !== 'retired' ? (
              <Button variant="secondary" onClick={() => setEditing(x.used ? 'version' : 'edit')}>
                {x.used ? 'New version' : 'Edit'}
              </Button>
            ) : null}
            {x.canApprove && x.status === 'draft' ? (
              <Button busy={busy === 'approve'} onClick={() => act('approve')}>
                Approve
              </Button>
            ) : null}
            {x.canApprove && x.status !== 'retired' ? (
              <Button variant="secondary" busy={busy === 'retire'} onClick={() => act('retire')}>
                Retire
              </Button>
            ) : null}
          </div>
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      <section aria-label="Question" className="space-y-4 rounded-lg border border-line bg-white p-4 text-sm">
        <QuestionStatus status={x.status} />
        <p className="whitespace-pre-line text-base">{x.body}</p>
        {x.imageId ? <QuestionPicture src={`/api/v1/questions/${x.id}/image?v=${x.imageId}`} alt={x.imageAlt} /> : null}
        {x.options.length ? (
          <ol className="space-y-1">
            {x.options.map((o) => (
              <li key={o.key}>
                <span className="font-medium">{o.key}.</span> {o.text}
              </li>
            ))}
          </ol>
        ) : null}
        <dl className="grid gap-3 md:grid-cols-3">
          <div>
            <dt className="text-muted">Correct answer</dt>
            <dd className="font-medium">{answerText(x)}</dd>
          </div>
          <div>
            <dt className="text-muted">Negative marks</dt>
            <dd>{x.negativeMarks || '—'}</dd>
          </div>
          <div>
            <dt className="text-muted">Difficulty · Bloom</dt>
            <dd>
              {DIFFICULTY_LABELS[x.difficulty]} · {x.bloomLevel ? BLOOM_LABELS[x.bloomLevel] : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Unit</dt>
            <dd>{x.unitNo ? `${x.unitNo}. ${x.unitTitle}` : '—'}</dd>
          </div>
          <div>
            <dt className="text-muted">Course outcomes</dt>
            <dd>{x.coCodes.join(', ') || '—'}</dd>
          </div>
          <div>
            <dt className="text-muted">Approved</dt>
            <dd>{x.approvedBy ? `by ${x.approvedBy}` : '—'}</dd>
          </div>
        </dl>
        {x.explanation ? (
          <div>
            <p className="text-muted">Explanation</p>
            <p className="whitespace-pre-line">{x.explanation}</p>
          </div>
        ) : null}
        {x.used ? <Alert tone="info">Students have seen this question, so it cannot be edited; a change makes a new version.</Alert> : null}
        {x.versions && x.versions.length > 1 ? (
          <div>
            <p className="text-muted">Versions</p>
            <ul className="flex flex-wrap gap-3">
              {x.versions.map((v) => (
                <li key={v.id}>
                  {v.id === x.id ? (
                    <span className="font-medium">Version {v.versionNo}</span>
                  ) : (
                    <Link href={`/question-bank/${v.id}`} className="text-brand hover:underline">
                      Version {v.versionNo}
                    </Link>
                  )}{' '}
                  <span className="text-muted">({v.status})</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      <QuestionDialog
        open={editing !== null}
        subjectId={x.subjectId}
        existing={x}
        mode={editing ?? 'edit'}
        onClose={() => setEditing(null)}
        onDone={(n) => {
          setEditing(null);
          if (n.id !== x.id) router.push(`/question-bank/${n.id}`);
          else q.reload();
        }}
      />
    </div>
  );
}
