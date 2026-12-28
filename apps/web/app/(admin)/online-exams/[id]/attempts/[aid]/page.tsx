'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type ExamSection, type OnlineExam, sectionRule } from '@/components/online';
import { answerText, OBJECTIVE, QuestionPicture, TYPE_LABELS } from '@/components/qbank';
import { Alert, Badge, Button, Input, PageHeader, Textarea } from '@/components/ui';
import { api, post } from '@/lib/api';

interface AttemptQuestion {
  id: string;
  position: number;
  type: string;
  body: string;
  hasImage: boolean;
  imageAlt: string | null;
  section: number | null;
  counts: boolean;
  options: { key: string; text: string }[];
  answer: unknown;
  marks: number;
  negativeMarks: number;
  explanation: string | null;
  optionOrder: string[];
  response: unknown;
  autoMarks: number | null;
  manualMarks: number | null;
  feedback: string | null;
  evaluatedBy: string | null;
}
interface Attempt {
  id: string;
  attemptNo: number;
  status: string;
  startedAt: string;
  deadlineAt: string;
  submittedAt: string | null;
  autoSubmitted: boolean;
  isLate: boolean;
  autoMarks: number | null;
  manualMarks: number | null;
  totalMarks: number | null;
  pendingManual: number;
  sections: ExamSection[];
  enrolmentNo: string;
  studentName: string;
  questions: AttemptQuestion[];
  events: { kind: string; at: string; ip: string | null }[];
  autosaves: number;
}

const EVENT_LABELS: Record<string, string> = {
  start: 'Started',
  resume: 'Came back to the attempt',
  blur: 'Left the exam page',
  focus: 'Returned to the exam page',
  session_change: 'Continued from another sign-in',
  ip_change: 'Network address changed',
  submit: 'Submitted',
  auto_submit: 'Submitted automatically when time ran out',
  late_save_refused: 'A save after the deadline was refused',
  resume_code_issued: 'Resume code given',
  resume_code_used: 'Continued on another device with a resume code',
  resume_code_refused: 'A wrong or expired resume code was refused',
};

const responseText = (q: AttemptQuestion) => {
  const r = q.response;
  if (r === null || r === undefined || r === '' || (Array.isArray(r) && !r.length)) return null;
  if (q.type === 'mcq' || q.type === 'msq') {
    const keys = Array.isArray(r) ? (r as string[]) : [r as string];
    return keys.map((k) => `${k}. ${q.options.find((o) => o.key === k)?.text ?? ''}`).join('; ');
  }
  if (q.type === 'tf') return r ? 'True' : 'False';
  return String(r);
};

export default function AttemptMarkingPage() {
  const { id, aid } = useParams<{ id: string; aid: string }>();
  const exam = useResource<OnlineExam>(`/online-exams/${id}`);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const attempt = useResource<Attempt>(`/online-exams/${id}/attempts/${aid}`);
  if (exam.error || attempt.error) return <Alert>{errorText(exam.error ?? attempt.error)}</Alert>;
  if (!exam.data || !attempt.data) return <p className="text-sm text-muted">Loading…</p>;
  const e = exam.data;
  const a = attempt.data;
  const canMark = !!e.canManage && a.status === 'submitted' && !e.resultsReleasedAt;
  const giveCode = async () => {
    setCodeError(null);
    try {
      setCode(await post<{ code: string; expiresAt: string }>(`/online-exams/${id}/attempts/${aid}/resume-code`));
      attempt.reload();
    } catch (err) {
      setCodeError(errorText(err));
    }
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href={`/online-exams/${id}`} className="text-brand hover:underline">
          {e.title}
        </Link>
      </p>
      <PageHeader
        title={`${a.studentName} · attempt ${a.attemptNo}`}
        description={`${a.enrolmentNo} · started ${when(a.startedAt)}${a.submittedAt ? ` · submitted ${when(a.submittedAt)}` : ''}`}
      />
      {e.canManage && e.resumeCodeRequired && a.status === 'in_progress' ? (
        <section aria-label="Resume code" className="mb-4 space-y-2 rounded-lg border border-line bg-white p-4 text-sm">
          <p>If the student has to continue on another device or after signing in again, give them a code. It works once, within 15 minutes.</p>
          {code ? (
            <p role="status">
              Resume code <span className="font-mono text-lg font-semibold tracking-widest">{code.code}</span>, valid until{' '}
              {new Date(code.expiresAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}. A new code replaces it.
            </p>
          ) : null}
          {codeError ? <Alert>{codeError}</Alert> : null}
          <Button variant="secondary" onClick={giveCode}>
            {code ? 'Give a new code' : 'Give a resume code'}
          </Button>
        </section>
      ) : null}
      <section aria-label="Score" className="mb-6 flex flex-wrap gap-6 rounded-lg border border-line bg-white p-4 text-sm">
        <div>
          <p className="text-muted">Status</p>
          {a.status === 'in_progress' ? <Badge tone="warn">In progress</Badge> : <Badge tone="good">Submitted</Badge>}
          {a.autoSubmitted ? <span className="ml-2 text-muted">when time ran out</span> : null}
          {a.isLate ? <span className="ml-2 text-muted">late</span> : null}
        </div>
        <div>
          <p className="text-muted">Automatic marks</p>
          <p>{a.autoMarks ?? 0}</p>
        </div>
        <div>
          <p className="text-muted">Teacher’s marks</p>
          <p>{a.manualMarks ?? 0}</p>
        </div>
        <div>
          <p className="text-muted">Total</p>
          <p className="font-semibold">{a.pendingManual ? `${a.pendingManual} answer${a.pendingManual === 1 ? '' : 's'} to mark` : `${a.totalMarks} of ${e.maxMarks}`}</p>
        </div>
      </section>

      <ol className="space-y-4">
        {a.questions.map((q, i) => (
          <li key={q.id} className="space-y-2">
            {q.section && q.section !== a.questions[i - 1]?.section && a.sections[q.section - 1] ? (
              <h2 className="pt-2 font-semibold">
                {a.sections[q.section - 1].title}{' '}
                <span className="font-normal text-muted">
                  · {sectionRule(a.sections[q.section - 1], a.questions.filter((x) => x.section === q.section).length)}
                </span>
              </h2>
            ) : null}
            <QuestionMarking examId={id} attemptId={aid} q={q} canMark={canMark} onSaved={attempt.reload} />
          </li>
        ))}
      </ol>

      <section aria-labelledby="log" className="mt-6">
        <h2 id="log" className="mb-2 text-lg font-semibold">
          Activity
        </h2>
        <p className="mb-2 text-sm text-muted">Answers were saved {a.autosaves} time{a.autosaves === 1 ? '' : 's'}.</p>
        <ul className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
          {a.events.map((v, i) => (
            <li key={i} className="flex justify-between gap-4 px-4 py-2">
              <span>{EVENT_LABELS[v.kind] ?? v.kind}</span>
              <span className="text-muted">
                {when(v.at)}
                {v.ip ? ` · ${v.ip}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function QuestionMarking({ examId, attemptId, q, canMark, onSaved }: { examId: string; attemptId: string; q: AttemptQuestion; canMark: boolean; onSaved: () => void }) {
  const objective = OBJECTIVE.has(q.type);
  const [marks, setMarks] = useState(q.manualMarks === null ? '' : String(q.manualMarks));
  const [feedback, setFeedback] = useState(q.feedback ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answered = responseText(q);
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/online-exams/${examId}/attempts/${attemptId}/questions/${q.id}/marks`, {
        body: { marks: marks === '' ? null : Number(marks), feedback: feedback.trim() || null },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article aria-label={`Question ${q.position}`} className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">
          Question {q.position} · {TYPE_LABELS[q.type]}
        </p>
        <p className="text-muted">
          {!q.counts ? <Badge tone="neutral">Not counted</Badge> : null} {q.marks} mark{q.marks === 1 ? '' : 's'}
          {q.negativeMarks ? ` (−${q.negativeMarks} if wrong)` : ''}
        </p>
      </div>
      <p className="whitespace-pre-line">{q.body}</p>
      {q.hasImage ? <QuestionPicture src={`/api/v1/questions/${q.id}/image`} alt={q.imageAlt} /> : null}
      {q.options.length ? (
        <ol className="space-y-1">
          {q.options.map((o) => (
            <li key={o.key}>
              <span className="font-medium">{o.key}.</span> {o.text}
            </li>
          ))}
        </ol>
      ) : null}
      <div className="rounded-md bg-slate-50 p-3">
        <p className="text-muted">Student’s answer</p>
        <p className="whitespace-pre-line">{answered ?? <span className="text-muted">Not answered</span>}</p>
      </div>
      {objective ? (
        <p>
          Correct answer: {answerText(q)} · <span className="font-medium">awarded {q.autoMarks ?? 0}</span>
        </p>
      ) : canMark ? (
        <form onSubmit={save} className="space-y-2">
          {error ? <Alert>{error}</Alert> : null}
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-muted">Marks (out of {q.marks})</span>
              <Input
                type="number"
                min={0}
                max={q.marks}
                step={0.25}
                aria-label={`Marks for question ${q.position}`}
                value={marks}
                onChange={(ev) => setMarks(ev.target.value)}
                className="w-28"
              />
            </label>
            <Button type="submit" busy={busy}>
              Save marks
            </Button>
          </div>
          <Textarea rows={2} aria-label={`Feedback for question ${q.position}`} placeholder="Feedback for the student (optional)" maxLength={5000} value={feedback} onChange={(ev) => setFeedback(ev.target.value)} />
          {q.autoMarks === 0 && q.manualMarks === null ? <p className="text-muted">Unanswered, so it scores 0 unless you enter marks.</p> : null}
        </form>
      ) : (
        <p>
          {q.manualMarks !== null ? (
            <>
              <span className="font-medium">Awarded {q.manualMarks}</span>
              {q.evaluatedBy ? <span className="text-muted"> by {q.evaluatedBy}</span> : null}
            </>
          ) : q.autoMarks !== null ? (
            <span className="font-medium">Awarded {q.autoMarks}</span>
          ) : (
            <span className="text-muted">Not marked yet</span>
          )}
          {q.feedback ? <span className="mt-1 block whitespace-pre-line">{q.feedback}</span> : null}
        </p>
      )}
      {q.explanation ? <p className="text-muted">Explanation: {q.explanation}</p> : null}
    </article>
  );
}
