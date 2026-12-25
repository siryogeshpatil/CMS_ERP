'use client';

import { errorText, useResource } from '@/components/academics';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge } from '@/components/ui';

interface MySession {
  sessionId: string;
  sessionName: string;
  instructions: string;
  ticketId: string;
  ticketNumber: string;
  ticketStatus: 'issued' | 'withheld';
  withheldReason: string | null;
  papers: { date: string; startsAt: string; endsAt: string; subjectCode: string; subjectName: string; room: string | null; roomName: string | null; seat: number | null }[];
}

const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** The student's exam timetable for each published session, with room, seat and the hall ticket. */
export default function PortalHallTickets() {
  const e = useEnrolment()!;
  const r = useResource<{ data: MySession[] }>(`/me/enrolments/${e.enrolmentId}/exams`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Hall tickets</h1>
      {!r.data.data.length ? <p className="text-sm text-muted">No exam timetable has been published for you yet.</p> : null}
      {r.data.data.map((s) => (
        <section key={s.sessionId} aria-label={s.sessionName} className="rounded-lg border border-line bg-white p-4">
          <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold text-navy">{s.sessionName}</h2>
              <p className="text-sm text-muted">Hall ticket {s.ticketNumber}</p>
            </div>
            {s.ticketStatus === 'issued' ? <Badge tone="good">Issued</Badge> : <Badge tone="bad">Withheld</Badge>}
          </div>
          {s.ticketStatus === 'withheld' ? (
            <Alert tone="warning">
              Your hall ticket is withheld: {s.withheldReason}. Please speak to the examination office.
            </Alert>
          ) : (
            <a className="mb-3 inline-block font-medium text-brand underline" href={`/api/v1/me/enrolments/${e.enrolmentId}/exams/${s.ticketId}/hall-ticket`} download>
              Download hall ticket
            </a>
          )}
          <ul className="divide-y divide-line">
            {s.papers.map((p) => (
              <li key={`${p.date}${p.subjectCode}`} className="py-2 text-sm">
                <p className="font-medium">
                  {p.subjectCode} {p.subjectName}
                </p>
                <p className="text-muted">
                  {longDate(p.date)}, {p.startsAt} to {p.endsAt}
                  {p.room ? ` · ${p.room}${p.roomName ? ` (${p.roomName})` : ''}, seat ${p.seat}` : s.ticketStatus === 'issued' ? ' · seat to be told' : ''}
                </p>
              </li>
            ))}
          </ul>
          {s.instructions ? <p className="mt-2 whitespace-pre-wrap text-sm">{s.instructions}</p> : null}
        </section>
      ))}
    </div>
  );
}
