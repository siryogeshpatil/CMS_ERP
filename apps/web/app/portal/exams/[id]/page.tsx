'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type ExamSection, sectionRule } from '@/components/online';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge, Button, Dialog } from '@/components/ui';
import { post } from '@/lib/api';

interface ExamInfo {
  id: string;
  title: string;
  instructions: string;
  opensAt: string;
  closesAt: string;
  durationMinutes: number;
  attemptsAllowed: number;
  scorePolicy: string;
  status: string;
  questionCount: number;
  maxMarks: number;
  sections: (ExamSection & { questions: number })[];
  subjectCode: string;
  subjectName: string;
  negativeMarking: boolean;
  released: boolean;
  now: string;
  attempts: { id: string; attemptNo: number; status: string; startedAt: string; submittedAt: string | null; autoSubmitted: boolean; isLate: boolean; totalMarks: number | null }[];
}

export default function PortalExam() {
  const { id } = useParams<{ id: string }>();
  const en = useEnrolment()!;
  const router = useRouter();
  const r = useResource<ExamInfo>(`/me/enrolments/${en.enrolmentId}/online-exams/${id}`);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const x = r.data;
  const now = Date.parse(x.now);
  const open = x.status === 'published' && now >= Date.parse(x.opensAt) && now < Date.parse(x.closesAt);
  const current = x.attempts.find((a) => a.status === 'in_progress');
  const left = x.attemptsAllowed - x.attempts.length;
  const minutesLeft = Math.floor((Date.parse(x.closesAt) - now) / 60000);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await post<{ attemptId: string }>(`/me/enrolments/${en.enrolmentId}/online-exams/${id}/attempts`);
      router.push(`/portal/exams/${id}/attempts/${out.attemptId}`);
    } catch (e) {
      setError(errorText(e));
      setConfirm(false);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/portal/exams" className="text-brand hover:underline">
          Online exams
        </Link>
      </p>
      <div>
        <h1 className="text-lg font-semibold text-navy">{x.title}</h1>
        <p className="text-sm text-muted">
          {x.subjectCode} · {x.subjectName}
        </p>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      <section aria-label="About this exam" className="space-y-2 rounded-lg border border-line bg-white p-4 text-sm">
        <p>
          Open from <span className="font-medium">{when(x.opensAt)}</span> to <span className="font-medium">{when(x.closesAt)}</span>
        </p>
        <p>
          {x.questionCount} question{x.questionCount === 1 ? '' : 's'} · {x.maxMarks} marks · {x.durationMinutes} minutes
        </p>
        <p>
          {x.attemptsAllowed === 1 ? 'One attempt' : `${x.attemptsAllowed} attempts (${x.scorePolicy === 'best' ? 'your best score counts' : 'your last attempt counts'})`}
        </p>
        {x.sections.length ? (
          <ol aria-label="Sections" className="space-y-1 border-t border-line pt-2">
            {x.sections.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{s.title}</span>: {sectionRule(s, s.questions).toLowerCase()}
              </li>
            ))}
          </ol>
        ) : null}
        {x.negativeMarking ? <p className="font-medium text-red-700">Wrong answers to some questions lose marks. Leaving a question blank loses nothing.</p> : null}
        {x.instructions ? <p className="whitespace-pre-line border-t border-line pt-2">{x.instructions}</p> : null}
        <p className="border-t border-line pt-2 text-muted">
          The timer starts when you begin and does not stop if you close the page. Answers are saved as you go; if time runs out, what you have saved is submitted.
        </p>
      </section>

      {current ? (
        <Button className="w-full" onClick={() => router.push(`/portal/exams/${id}/attempts/${current.id}`)}>
          Continue the exam
        </Button>
      ) : open && left > 0 ? (
        <Button className="w-full" onClick={() => setConfirm(true)}>
          {x.attempts.length ? 'Start another attempt' : 'Start the exam'}
        </Button>
      ) : x.status === 'published' && now < Date.parse(x.opensAt) ? (
        <Alert tone="info">The exam opens at {when(x.opensAt)}.</Alert>
      ) : !x.attempts.length ? (
        <Alert tone="warning">The exam has closed.</Alert>
      ) : null}

      {x.attempts.length ? (
        <section aria-label="My attempts">
          <h2 className="mb-2 text-sm font-semibold text-muted">My attempts</h2>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {x.attempts.map((a) => (
              <li key={a.id}>
                <Link href={`/portal/exams/${id}/attempts/${a.id}`} className="flex items-center justify-between gap-3 p-4 hover:bg-surface">
                  <span>
                    Attempt {a.attemptNo}
                    <span className="block text-muted">
                      {a.submittedAt ? `Submitted ${when(a.submittedAt)}${a.autoSubmitted ? ' (time ran out)' : ''}` : `Started ${when(a.startedAt)}`}
                    </span>
                  </span>
                  {a.status === 'in_progress' ? (
                    <Badge tone="warn">In progress</Badge>
                  ) : a.totalMarks !== null ? (
                    <span className="font-semibold tabular-nums">
                      {a.totalMarks}/{x.maxMarks}
                    </span>
                  ) : (
                    <Badge>{x.released ? 'Submitted' : 'Awaiting results'}</Badge>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Dialog open={confirm} title="Start the exam?" onClose={() => setConfirm(false)}>
        <div className="space-y-4 text-sm">
          <p>
            You will have {x.durationMinutes} minutes
            {minutesLeft < x.durationMinutes ? `, but the exam closes in ${Math.max(minutesLeft, 0)} minutes, so you will have less` : ''}. The timer keeps running if you leave the page.
          </p>
          {left > 1 ? <p>This uses one of your {left} remaining attempts.</p> : <p>This is your only remaining attempt.</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Not yet
            </Button>
            <Button busy={busy} onClick={start}>
              Start now
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
