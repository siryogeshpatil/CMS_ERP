'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { Alert, Button, EmptyState, PageHeader, Select } from '@/components/ui';
import { post } from '@/lib/api';

interface Comment {
  id: string;
  instanceId: string;
  title: string;
  questionCode: string;
  text: string;
  status: string;
  submittedOn: string;
}

export default function FeedbackCommentsPage() {
  const [status, setStatus] = useState('pending');
  const list = useResource<{ data: Comment[] }>(`/feedback/comments?status=${status}`);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const decide = async (id: string, to: 'approved' | 'hidden') => {
    setBusy(id + to);
    setError(null);
    try {
      await post(`/feedback/comments/${id}`, { status: to });
      list.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <div>
      <PageHeader
        title="Feedback comments"
        description="Written comments reach teachers only after they are approved here. You never see who wrote a comment; hide anything abusive or that could identify a student."
      />
      <div className="mb-4 max-w-xs">
        <Select aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="pending">Waiting for a decision</option>
          <option value="approved">Approved</option>
          <option value="hidden">Hidden</option>
        </Select>
      </div>
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {list.error ? (
        <Alert>{errorText(list.error)}</Alert>
      ) : !list.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !list.data.data.length ? (
        <EmptyState title="Nothing here" />
      ) : (
        <ul className="space-y-3">
          {list.data.data.map((c) => (
            <li key={c.id} aria-label={c.text} className="rounded-lg border border-line bg-white p-4 text-sm">
              <p className="mb-1 text-muted">
                {c.title} · {c.submittedOn}
              </p>
              <p className="whitespace-pre-line">{c.text}</p>
              <div className="mt-3 flex gap-2">
                {c.status !== 'approved' ? (
                  <Button busy={busy === c.id + 'approved'} onClick={() => decide(c.id, 'approved')}>
                    Approve
                  </Button>
                ) : null}
                {c.status !== 'hidden' ? (
                  <Button variant="secondary" busy={busy === c.id + 'hidden'} onClick={() => decide(c.id, 'hidden')}>
                    Hide
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
