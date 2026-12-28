'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { DrawDialog, ExamDialog, type ExamSection, ExamStatus, type OnlineExam, type PaperItem, PickQuestions, SectionsDialog, sectionRule } from '@/components/online';
import { DIFFICULTY_LABELS, TYPE_LABELS } from '@/components/qbank';
import { Alert, Badge, Button, Dialog, EmptyState, PageHeader, Select } from '@/components/ui';
import { api, post } from '@/lib/api';

interface AttemptSummary {
  id: string;
  attemptNo: number;
  status: string;
  startedAt: string;
  submittedAt: string | null;
  autoSubmitted: boolean;
  isLate: boolean;
  totalMarks: number | null;
  pendingManual: number;
  focusLost: number;
  ipChanges: number;
}
interface RosterRow {
  enrolmentId: string;
  enrolmentNo: string;
  studentName: string;
  attempts: AttemptSummary[];
  counted: number | null;
}

export default function OnlineExamPage() {
  const { id } = useParams<{ id: string }>();
  const exam = useResource<OnlineExam>(`/online-exams/${id}`);
  const roster = useResource<{ data: RosterRow[] }>(exam.data && exam.data.status !== 'draft' ? `/online-exams/${id}/attempts` : null);
  const [dialog, setDialog] = useState<'settings' | 'pick' | 'draw' | 'sections' | null>(null);
  // The section new questions go into, when the paper has sections.
  const [target, setTarget] = useState<number | undefined>(undefined);
  const [confirm, setConfirm] = useState<'publish' | 'close' | 'release' | 'send-to-marks' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (exam.error) return <Alert>{errorText(exam.error)}</Alert>;
  if (!exam.data) return <p className="text-sm text-muted">Loading…</p>;
  const e = exam.data;
  const draft = e.status === 'draft';
  const manage = !!e.canManage;
  const pending = (roster.data?.data ?? []).reduce((n, r) => n + r.attempts.reduce((m, a) => m + (a.status === 'submitted' ? a.pendingManual : 0), 0), 0);

  const savePaper = async (paper: PaperItem[], sections?: ExamSection[]) => {
    setError(null);
    try {
      await api('PATCH', `/online-exams/${id}`, { body: sections ? { paper, sections } : { paper }, ifMatch: e.version });
      setDialog(null);
      exam.reload();
    } catch (err) {
      setError(errorText(err));
    }
  };

  const run = async () => {
    if (!confirm) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (confirm === 'send-to-marks') {
        const out = await post<{ sheetId: string; students: number }>(`/online-exams/${id}/send-to-marks`);
        setNotice(`Marks of ${out.students} student${out.students === 1 ? '' : 's'} are in the mark sheet. Submit it there for approval.`);
      } else {
        await api('POST', `/online-exams/${id}/${confirm}`, { body: {}, ifMatch: e.version });
      }
      setConfirm(null);
      exam.reload();
      roster.reload();
    } catch (err) {
      setError(errorText(err));
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const item = (it: NonNullable<OnlineExam['paperDetail']>['items'][number], i: number) => (
    <li key={i} className="flex items-start gap-3 p-3">
      <span className="w-6 text-muted">{i + 1}.</span>
      <div className="min-w-0 flex-1">
        {it.kind === 'fixed' ? (
          it.question ? (
            <>
              <Link href={`/question-bank/${it.question.id}`} className="hover:underline">
                {it.question.body}
              </Link>
              <p className="text-muted">
                {TYPE_LABELS[it.question.type]} · {it.question.marks} mark{it.question.marks === 1 ? '' : 's'}
                {it.question.negativeMarks ? ` (−${it.question.negativeMarks} if wrong)` : ''} · {DIFFICULTY_LABELS[it.question.difficulty]}
                {it.question.status !== 'approved' ? <> · <Badge tone="warn">{it.question.status}</Badge></> : null}
              </p>
            </>
          ) : (
            <p className="text-muted">A question that is no longer available</p>
          )
        ) : (
          <>
            <p>
              Random draw: {it.count} question{it.count === 1 ? '' : 's'} of {it.marks} mark{it.marks === 1 ? '' : 's'}
              {it.difficulty ? `, ${DIFFICULTY_LABELS[it.difficulty].toLowerCase()}` : ''}
            </p>
            <p className={it.available < it.count ? 'text-red-700' : 'text-muted'}>{it.available} approved questions fit</p>
          </>
        )}
      </div>
      {manage && draft && e.sections.length ? (
        <Select
          aria-label={`Section for item ${i + 1}`}
          className="w-auto"
          value={String(e.paper[i]?.section ?? 1)}
          onChange={(ev) => savePaper(e.paper.map((p, j) => (j === i ? { ...p, section: Number(ev.target.value) } : p)))}
        >
          {e.sections.map((sec, k) => (
            <option key={k} value={k + 1}>
              {sec.title}
            </option>
          ))}
        </Select>
      ) : null}
      {manage && draft ? (
        <Button variant="secondary" aria-label={`Remove item ${i + 1}`} onClick={() => savePaper(e.paper.filter((_, j) => j !== i))}>
          Remove
        </Button>
      ) : null}
    </li>
  );

  const confirmText: Record<string, [string, string]> = {
    publish: ['Publish the exam', 'Students of the batch will see it and can start it once it opens. The opening time, duration, attempts and paper are then fixed.'],
    close: ['Close the exam', 'Nobody can start or save answers any more. Attempts still open are submitted with the answers saved so far.'],
    release: ['Release results', 'Each student sees their score, and the correct answers if you chose to show them. Marks can no longer change.'],
    'send-to-marks': ['Send marks to the mark sheet', 'Each student’s counted score goes into this component’s mark sheet; students with no attempt are marked absent. The sheet then goes through the usual approval.'],
  };

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/online-exams" className="text-brand hover:underline">
          Online exams
        </Link>
      </p>
      <PageHeader
        title={e.title}
        description={`${e.subjectCode} ${e.subjectName} · ${e.componentName} (out of ${e.maxMarks}) · ${e.batchCode}`}
        actions={
          manage ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setDialog('settings')}>
                Settings
              </Button>
              {draft ? <Button onClick={() => setConfirm('publish')}>Publish</Button> : null}
              {e.status === 'published' ? (
                <Button variant="secondary" onClick={() => setConfirm('close')}>
                  Close now
                </Button>
              ) : null}
              {e.status === 'closed' && !e.resultsReleasedAt ? <Button onClick={() => setConfirm('release')}>Release results</Button> : null}
              {e.status === 'closed' ? (
                <Button variant="secondary" onClick={() => setConfirm('send-to-marks')}>
                  Send marks to the mark sheet
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>
            <span className="whitespace-pre-line">{error}</span>
          </Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}

      <section aria-label="Exam details" className="mb-6 grid gap-4 rounded-lg border border-line bg-white p-4 text-sm md:grid-cols-4">
        <div>
          <p className="text-muted">Status</p>
          <ExamStatus status={e.status} released={!!e.resultsReleasedAt} />
        </div>
        <div>
          <p className="text-muted">Window</p>
          <p>
            {when(e.opensAt)} to {when(e.closesAt)}
          </p>
        </div>
        <div>
          <p className="text-muted">Time per attempt</p>
          <p>
            {e.durationMinutes} minutes · {e.attemptsAllowed} attempt{e.attemptsAllowed === 1 ? '' : 's'} ({e.scorePolicy === 'best' ? 'best counts' : 'last counts'})
          </p>
        </div>
        <div>
          <p className="text-muted">Paper</p>
          <p>
            {e.questionCount} question{e.questionCount === 1 ? '' : 's'} · {e.paperDetail?.totalMarks ?? 0} of {e.maxMarks} marks
          </p>
        </div>
        {e.instructions ? <p className="whitespace-pre-line md:col-span-4">{e.instructions}</p> : null}
      </section>

      <section aria-labelledby="paper" className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="paper" className="text-lg font-semibold">
            Paper
          </h2>
          {manage && draft ? (
            <div className="flex gap-2">
              {!e.sections.length ? (
                <>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setTarget(undefined);
                      setDialog('pick');
                    }}
                  >
                    Add questions
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setTarget(undefined);
                      setDialog('draw');
                    }}
                  >
                    Add a random draw
                  </Button>
                </>
              ) : null}
              <Button variant="secondary" onClick={() => setDialog('sections')}>
                Sections
              </Button>
            </div>
          ) : null}
        </div>
        {draft && e.paperDetail && e.paperDetail.totalMarks !== e.maxMarks ? (
          <div className="mb-2">
            <Alert tone="info">
              The paper adds up to {e.paperDetail.totalMarks} marks; it must come to {e.maxMarks} before you publish.
            </Alert>
          </div>
        ) : null}
        {!e.paper.length && !e.sections.length ? (
          <EmptyState title="No questions yet">Add approved questions from the bank, or a random draw so each student gets a different set.</EmptyState>
        ) : !e.sections.length ? (
          <ol className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
            {(e.paperDetail?.items ?? []).map((it, i) => item(it, i))}
          </ol>
        ) : (
          <div className="space-y-4">
            {e.sections.map((sec, k) => {
              const sum = e.paperDetail?.sections[k];
              const mine = (e.paperDetail?.items ?? []).map((it, i) => [it, i] as const).filter(([it]) => it.section === k + 1);
              return (
                <section key={k} aria-label={sec.title} className="rounded-lg border border-line bg-white text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line p-3">
                    <div>
                      <h3 className="font-semibold">{sec.title}</h3>
                      <p className="text-muted">
                        {sectionRule(sec, sum?.questions ?? 0)} · {sum?.marks ?? 0} mark{sum?.marks === 1 ? '' : 's'}
                      </p>
                      {sec.instructions ? <p className="whitespace-pre-line">{sec.instructions}</p> : null}
                    </div>
                    {manage && draft ? (
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          aria-label={`Add questions to ${sec.title}`}
                          onClick={() => {
                            setTarget(k + 1);
                            setDialog('pick');
                          }}
                        >
                          Add questions
                        </Button>
                        <Button
                          variant="secondary"
                          aria-label={`Add a random draw to ${sec.title}`}
                          onClick={() => {
                            setTarget(k + 1);
                            setDialog('draw');
                          }}
                        >
                          Add a random draw
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {mine.length ? (
                    <ol className="divide-y divide-line">{mine.map(([it, i]) => item(it, i))}</ol>
                  ) : (
                    <p className="p-3 text-muted">No questions in this section yet.</p>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </section>

      {!draft ? (
        <section aria-labelledby="attempts">
          <h2 id="attempts" className="mb-2 text-lg font-semibold">
            Students
          </h2>
          {pending ? (
            <div className="mb-2">
              <Alert tone="info">
                {pending} answer{pending === 1 ? '' : 's'} still need marking. Open an attempt to mark them.
              </Alert>
            </div>
          ) : null}
          {roster.error ? (
            <Alert>{errorText(roster.error)}</Alert>
          ) : !roster.data ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table className="w-full text-sm">
                <thead className="text-left text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">Student</th>
                    <th className="px-4 py-2 font-medium">Attempts</th>
                    <th className="px-4 py-2 text-right font-medium">Counted score</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.data.data.map((r) => (
                    <tr key={r.enrolmentId} className="border-t border-line align-top">
                      <td className="px-4 py-2">
                        {r.studentName}
                        <span className="block text-muted">{r.enrolmentNo}</span>
                      </td>
                      <td className="px-4 py-2">
                        {!r.attempts.length ? (
                          <span className="text-muted">Not attempted</span>
                        ) : (
                          <ul className="space-y-1">
                            {r.attempts.map((a) => (
                              <li key={a.id}>
                                <Link href={`/online-exams/${id}/attempts/${a.id}`} className="font-medium text-brand hover:underline">
                                  Attempt {a.attemptNo}
                                </Link>{' '}
                                {a.status === 'in_progress' ? (
                                  <Badge tone="warn">In progress</Badge>
                                ) : a.pendingManual ? (
                                  <Badge tone="warn">{a.pendingManual} to mark</Badge>
                                ) : (
                                  <span>{a.totalMarks} marks</span>
                                )}
                                {a.autoSubmitted ? <span className="text-muted"> · submitted when time ran out</span> : null}
                                {a.isLate ? <span className="text-muted"> · late</span> : null}
                                {a.focusLost ? <span className="text-muted"> · left the page {a.focusLost}×</span> : null}
                                {a.ipChanges ? <span className="text-muted"> · network or device changed {a.ipChanges}×</span> : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">{r.counted ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      <ExamDialog
        open={dialog === 'settings'}
        existing={e}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          exam.reload();
        }}
      />
      <PickQuestions
        open={dialog === 'pick'}
        subjectId={e.subjectId}
        taken={e.paper.flatMap((p) => ('questionId' in p ? [p.questionId] : []))}
        onClose={() => setDialog(null)}
        onPick={(ids) => savePaper([...e.paper, ...ids.map((questionId) => (target ? { questionId, section: target } : { questionId }))])}
      />
      <DrawDialog open={dialog === 'draw'} onClose={() => setDialog(null)} onAdd={(d) => savePaper([...e.paper, target ? { draw: d, section: target } : { draw: d }])} />
      <SectionsDialog open={dialog === 'sections'} sections={e.sections} paper={e.paper} onClose={() => setDialog(null)} onSave={(sections, paper) => savePaper(paper, sections)} />
      <Dialog open={confirm !== null} title={confirm ? confirmText[confirm][0] : ''} onClose={() => setConfirm(null)}>
        <div className="space-y-4 text-sm">
          <p>{confirm ? confirmText[confirm][1] : ''}</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button busy={busy} onClick={run}>
              {confirm ? confirmText[confirm][0] : ''}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
