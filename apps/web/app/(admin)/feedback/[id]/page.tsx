'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { type Instance, type Summary, SummaryView, type TermComparison, TermsTable, WindowBadge } from '@/components/feedback';
import { Alert, Button, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

/** Download links for results: Excel (with a chart of the ratings), PDF and CSV. */
function Downloads({ query, label }: { query: string; label: string }) {
  return (
    <p className="mb-3 flex flex-wrap gap-3 text-sm" aria-label={label}>
      <span className="text-muted">Download:</span>
      {(['xlsx', 'pdf', 'csv'] as const).map((f) => (
        <a key={f} className="font-medium text-brand underline" href={`/api/v1/feedback/report/export?${query}&format=${f}`}>
          {f === 'xlsx' ? 'Excel' : f.toUpperCase()}
        </a>
      ))}
    </p>
  );
}

export default function FeedbackInstancePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const r = useResource<
    Instance & { summary: Summary | null; canRemind: boolean; reminders: { sentAt: string; students: number; sentBy: string | null; automatic: boolean }[] }
  >(`/feedback/instances/${id}`);
  const [pooled, setPooled] = useState(false);
  const x = r.data;
  const pool = useResource<Summary & { instances: number }>(
    pooled && x ? `/feedback/report?formId=${x.formId}${x.subjectId ? `&subjectId=${x.subjectId}` : ''}${x.facultyUserId ? `&facultyUserId=${x.facultyUserId}` : ''}` : null,
  );
  const [compare, setCompare] = useState(false);
  const terms = useResource<TermComparison>(
    compare && x ? `/feedback/report/terms?formId=${x.formId}${x.subjectId ? `&subjectId=${x.subjectId}` : ''}${x.facultyUserId ? `&facultyUserId=${x.facultyUserId}` : ''}` : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!x) return <p className="text-sm text-muted">Loading…</p>;
  const open = Date.now() < Date.parse(x.closesAt);
  const started = Date.now() >= Date.parse(x.opensAt);
  const remind = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ students: number }>('POST', `/feedback/instances/${id}/remind`);
      setNotice(`Reminded ${res.students} student${res.students === 1 ? '' : 's'} who had not answered.`);
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const closeNow = async () => {
    setError(null);
    setNotice(null);
    try {
      await api('PATCH', `/feedback/instances/${id}`, { body: { closesAt: new Date().toISOString() }, ifMatch: x.version });
      r.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div>
      <p className="mb-2 text-sm">
        <Link href="/feedback" className="text-brand hover:underline">
          Feedback
        </Link>
      </p>
      <PageHeader
        title={x.title}
        description={`${x.formName} (version ${x.versionNo}) · ${x.batchCode}${x.divisionCode ? ` · ${x.divisionCode}` : ''}${x.subjectCode ? ` · ${x.subjectCode} ${x.subjectName}` : ''}${x.facultyName ? ` · ${x.facultyName}` : ''}`}
        actions={
          open && can('fbk.form.manage') ? (
            <div className="flex gap-2">
              {x.canRemind && started && x.received < x.eligible ? (
                <Button variant="secondary" onClick={remind}>
                  Remind students who have not answered
                </Button>
              ) : null}
              <Button variant="secondary" onClick={closeNow}>
                Close now
              </Button>
            </div>
          ) : null
        }
      />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      <section aria-label="Details" className="mb-6 flex flex-wrap gap-6 rounded-lg border border-line bg-white p-4 text-sm">
        <div>
          <p className="text-muted">Status</p>
          <WindowBadge i={x} />
        </div>
        <div>
          <p className="text-muted">Open</p>
          <p>
            {when(x.opensAt)} to {when(x.closesAt)}
          </p>
        </div>
        <div>
          <p className="text-muted">Answered</p>
          <p className="tabular-nums">
            {x.received} of {x.eligible}
          </p>
        </div>
        <div>
          <p className="text-muted">Privacy</p>
          <p>{x.confidential ? 'Confidential' : 'Not confidential'}</p>
        </div>
        <div>
          <p className="text-muted">Reminders</p>
          <p>{x.remindHours ? `Automatic, ${x.remindHours} hour${x.remindHours === 1 ? '' : 's'} before closing` : 'No automatic reminder'}</p>
          {x.reminders?.length ? (
            <ul>
              {x.reminders.map((m) => (
                <li key={m.sentAt}>
                  {when(m.sentAt)}: {m.students} student{m.students === 1 ? '' : 's'}
                  {m.automatic ? ' · automatic' : m.sentBy ? ` · by ${m.sentBy}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">None sent yet</p>
          )}
        </div>
      </section>
      <section aria-label="Results" className="mb-6">
        <h2 className="mb-2 text-lg font-semibold">Results</h2>
        {x.summary?.shown ? <Downloads label="Download results" query={`formId=${x.formId}&instanceId=${x.id}`} /> : null}
        {x.summary ? <SummaryView s={x.summary} /> : <p className="text-sm text-muted">You can see how many have answered, but not the results.</p>}
      </section>
      {x.canReport ? (
        <section aria-label="Term by term" className="mb-6">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">
              Term by term{x.subjectCode ? ` for ${x.subjectCode}` : ''}
              {x.facultyName ? ` with ${x.facultyName}` : ''}
            </h2>
            {!compare ? (
              <Button variant="secondary" onClick={() => setCompare(true)}>
                Compare terms
              </Button>
            ) : null}
          </div>
          {compare ? (
            terms.error ? (
              <Alert>{errorText(terms.error)}</Alert>
            ) : !terms.data ? (
              <p className="text-sm text-muted">Loading…</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-muted">
                  Every time {x.formName} was sent{x.subjectCode ? ' for this subject' : ''}, grouped by the term it opened in. A term with too few answers shows no numbers.
                </p>
                <TermsTable data={terms.data} />
              </>
            )
          ) : null}
        </section>
      ) : null}
      {x.canReport && x.lectureId ? (
        <section aria-label="All lectures" className="mb-6">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">
              All lectures{x.subjectCode ? ` of ${x.subjectCode}` : ''}
              {x.facultyName ? ` by ${x.facultyName}` : ''}
            </h2>
            {!pooled ? (
              <Button variant="secondary" onClick={() => setPooled(true)}>
                Show combined results
              </Button>
            ) : null}
          </div>
          {pooled ? (
            pool.error ? (
              <Alert>{errorText(pool.error)}</Alert>
            ) : !pool.data ? (
              <p className="text-sm text-muted">Loading…</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-muted">
                  {pool.data.instances} lecture{pool.data.instances === 1 ? '' : 's'} combined. Lectures with too few answers on their own count here.
                </p>
                {pool.data.shown ? (
                  <Downloads
                    label="Download combined results"
                    query={`formId=${x.formId}${x.subjectId ? `&subjectId=${x.subjectId}` : ''}${x.facultyUserId ? `&facultyUserId=${x.facultyUserId}` : ''}`}
                  />
                ) : null}
                <SummaryView s={pool.data} />
              </>
            )
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
