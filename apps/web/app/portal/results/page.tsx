'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ResultBadge } from '@/components/exams';
import { useEnrolment } from '@/components/portal';
import { Alert, Button, Input, Select } from '@/components/ui';
import { post } from '@/lib/api';

interface Result {
  periodSeq: number;
  revision: number;
  publishedAt: string;
  status: string;
  sgpa: number | null;
  cgpa: number | null;
  creditsAttempted: number;
  creditsEarned: number;
  backlogs: number;
  subjects: { code: string; name: string; credits: number; total: number; max: number; grace: number; grade: string; points: number; withheld: boolean }[];
}

export default function PortalResults() {
  const e = useEnrolment()!;
  const r = useResource<{ data: Result[] }>(`/me/enrolments/${e.enrolmentId}/results`);
  const credits = useResource<{ data: { code: string; name: string; fromSubjectCode: string; fromInstitution: string; credits: number; grade: string | null }[] }>(
    `/me/enrolments/${e.enrolmentId}/credits`,
  );
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Results</h1>
      {credits.data?.data.length ? (
        <section aria-label="Credits carried over" className="rounded-lg border border-line bg-white p-4">
          <h2 className="font-semibold text-navy">Credits carried over</h2>
          <p className="text-xs text-muted">Subjects passed before your transfer. You do not take these again.</p>
          <ul className="mt-2 divide-y divide-line text-sm">
            {credits.data.data.map((c) => (
              <li key={c.code} className="py-1">
                {c.code} · {c.name}: {c.credits} credits{c.grade ? `, grade ${c.grade}` : ''} (as {c.fromSubjectCode} at {c.fromInstitution})
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {!r.data.data.length && !credits.data?.data.length ? <p className="text-sm text-muted">No results have been published yet.</p> : null}
      {[...r.data.data].reverse().map((x) => (
        <section key={x.periodSeq} aria-label={`Period ${x.periodSeq}`} className="rounded-lg border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">Period {x.periodSeq}</h2>
            <div className="flex items-center gap-3">
              <a className="text-sm text-brand hover:underline" href={`/api/v1/me/enrolments/${e.enrolmentId}/grade-cards/${x.periodSeq}`} download>
                Grade card (PDF)
              </a>
              <ResultBadge status={x.status} />
            </div>
          </div>
          <p className="text-xs text-muted">
            Published {new Date(x.publishedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
            {x.revision > 1 ? ` · revision ${x.revision}` : ''}
          </p>
          <dl className="mt-3 grid grid-cols-4 gap-2 text-center text-sm">
            {[
              ['SGPA', x.sgpa ?? '—'],
              ['CGPA', x.cgpa ?? '—'],
              ['Credits', `${x.creditsEarned}/${x.creditsAttempted}`],
              ['Backlogs', x.backlogs],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md bg-surface p-2">
                <dt className="text-xs text-muted">{k}</dt>
                <dd className="font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <ul className="mt-3 divide-y divide-line">
            {x.subjects.map((s) => (
              <li key={s.code} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {s.code} · {s.name}
                  </p>
                  <p className="text-muted">
                    {s.total}/{s.max}
                    {s.grace ? ` + ${s.grace} grace` : ''} · {s.credits} credits
                  </p>
                </div>
                <span className="shrink-0 font-semibold">{s.withheld ? 'Withheld' : `${s.grade} (${s.points})`}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <Revaluation enrolmentId={e.enrolmentId} />
      <Reexams enrolmentId={e.enrolmentId} />
    </div>
  );
}

interface Revaluable {
  markId: string;
  periodSeq: number;
  subjectCode: string;
  subjectName: string;
  componentName: string;
  marks: number;
  maxMarks: number;
  openUntil: string;
  open: boolean;
  request: null | { id: string; status: 'requested' | 'decided' | 'rejected'; finalMarks: number | null; note: string | null; fee: ExamFee };
}
type ExamFee = { number: string; amount: number; balance: number; dueDate: string; status: string; settled: boolean } | null;

/** What the student still owes for a request, with a link to pay it. */
function FeeDue({ fee }: { fee: ExamFee }) {
  if (!fee || fee.settled || fee.status === 'cancelled') return null;
  const due = new Date(`${fee.dueDate}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });
  return (
    <p className="text-danger">
      Fee ₹{fee.balance} to pay by {due} ({fee.number}).{' '}
      <a href="/portal/fees" className="underline">
        Pay on the Fees page
      </a>
      . It is taken up once paid.
    </p>
  );
}

/** Marks the student may ask to have revalued, within the window their regulation allows. */
function Revaluation({ enrolmentId }: { enrolmentId: string }) {
  const r = useResource<{ data: Revaluable[] }>(`/me/enrolments/${enrolmentId}/revaluations`);
  const fees = useResource<{ data: MyReexams }>(`/me/enrolments/${enrolmentId}/reexams`).data?.data.fees;
  const [asking, setAsking] = useState<{ markId: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = r.data?.data ?? [];
  if (!items.length) return null;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setAsking(null);
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const date = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });
  return (
    <section aria-label="Revaluation" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="font-semibold text-navy">Revaluation</h2>
      <p className="mb-2 text-muted">You can ask for these papers to be revalued. If your marks change, your result is revised.</p>
      {error ? <Alert>{error}</Alert> : null}
      <ul className="divide-y divide-line">
        {items.map((x) => (
          <li key={x.markId} aria-label={`${x.subjectCode} ${x.componentName}`} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {x.subjectCode} · {x.componentName}
                </p>
                <p className="text-muted">
                  Period {x.periodSeq} · {x.marks}/{x.maxMarks}
                  {!x.request ? (x.open ? ` · ask by ${date(x.openUntil)}` : ` · closed ${date(x.openUntil)}`) : ''}
                </p>
              </div>
              {x.request ? (
                <span className="shrink-0">
                  {x.request.status === 'requested'
                    ? 'Asked, waiting'
                    : x.request.status === 'decided'
                      ? x.request.finalMarks === x.marks
                        ? 'Revalued: no change'
                        : `Revalued: ${x.request.finalMarks}/${x.maxMarks}`
                      : 'Not taken up'}
                </span>
              ) : x.open && asking?.markId !== x.markId ? (
                <Button variant="secondary" onClick={() => setAsking({ markId: x.markId, reason: '' })}>
                  Ask for revaluation
                </Button>
              ) : null}
            </div>
            {x.request?.status === 'rejected' && x.request.note ? <p className="text-muted">{x.request.note}</p> : null}
            {x.request?.status === 'requested' ? <FeeDue fee={x.request.fee} /> : null}
            {x.request?.status === 'requested' ? (
              <Button variant="secondary" busy={busy} onClick={() => act(() => post(`/me/enrolments/${enrolmentId}/revaluations/${x.request!.id}/withdraw`))}>
                Withdraw
              </Button>
            ) : null}
            {asking?.markId === x.markId ? (
              <form
                className="mt-2 space-y-2"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  void act(() => post(`/me/enrolments/${enrolmentId}/revaluations`, { markId: x.markId, ...(asking.reason.trim() ? { reason: asking.reason.trim() } : {}) }));
                }}
              >
                {fees?.revaluation ? <p>The fee is ₹{fees.revaluation}, to pay within {fees.dueDays} days on the Fees page.</p> : null}
                <label className="block">
                  <span className="mb-1 block font-medium">Why (optional)</span>
                  <Input value={asking.reason} maxLength={500} onChange={(ev) => setAsking({ ...asking, reason: ev.target.value })} />
                </label>
                <div className="flex gap-2">
                  <Button type="submit" busy={busy}>
                    Send request
                  </Button>
                  <Button variant="secondary" onClick={() => setAsking(null)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface MyReexams {
  rounds: { id: string; name: string; closesOn: string }[];
  papers: { markId: string; periodSeq: number; subjectCode: string; subjectName: string; componentName: string; kind: 'reexam' | 'improvement'; grade: string; blocked: string | null }[];
  attempts: {
    id: string;
    roundName: string;
    open: boolean;
    periodSeq: number;
    subjectCode: string;
    componentName: string;
    kind: 'reexam' | 'improvement';
    status: 'registered' | 'entered' | 'approved';
    attendance: 'present' | 'absent' | null;
    marks: number | null;
    maxMarks: number;
    fee: ExamFee;
  }[];
  fees: { revaluation: number; reexam: number; improvement: number; dueDays: number };
}

/** Re-exams for failed papers, and improvement attempts where the regulation allows them. */
function Reexams({ enrolmentId }: { enrolmentId: string }) {
  const r = useResource<{ data: MyReexams }>(`/me/enrolments/${enrolmentId}/reexams`);
  const [roundId, setRoundId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = r.data?.data;
  if (!d || (!d.attempts.length && !(d.rounds.length && d.papers.length))) return null;
  const round = d.rounds.find((x) => x.id === roundId) ?? d.rounds[0];
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const date = (x: string) => new Date(`${x}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });
  const what = (k: string) => (k === 'reexam' ? 'Re-exam' : 'Improvement');
  return (
    <section aria-label="Re-exams" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="font-semibold text-navy">Re-exams and improvement</h2>
      {error ? <Alert>{error}</Alert> : null}
      {d.attempts.length ? (
        <ul aria-label="Your registrations" className="mb-3 divide-y divide-line">
          {d.attempts.map((a) => (
            <li key={a.id} aria-label={`${a.subjectCode} ${a.componentName}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {what(a.kind)}: {a.subjectCode} · {a.componentName}
                </p>
                <p className="text-muted">
                  {a.roundName} · period {a.periodSeq}
                </p>
              </div>
              <span className="flex shrink-0 items-center gap-2">
                {a.status === 'approved'
                  ? a.attendance === 'absent'
                    ? 'Absent: earlier marks stay'
                    : `Marks: ${a.marks}/${a.maxMarks}`
                  : a.status === 'entered'
                    ? 'Exam taken, marks awaited'
                    : 'Registered'}
                {a.status === 'registered' ? <FeeDue fee={a.fee} /> : null}
                {a.status === 'registered' && a.open ? (
                  <Button variant="secondary" busy={busy} onClick={() => act(() => post(`/me/enrolments/${enrolmentId}/reexams/${a.id}/withdraw`))}>
                    Withdraw
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {round && d.papers.length ? (
        <>
          <p className="mb-2 text-muted">
            Register for a paper you failed, or one you passed and want to improve where your regulation allows. If your marks change, your result is revised.
          </p>
          {d.rounds.length > 1 ? (
            <label className="mb-2 block">
              <span className="mb-1 block font-medium">Round</span>
              <Select value={round.id} onChange={(ev) => setRoundId(ev.target.value)}>
                {d.rounds.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} (register by {date(x.closesOn)})
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <p className="mb-2">
              {round.name}: register by {date(round.closesOn)}.
            </p>
          )}
          <ul aria-label="Papers you can take again" className="divide-y divide-line">
            {d.papers.map((p) => (
              <li key={p.markId} aria-label={`${p.subjectCode} ${p.componentName}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-medium">
                    {p.subjectCode} · {p.componentName}
                  </p>
                  <p className="text-muted">
                    Period {p.periodSeq} · grade {p.grade} · {what(p.kind)}
                    {d.fees[p.kind] ? ` · fee ₹${d.fees[p.kind]}` : ''}
                    {p.blocked ? ` · ${p.blocked}` : ''}
                  </p>
                </div>
                {p.blocked ? null : (
                  <Button variant="secondary" busy={busy} onClick={() => act(() => post(`/me/enrolments/${enrolmentId}/reexams`, { roundId: round.id, markId: p.markId }))}>
                    Register
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
