'use client';

import { errorText, useResource } from '@/components/academics';
import { Standing, useEnrolment } from '@/components/portal';
import { Alert } from '@/components/ui';

interface Attendance {
  rules: { minimumPercent: number; condonationPercent: number; basis: string };
  terms: {
    termId: string;
    termLabel: string;
    percent: number | null;
    standing: string | null;
    subjects: { subjectCode: string; subjectName: string; conducted: number; present: number; excused: number; percent: number | null; status: string | null }[];
  }[];
  cumulative: { conducted: number; percent: number | null };
}
const basisText: Record<string, string> = {
  per_subject: 'in every subject',
  per_period: 'over the whole term',
  aggregate: 'overall',
};

export default function PortalAttendance() {
  const e = useEnrolment()!;
  const a = useResource<Attendance>(`/me/enrolments/${e.enrolmentId}/attendance`);
  if (a.error) return <Alert>{errorText(a.error)}</Alert>;
  if (!a.data) return <p className="text-sm text-muted">Loading…</p>;
  const r = a.data.rules;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Attendance</h1>
      <p className="text-sm text-muted">
        Your regulation needs at least {r.minimumPercent}% {basisText[r.basis] ?? ''}
        {r.condonationPercent ? `; up to ${r.condonationPercent} points below that can be condoned` : ''}.
      </p>
      {!a.data.terms.length ? <p className="text-sm text-muted">No attendance recorded yet.</p> : null}
      {[...a.data.terms].reverse().map((t) => (
        <section key={t.termId} aria-label={t.termLabel} className="rounded-lg border border-line bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-navy">{t.termLabel}</h2>
            <div className="flex items-center gap-2">
              <span className="font-semibold tabular-nums">{t.percent === null ? '—' : `${t.percent}%`}</span>
              <Standing value={t.standing} />
            </div>
          </div>
          <ul className="mt-2 divide-y divide-line">
            {t.subjects.map((s) => (
              <li key={s.subjectCode} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {s.subjectCode} · {s.subjectName}
                  </p>
                  <p className="text-muted">
                    {s.present} present{s.excused ? `, ${s.excused} excused` : ''} of {s.conducted}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums">{s.percent === null ? '—' : `${s.percent}%`}</span>
                  <Standing value={s.status} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
