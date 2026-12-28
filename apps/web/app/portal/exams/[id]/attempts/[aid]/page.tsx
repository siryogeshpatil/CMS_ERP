'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '@/components/academics';
import { when } from '@/components/exams';
import { type ExamSection, sectionRule } from '@/components/online';
import { useEnrolment } from '@/components/portal';
import { answerText, QuestionPicture, TYPE_LABELS } from '@/components/qbank';
import { Alert, Badge, Button, Dialog, Input, Textarea } from '@/components/ui';
import { api, ApiError, get, post } from '@/lib/api';
import { cn } from '@/lib/cn';

interface Q {
  id: string;
  position: number;
  type: string;
  body: string;
  hasImage: boolean;
  imageAlt: string | null;
  section: number | null;
  counts: boolean | null;
  marks: number;
  negativeMarks: number;
  options: { key: string; text: string }[];
  response: unknown;
  markedForReview: boolean;
  awarded: number | null;
  feedback: string | null;
  answer: unknown;
  explanation: string | null;
}
interface Attempt {
  id: string;
  examId: string;
  title: string;
  attemptNo: number;
  status: string;
  startedAt: string;
  deadlineAt: string;
  submittedAt: string | null;
  autoSubmitted: boolean;
  isLate: boolean;
  now: string;
  released: boolean;
  totalMarks: number | null;
  sections: ExamSection[];
  questions: Q[];
}

/** The section a question is in, with how many to answer there. */
function SectionNote({ a, q, full }: { a: Attempt; q: Q; full?: boolean }) {
  const sec = q.section ? a.sections[q.section - 1] : null;
  if (!sec) return null;
  const n = a.questions.filter((x) => x.section === q.section).length;
  return (
    <div className="rounded-md bg-surface px-3 py-2 text-sm">
      <p className="font-medium">{sec.title}</p>
      <p className="text-muted">{sectionRule(sec, n)}</p>
      {full && sec.instructions ? <p className="whitespace-pre-line">{sec.instructions}</p> : null}
    </div>
  );
}
type Ans = { response: unknown; markedForReview: boolean };

const blank = (r: unknown) => r === null || r === undefined || r === '' || (Array.isArray(r) && !r.length);

export default function AttemptPage() {
  const { id, aid } = useParams<{ id: string; aid: string }>();
  const en = useEnrolment()!;
  const base = `/me/enrolments/${en.enrolmentId}/attempts/${aid}`;
  const [data, setData] = useState<Attempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await get<Attempt>(base));
      setNeedsCode(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.slug === 'resume-code-required') setNeedsCode(true);
      else setError(errorText(e));
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  if (needsCode) return <ResumeCode examId={id} enrolmentId={en.enrolmentId} onDone={load} />;
  if (error && !data) return <Alert>{error}</Alert>;
  if (!data) return <p className="text-sm text-muted">Loading…</p>;
  if (data.status !== 'in_progress') return <Receipt a={data} examId={id} base={base} />;
  return <Taking key={data.id} a={data} base={base} onFinished={(a) => setData(a)} onReload={load} />;
}

/** The attempt is open on another device or sign-in: continue here with the invigilator's code. */
function ResumeCode({ examId, enrolmentId, onDone }: { examId: string; enrolmentId: string; onDone: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/me/enrolments/${enrolmentId}/online-exams/${examId}/attempts`, { resumeCode: code.trim() });
      await onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={go} aria-label="Continue with a resume code" className="space-y-3 rounded-lg border border-line bg-white p-4 text-sm">
      <h1 className="text-lg font-semibold text-navy">Ask your invigilator for a code</h1>
      <p>This attempt is open on another device or sign-in. To continue here, enter the six-digit code your invigilator gives you. Your saved answers and the timer carry on.</p>
      {error ? <Alert>{error}</Alert> : null}
      <label className="block space-y-1">
        <span className="font-medium">Resume code</span>
        <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </label>
      <Button type="submit" busy={busy} className="w-full">
        Continue the exam
      </Button>
    </form>
  );
}

function Taking({ a, base, onFinished, onReload }: { a: Attempt; base: string; onFinished: (a: Attempt) => void; onReload: () => Promise<void> }) {
  const backupKey = `ucmaqs-attempt-${a.id}`;
  const offset = useRef(Date.parse(a.now) - Date.now());
  const [answers, setAnswers] = useState<Record<string, Ans>>(() => {
    const out: Record<string, Ans> = {};
    for (const q of a.questions) out[q.id] = { response: q.response, markedForReview: q.markedForReview };
    return out;
  });
  const answersRef = useRef(answers);
  const dirty = useRef(new Map<string, number>());
  const seq = useRef(0);
  const saving = useRef(false);
  const finishing = useRef(false);
  const [current, setCurrent] = useState(0);
  const [saveState, setSaveState] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'offline' | 'error'; at?: string; message?: string }>({ kind: 'idle' });
  const [remaining, setRemaining] = useState(() => Date.parse(a.deadlineAt) - (Date.now() + offset.current));
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const backup = () => {
    const pending: Record<string, Ans> = {};
    for (const qid of dirty.current.keys()) pending[qid] = answersRef.current[qid];
    try {
      if (dirty.current.size) localStorage.setItem(backupKey, JSON.stringify(pending));
      else localStorage.removeItem(backupKey);
    } catch {
      // Storage can be full or blocked; the server copy is what counts.
    }
  };

  const save = useCallback(async (): Promise<'ok' | 'closed' | 'failed'> => {
    if (saving.current) return 'failed';
    if (!dirty.current.size) return 'ok';
    saving.current = true;
    const batch = [...dirty.current.entries()];
    setSaveState({ kind: 'saving' });
    try {
      const out = await api<{ closed: boolean; savedAt?: string }>('PUT', `${base}/answers`, {
        body: {
          answers: batch.map(([questionId]) => ({
            questionId,
            response: blank(answersRef.current[questionId].response) ? null : answersRef.current[questionId].response,
            markedForReview: answersRef.current[questionId].markedForReview,
          })),
        },
      });
      for (const [qid, n] of batch) if (dirty.current.get(qid) === n) dirty.current.delete(qid);
      backup();
      setSaveState({ kind: 'saved', at: out.savedAt });
      return 'ok';
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        setSaveState({ kind: 'offline' });
        return 'failed';
      }
      if (e instanceof ApiError && e.status === 409) return 'closed';
      setSaveState({ kind: 'error', message: errorText(e) });
      return 'failed';
    } finally {
      saving.current = false;
    }
  }, [base]);

  const change = (qid: string, patch: Partial<Ans>) => {
    const next = { ...answersRef.current, [qid]: { ...answersRef.current[qid], ...patch } };
    answersRef.current = next;
    setAnswers(next);
    dirty.current.set(qid, ++seq.current);
    backup();
  };

  // Answers kept on this device from an earlier visit that never reached the server.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(backupKey);
      if (!raw) return;
      const pending = JSON.parse(raw) as Record<string, Ans>;
      const next = { ...answersRef.current };
      for (const [qid, v] of Object.entries(pending)) {
        if (!next[qid]) continue;
        next[qid] = v;
        dirty.current.set(qid, ++seq.current);
      }
      answersRef.current = next;
      setAnswers(next);
      void save();
    } catch {
      localStorage.removeItem(backupKey);
    }
  }, [backupKey, save]);

  const finish = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const saved = await save();
    if (saved === 'closed') {
      await onReload();
      return;
    }
    try {
      onFinished(await post<Attempt>(`${base}/submit`));
      localStorage.removeItem(backupKey);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await onReload();
        return;
      }
      finishing.current = false;
      setSubmitting(false);
      setSubmitError(errorText(e));
    }
  }, [backupKey, base, onFinished, onReload, save]);

  // Save shortly after each change, and keep retrying every 15 seconds while anything is unsaved.
  useEffect(() => {
    const t = setTimeout(() => void save().then((r) => (r === 'closed' ? onReload() : undefined)), 1500);
    return () => clearTimeout(t);
  }, [answers, save, onReload]);
  useEffect(() => {
    const t = setInterval(() => void save().then((r) => (r === 'closed' ? onReload() : undefined)), 15000);
    return () => clearInterval(t);
  }, [save, onReload]);

  // The timer follows the server's clock; at zero the answers are saved and the attempt submitted.
  useEffect(() => {
    const t = setInterval(() => {
      const left = Date.parse(a.deadlineAt) - (Date.now() + offset.current);
      setRemaining(left);
      if (left <= 0) void finish();
    }, 1000);
    return () => clearInterval(t);
  }, [a.deadlineAt, finish]);

  // Leaving the exam page is recorded for the teacher.
  useEffect(() => {
    let away = false;
    const send = (kind: 'blur' | 'focus') => {
      if ((kind === 'blur') === away) return;
      away = kind === 'blur';
      void post(`${base}/events`, { kind }).catch(() => undefined);
    };
    const onVis = () => send(document.visibilityState === 'hidden' ? 'blur' : 'focus');
    const onBlur = () => send('blur');
    const onFocus = () => send('focus');
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current.size) e.preventDefault();
    };
    const onOnline = () => void save();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('online', onOnline);
    };
  }, [base, save]);

  const qs = a.questions;
  const q = qs[current];
  const unanswered = qs.filter((x) => blank(answers[x.id].response)).length;
  const review = qs.filter((x) => answers[x.id].markedForReview).length;
  const secs = Math.max(0, Math.floor(remaining / 1000));
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-20 -mx-4 flex items-center justify-between gap-3 border-b border-line bg-white px-4 py-2 md:top-12">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{a.title}</p>
          <p className="text-xs text-muted" aria-live="polite">
            {saveState.kind === 'saving'
              ? 'Saving…'
              : saveState.kind === 'saved'
                ? `All answers saved${saveState.at ? ` at ${new Date(saveState.at).toLocaleTimeString('en-IN', { timeStyle: 'short' })}` : ''}`
                : saveState.kind === 'offline'
                  ? 'Not saved yet'
                  : ' '}
          </p>
        </div>
        <p role="timer" aria-label="Time left" className={cn('shrink-0 rounded-md px-3 py-1 font-mono text-lg tabular-nums', secs < 300 ? 'bg-red-50 text-red-700' : 'bg-surface')}>
          {clock}
        </p>
      </div>

      {saveState.kind === 'offline' ? (
        <Alert tone="warning">No connection. Your answers are kept on this device and will be saved when the connection returns. Do not close this page.</Alert>
      ) : saveState.kind === 'error' ? (
        <Alert>{saveState.message}</Alert>
      ) : null}
      {remaining <= 0 ? <Alert tone="info">Time is up. Submitting your saved answers…</Alert> : null}

      <nav aria-label="Questions" className="flex flex-wrap gap-2">
        {qs.map((x, i) => {
          const done = !blank(answers[x.id].response);
          return (
            <button
              key={x.id}
              type="button"
              onClick={() => setCurrent(i)}
              aria-current={i === current ? 'step' : undefined}
              aria-label={`Question ${i + 1}${done ? ', answered' : ''}${answers[x.id].markedForReview ? ', marked for review' : ''}`}
              className={cn(
                'h-9 w-9 rounded-md border text-sm tabular-nums',
                done ? 'border-brand bg-brand text-white' : 'border-line bg-white',
                answers[x.id].markedForReview && 'ring-2 ring-amber-400 ring-offset-1',
                i === current && 'outline outline-2 outline-offset-2 outline-navy',
              )}
            >
              {i + 1}
            </button>
          );
        })}
      </nav>

      <section aria-label={`Question ${current + 1} of ${qs.length}`} className="space-y-4 rounded-lg border border-line bg-white p-4">
        <div className="flex items-baseline justify-between gap-2 text-sm text-muted">
          <span>
            Question {current + 1} of {qs.length} · {TYPE_LABELS[q.type]}
          </span>
          <span>
            {q.marks} mark{q.marks === 1 ? '' : 's'}
            {q.negativeMarks ? ` · −${q.negativeMarks} if wrong` : ''}
          </span>
        </div>
        <SectionNote a={a} q={q} full />
        <p className="whitespace-pre-line">{q.body}</p>
        {q.hasImage ? <QuestionPicture src={`/api/v1${base}/questions/${q.id}/image`} alt={q.imageAlt} /> : null}
        <AnswerInput q={q} value={answers[q.id].response} onChange={(response) => change(q.id, { response })} />
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={answers[q.id].markedForReview} onChange={(e) => change(q.id, { markedForReview: e.target.checked })} />
            Mark for review
          </label>
          {!blank(answers[q.id].response) ? (
            <button type="button" className="text-brand underline" onClick={() => change(q.id, { response: null })}>
              Clear answer
            </button>
          ) : null}
        </div>
      </section>

      <div className="flex justify-between gap-2">
        <Button variant="secondary" disabled={current === 0} onClick={() => setCurrent((c) => c - 1)}>
          Previous
        </Button>
        {current < qs.length - 1 ? (
          <Button variant="secondary" onClick={() => setCurrent((c) => c + 1)}>
            Next
          </Button>
        ) : null}
        <Button onClick={() => setConfirm(true)}>Submit exam</Button>
      </div>

      <Dialog open={confirm} title="Submit the exam?" onClose={() => setConfirm(false)}>
        <div className="space-y-4 text-sm">
          {submitError ? <Alert>{submitError}</Alert> : null}
          <p>
            You have answered {qs.length - unanswered} of {qs.length} question{qs.length === 1 ? '' : 's'}.
          </p>
          {unanswered ? <p className="font-medium text-red-700">{unanswered} unanswered.</p> : null}
          {review ? <p>{review} marked for review.</p> : null}
          <p>You cannot change your answers after submitting.</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Keep working
            </Button>
            <Button busy={submitting} onClick={() => void finish()}>
              Submit
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function AnswerInput({ q, value, onChange }: { q: Q; value: unknown; onChange: (v: unknown) => void }) {
  const name = `q-${q.id}`;
  if (q.type === 'mcq' || q.type === 'msq') {
    const multi = q.type === 'msq';
    const chosen = multi ? ((value as string[] | null) ?? []) : [value as string];
    return (
      <fieldset className="space-y-2">
        <legend className="sr-only">{multi ? 'Choose all that apply' : 'Choose one'}</legend>
        {multi ? <p className="text-sm text-muted">Choose all that apply.</p> : null}
        {q.options.map((o) => (
          <label key={o.key} className={cn('flex cursor-pointer items-start gap-3 rounded-md border p-3', chosen.includes(o.key) ? 'border-brand bg-brand/5' : 'border-line')}>
            <input
              type={multi ? 'checkbox' : 'radio'}
              name={name}
              className="mt-1"
              checked={chosen.includes(o.key)}
              onChange={(e) => onChange(multi ? (e.target.checked ? [...chosen, o.key] : chosen.filter((k) => k !== o.key)) : o.key)}
            />
            <span>{o.text}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  if (q.type === 'tf') {
    return (
      <fieldset className="flex gap-3">
        <legend className="sr-only">True or false</legend>
        {[true, false].map((b) => (
          <label key={String(b)} className={cn('flex flex-1 cursor-pointer items-center gap-2 rounded-md border p-3', value === b ? 'border-brand bg-brand/5' : 'border-line')}>
            <input type="radio" name={name} checked={value === b} onChange={() => onChange(b)} />
            {b ? 'True' : 'False'}
          </label>
        ))}
      </fieldset>
    );
  }
  if (q.type === 'numerical') {
    return (
      <Input
        type="number"
        step="any"
        inputMode="decimal"
        aria-label="Your answer"
        value={typeof value === 'number' ? String(value) : ''}
        onChange={(e) => onChange(e.target.value === '' || !Number.isFinite(Number(e.target.value)) ? null : Number(e.target.value))}
      />
    );
  }
  if (q.type === 'fib') {
    return <Input aria-label="Your answer" maxLength={500} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <Textarea aria-label="Your answer" rows={q.type === 'short' ? 4 : 10} maxLength={20000} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />
  );
}

function shown(q: Q): string | null {
  const r = q.response;
  if (blank(r)) return null;
  if (q.type === 'mcq' || q.type === 'msq') return (Array.isArray(r) ? (r as string[]) : [r as string]).map((k) => q.options.find((o) => o.key === k)?.text ?? k).join('; ');
  if (q.type === 'tf') return r ? 'True' : 'False';
  return String(r);
}

function Receipt({ a, examId, base }: { a: Attempt; examId: string; base: string }) {
  const answered = a.questions.filter((q) => !blank(q.response)).length;
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href={`/portal/exams/${examId}`} className="text-brand hover:underline">
          {a.title}
        </Link>
      </p>
      <section aria-label="Submission receipt" className="space-y-1 rounded-lg border border-line bg-white p-4 text-sm">
        <h1 className="text-lg font-semibold text-navy">Attempt {a.attemptNo} submitted</h1>
        <p>
          {a.autoSubmitted ? 'Submitted automatically when time ran out' : 'Submitted'} at {when(a.submittedAt)}.
          {a.isLate ? ' Some answers were saved after the deadline.' : ''}
        </p>
        <p>
          You answered {answered} of {a.questions.length} question{a.questions.length === 1 ? '' : 's'}. Reference: {a.id.slice(-8).toUpperCase()}
        </p>
        {a.released ? (
          <p className="pt-2 text-base font-semibold">Score: {a.totalMarks ?? '—'}</p>
        ) : (
          <p className="pt-2 text-muted">Your score will appear here when your teacher releases the results.</p>
        )}
      </section>
      {a.released ? (
        <ol className="space-y-3">
          {a.questions.map((q, i) => (
            <li key={q.id} className="space-y-2 rounded-lg border border-line bg-white p-4 text-sm">
              {q.section && q.section !== a.questions[i - 1]?.section ? <SectionNote a={a} q={q} /> : null}
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">Question {q.position}</span>
                <span className="flex items-center gap-2">
                  {q.counts === false ? <Badge tone="neutral">Not counted</Badge> : null}
                  <Badge tone={q.awarded === null ? 'neutral' : q.awarded >= q.marks ? 'good' : q.awarded > 0 ? 'warn' : 'bad'}>
                    {q.awarded ?? 0}/{q.marks}
                  </Badge>
                </span>
              </div>
              <p className="whitespace-pre-line">{q.body}</p>
              {q.hasImage ? <QuestionPicture src={`/api/v1${base}/questions/${q.id}/image`} alt={q.imageAlt} /> : null}
              <p>
                <span className="text-muted">Your answer: </span>
                {shown(q) ?? 'Not answered'}
              </p>
              {q.answer !== null && q.answer !== undefined ? (
                <p>
                  <span className="text-muted">Correct answer: </span>
                  {answerText({ type: q.type, answer: q.answer, options: q.options })}
                </p>
              ) : null}
              {q.explanation ? <p className="text-muted">{q.explanation}</p> : null}
              {q.feedback ? <p className="whitespace-pre-line">Teacher’s feedback: {q.feedback}</p> : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
