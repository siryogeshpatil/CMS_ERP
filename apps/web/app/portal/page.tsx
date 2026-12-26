'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import { rupees } from '@/components/fees';
import { type Slot, SlotRow, Standing, todayWeekday, useEnrolment, weekdays } from '@/components/portal';
import { Alert } from '@/components/ui';

const statusLabel: Record<string, string> = {
  admitted: 'Admitted', active: 'Active', detained: 'Detained', transferred: 'Transferred', withdrawn: 'Withdrawn', completed: 'Completed', alumni: 'Alumni',
};

export default function PortalHome() {
  const e = useEnrolment()!;
  const tt = useResource<{ data: Slot[] }>(`/me/enrolments/${e.enrolmentId}/timetable`);
  const att = useResource<{ terms: { termLabel: string; percent: number | null; standing: string | null }[] }>(`/me/enrolments/${e.enrolmentId}/attendance`);
  const today = todayWeekday();
  const todays = tt.data?.data.filter((s) => s.weekday === today) ?? [];
  const term = att.data?.terms.at(-1);
  const name = [e.firstName, e.middleName, e.lastName].filter(Boolean).join(' ');
  const fb = useResource<{ data: { id: string; submittedAt: string | null; closesAt: string }[] }>(`/me/enrolments/${e.enrolmentId}/feedback`);
  const toGive = fb.data?.data.filter((f) => !f.submittedAt && Date.parse(f.closesAt) > Date.now()).length ?? 0;
  const fees = useResource<{ data: { balance: number; dueDate: string }[] }>(`/me/enrolments/${e.enrolmentId}/fees`);
  const owed = fees.data?.data.filter((i) => i.balance > 0) ?? [];
  const owedTotal = owed.reduce((t, i) => t + i.balance, 0);
  const flags = useResource<{ data: { id: string; message: string; detail: string; raisedAt: string; mentor: string | null }[] }>(`/me/enrolments/${e.enrolmentId}/flags`);

  return (
    <div className="space-y-4">
      {toGive ? (
        <Link href="/portal/feedback" className="block rounded-lg border border-brand bg-brand/5 p-4 text-sm font-medium text-brand">
          Feedback to give: {toGive} form{toGive === 1 ? '' : 's'} open
        </Link>
      ) : null}
      {owedTotal > 0 ? (
        <Link href="/portal/fees" className="block rounded-lg border border-accent/50 bg-accent/10 p-4 text-sm font-medium text-ink">
          Fees due: {rupees(owedTotal)} by {owed.map((i) => i.dueDate).sort()[0]}
        </Link>
      ) : null}
      {flags.data?.data.length ? (
        <section aria-label="Notes from your college" className="rounded-lg border border-accent/50 bg-accent/10 p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Notes from your college</h2>
          <ul className="space-y-2">
            {flags.data.data.map((f) => (
              <li key={f.id}>
                <p>{f.message}</p>
                <p className="text-muted">
                  {f.detail} · {new Date(f.raisedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                  {f.mentor ? ` · your mentor is ${f.mentor}` : ''}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="My details" className="rounded-lg border border-line bg-white p-4">
        <h1 className="text-lg font-semibold text-navy">{name}</h1>
        <p className="text-sm text-muted">
          {e.programmeLabel} · {e.batchCode}
          {e.divisionCode ? ` · Division ${e.divisionCode}` : ''}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          {[
            ['Enrolment no.', e.enrolmentNo],
            ['Status', statusLabel[e.status] ?? e.status],
            ['College', e.institutionName],
            ['Admitted on', e.admittedOn],
            ['Email', e.email ?? '—'],
            ['Mobile', e.mobile ?? '—'],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-muted">{k}</dt>
              <dd className="truncate font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted">If any of this is wrong, ask your college office to correct it.</p>
        <p className="mt-2 text-sm">
          <Link href="/portal/feedback" className="text-brand hover:underline">
            My feedback
          </Link>
          {' · '}
          <Link href="/portal/grievances" className="text-brand hover:underline">
            My grievances
          </Link>
        </p>
      </section>

      <section aria-label="Today's classes" className="rounded-lg border border-line bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-navy">Today · {weekdays[today]}</h2>
          <Link href="/portal/timetable" className="text-sm text-brand hover:underline">
            Full week
          </Link>
        </div>
        {tt.error ? (
          <Alert>{errorText(tt.error)}</Alert>
        ) : !tt.data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : todays.length ? (
          <ul className="divide-y divide-line">
            {todays.map((s, i) => (
              <SlotRow key={i} s={s} />
            ))}
          </ul>
        ) : (
          <p className="py-2 text-sm text-muted">No classes today.</p>
        )}
      </section>

      <section aria-label="Attendance this term" className="rounded-lg border border-line bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-navy">Attendance{term ? ` · ${term.termLabel}` : ''}</h2>
          <Link href="/portal/attendance" className="text-sm text-brand hover:underline">
            By subject
          </Link>
        </div>
        {term ? (
          <div className="mt-2 flex items-center gap-3">
            <p className="text-2xl font-semibold tabular-nums">{term.percent === null ? '—' : `${term.percent}%`}</p>
            <Standing value={term.standing} />
          </div>
        ) : (
          <p className="py-2 text-sm text-muted">{att.data ? 'No attendance recorded yet.' : 'Loading…'}</p>
        )}
      </section>
    </div>
  );
}
