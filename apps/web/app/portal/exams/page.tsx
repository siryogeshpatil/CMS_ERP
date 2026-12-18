'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge } from '@/components/ui';

interface MyExam {
  id: string;
  title: string;
  subjectCode: string;
  subjectName: string;
  opensAt: string;
  closesAt: string;
  durationMinutes: number;
  attemptsAllowed: number;
  attemptsUsed: number;
  inProgress: boolean;
  status: string;
  released: boolean;
  score: number | null;
  maxMarks: number;
}

export default function PortalExams() {
  const e = useEnrolment()!;
  const r = useResource<{ data: MyExam[] }>(`/me/enrolments/${e.enrolmentId}/online-exams`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const now = Date.now();
  const live = (x: MyExam) => x.status === 'published' && now < Date.parse(x.closesAt);
  const upcoming = r.data.data.filter(live).sort((a, b) => a.opensAt.localeCompare(b.opensAt));
  const past = r.data.data.filter((x) => !live(x));
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Online exams</h1>
      {!r.data.data.length ? <p className="text-sm text-muted">No online exams have been set for your class yet.</p> : null}
      {upcoming.length ? <List title="Open and upcoming" items={upcoming} /> : null}
      {past.length ? <List title="Finished" items={past} /> : null}
    </div>
  );
}

function List({ title, items }: { title: string; items: MyExam[] }) {
  const now = Date.now();
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      <ul className="divide-y divide-line rounded-lg border border-line bg-white">
        {items.map((x) => {
          const open = x.status === 'published' && now >= Date.parse(x.opensAt) && now < Date.parse(x.closesAt);
          return (
            <li key={x.id}>
              <Link href={`/portal/exams/${x.id}`} className="block p-4 hover:bg-surface">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-brand">{x.title}</p>
                    <p className="text-sm text-muted">
                      {x.subjectCode} · {x.subjectName} · {x.durationMinutes} minutes
                    </p>
                    <p className="text-sm">
                      {when(x.opensAt)} to {when(x.closesAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {x.inProgress ? (
                      <Badge tone="warn">In progress</Badge>
                    ) : open && x.attemptsUsed < x.attemptsAllowed ? (
                      <Badge tone="good">Open now</Badge>
                    ) : x.attemptsUsed ? (
                      <Badge>Attempted</Badge>
                    ) : x.status === 'published' && now < Date.parse(x.opensAt) ? (
                      <Badge>Upcoming</Badge>
                    ) : (
                      <Badge tone="bad">Missed</Badge>
                    )}
                    {x.released && x.score !== null ? (
                      <span className="text-sm font-semibold tabular-nums">
                        {x.score}/{x.maxMarks}
                      </span>
                    ) : null}
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
