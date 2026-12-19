'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type ClassChoice, ClassPicker, StandingBadge } from '@/components/teaching';
import { ImportButton } from '@/components/imports';
import { Alert, Button, EmptyState, PageHeader } from '@/components/ui';
import { post, query } from '@/lib/api';
import { useSession } from '@/lib/session';

interface Cell {
  conducted: number;
  present: number;
  excused: number;
  percent: number | null;
  status: string | null;
}
interface Summary {
  term: { id: string; label: string };
  batchCode: string;
  subjects: { id: string; code: string; name: string }[];
  students: {
    enrolmentId: string;
    studentId: string;
    enrolmentNo: string;
    divisionCode: string | null;
    name: string;
    subjects: Record<string, Cell>;
    period: { conducted: number; percent: number | null };
    cumulativePercent: number | null;
    basis: string;
    minimumPercent: number;
    condonationPercent: number;
    standing: string | null;
    basisPercent: number | null;
  }[];
}

const basisLabel: Record<string, string> = {
  per_subject: 'every subject must meet the minimum',
  per_period: 'the term as a whole must meet the minimum',
  aggregate: 'all terms so far must meet the minimum',
};
const pct = (p: number | null | undefined) => (p === null || p === undefined ? '—' : `${p}%`);

export default function AttendanceReportPage() {
  const { can } = useSession();
  const [assignmentId, setAssignmentId] = useState<string | null>(null);
  const [cls, setCls] = useState<ClassChoice>({ term: null, batchId: '', divisionId: '' });
  const [defaultersOnly, setDefaultersOnly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAssignmentId(new URLSearchParams(window.location.search).get('assignmentId'));
  }, []);

  const classQuery = cls.term && cls.batchId ? { termId: cls.term.id, batchId: cls.batchId, divisionId: cls.divisionId || undefined } : null;
  const path = assignmentId
    ? `/attendance/summary${query({ assignmentId })}`
    : classQuery
      ? `/attendance/${defaultersOnly ? 'defaulters' : 'summary'}${query(classQuery)}`
      : null;
  const s = useResource<Summary>(path);

  const alert = async () => {
    if (!classQuery) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await post<{ alerted: number; messages: number }>('/attendance/alerts', classQuery);
      setNotice(`${r.alerted} students below the alert level; ${r.messages} messages sent to students and primary guardians with an email address.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const rules = s.data?.students[0];
  return (
    <div>
      <PageHeader
        title="Attendance"
        description="Percentages by subject, for the term and overall, judged by each student's regulation."
        actions={
          !assignmentId && classQuery ? (
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={defaultersOnly} onChange={(e) => setDefaultersOnly(e.target.checked)} />
                Defaulters only
              </label>
              {can('att.mark.own') || can('att.mark.any') ? (
                <ImportButton template="AT-v1" context={{ batchId: cls.batchId }} title="Import attendance from Excel" label="Import attendance" onDone={s.reload} />
              ) : null}
              {can('att.alert.send') ? (
                <Button variant="secondary" busy={busy} onClick={alert}>
                  Send shortage alerts
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      {assignmentId ? (
        <p className="mb-4 text-sm">
          Showing one class and subject.{' '}
          {can('att.report.view') ? (
            <button type="button" className="text-brand hover:underline" onClick={() => setAssignmentId(null)}>
              Choose another class
            </button>
          ) : null}
        </p>
      ) : (
        <ClassPicker value={cls} onChange={setCls} />
      )}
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
      {s.error ? <Alert>{errorText(s.error)}</Alert> : null}
      {!path ? <EmptyState title="Choose a term and a batch">Attendance for each student appears here.</EmptyState> : null}
      {s.data ? (
        <section aria-label="Attendance summary">
          <p className="mb-2 text-sm text-muted">
            {s.data.batchCode} · {s.data.term.label}
            {rules
              ? `. Minimum ${rules.minimumPercent}%, condonation down to ${rules.minimumPercent - rules.condonationPercent}%; ${basisLabel[rules.basis]}.`
              : ''}
          </p>
          {s.data.students.length === 0 ? <p className="text-sm text-muted">{defaultersOnly ? 'No defaulters.' : 'No students.'}</p> : null}
          {s.data.students.length ? (
            <div className="overflow-x-auto rounded-lg border border-line bg-white">
              <table className="w-full text-sm">
                <thead className="bg-surface text-left text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">Student</th>
                    {s.data.subjects.map((x) => (
                      <th key={x.id} className="px-4 py-2 font-medium" title={x.name}>
                        {x.code}
                      </th>
                    ))}
                    <th className="px-4 py-2 font-medium">Term</th>
                    <th className="px-4 py-2 font-medium">Overall</th>
                    <th className="px-4 py-2 font-medium">Standing</th>
                  </tr>
                </thead>
                <tbody>
                  {s.data.students.map((st) => (
                    <tr key={st.enrolmentId} className="border-t border-line">
                      <td className="px-4 py-2">
                        <Link href={`/students/${st.studentId}`} className="font-medium text-brand hover:underline">
                          {st.name}
                        </Link>
                        <div className="font-mono text-xs text-muted">
                          {st.enrolmentNo}
                          {st.divisionCode ? ` · Div ${st.divisionCode}` : ''}
                        </div>
                      </td>
                      {s.data!.subjects.map((x) => {
                        const c = st.subjects[x.id];
                        return (
                          <td key={x.id} className="px-4 py-2">
                            {c ? (
                              <>
                                {pct(c.percent)}
                                <div className="text-xs text-muted">
                                  {c.conducted} lectures
                                </div>
                              </>
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      })}
                      <td className="px-4 py-2">{pct(st.period.percent)}</td>
                      <td className="px-4 py-2">{pct(st.cumulativePercent)}</td>
                      <td className="px-4 py-2">
                        <StandingBadge value={st.standing} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
