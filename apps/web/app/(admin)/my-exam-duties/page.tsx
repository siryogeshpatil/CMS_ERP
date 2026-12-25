'use client';

import { errorText, useResource } from '@/components/academics';
import { Alert, EmptyState, PageHeader } from '@/components/ui';

interface Duty {
  id: string;
  sessionName: string;
  examDate: string;
  startsAt: string;
  endsAt: string;
  room: string;
  roomName: string;
  candidates: number;
}

/** The signed-in teacher's coming invigilation duties. */
export default function MyExamDutiesPage() {
  const r = useResource<{ data: Duty[] }>('/me/exam-duties');
  return (
    <div className="max-w-3xl">
      <PageHeader title="My exam duties" description="The exam rooms you invigilate, from today on." />
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {r.data && !r.data.data.length ? <EmptyState title="No duties coming up" /> : null}
      {r.data?.data.length ? (
        <ul aria-label="My exam duties" className="divide-y divide-line rounded-lg border border-line bg-white">
          {r.data.data.map((d) => (
            <li key={d.id} className="p-4 text-sm">
              <p className="font-medium">
                {d.examDate}, {d.startsAt} to {d.endsAt} · {d.room} {d.roomName}
              </p>
              <p className="text-muted">
                {d.sessionName} · {d.candidates} candidates
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
