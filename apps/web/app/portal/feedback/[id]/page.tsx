'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type Answers, type FbQuestion, FeedbackFields, visibleQuestions } from '@/components/feedback';
import { useEnrolment } from '@/components/portal';
import { Alert, Button } from '@/components/ui';
import { post } from '@/lib/api';

interface Form {
  id: string;
  title: string;
  formName: string;
  confidential: boolean;
  questions: FbQuestion[];
  subjectCode: string | null;
  subjectName: string | null;
  teacherName: string | null;
  opensAt: string;
  closesAt: string;
  submittedAt: string | null;
  now: string;
}

const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

export default function PortalFeedbackForm() {
  const { id } = useParams<{ id: string }>();
  const e = useEnrolment()!;
  const url = `/me/enrolments/${e.enrolmentId}/feedback/${id}`;
  const r = useResource<Form>(url);
  const [answers, setAnswers] = useState<Answers>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const f = r.data;
  const open = !f.submittedAt && Date.parse(f.now) < Date.parse(f.closesAt);
  // Only the questions shown for the answers so far count, and only their answers are sent.
  const shown = visibleQuestions(f.questions, Object.fromEntries(Object.entries(answers).filter(([, v]) => !blank(v))));
  const missing = shown.filter((q) => q.mandatory && blank(answers[q.code])).length;

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const codes = new Set(shown.map((q) => q.code));
      const body = Object.fromEntries(Object.entries(answers).filter(([k, v]) => codes.has(k) && !blank(v)));
      await post(url, { answers: body });
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/portal/feedback" className="text-brand hover:underline">
          Feedback
        </Link>
      </p>
      <div>
        <h1 className="text-lg font-semibold text-navy">{f.title}</h1>
        <p className="text-sm text-muted">
          {f.formName}
          {f.teacherName ? ` · ${f.teacherName}` : ''}
        </p>
      </div>
      {f.confidential ? (
        <Alert tone="info">This feedback is confidential. Your teachers cannot see who answered or what any one student said.</Alert>
      ) : (
        <Alert tone="warning">This form is not confidential: your answers are kept with your name.</Alert>
      )}
      {f.submittedAt ? (
        <section aria-label="Receipt" className="rounded-lg border border-line bg-white p-4 text-sm">
          <p className="font-semibold text-navy">Thank you. Your feedback was received on {when(f.submittedAt)}.</p>
          <p className="text-muted">You can give feedback once for each form.</p>
        </section>
      ) : !open ? (
        <Alert tone="warning">This feedback closed at {when(f.closesAt)}.</Alert>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-muted">Open until {when(f.closesAt)}.</p>
          <FeedbackFields questions={f.questions} value={answers} onChange={setAnswers} />
          {error ? <Alert>{error}</Alert> : null}
          <Button type="submit" className="w-full" busy={busy} disabled={missing > 0}>
            {missing ? `Answer ${missing} more required question${missing === 1 ? '' : 's'}` : 'Send feedback'}
          </Button>
        </form>
      )}
    </div>
  );
}
