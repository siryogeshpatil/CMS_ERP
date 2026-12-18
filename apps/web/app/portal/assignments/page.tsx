'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import { SubmissionBadge, when } from '@/components/assignments';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge } from '@/components/ui';

interface Mine {
  id: string;
  title: string;
  subjectCode: string;
  subjectName: string;
  teacherName: string;
  dueAt: string;
  lateUntil: string | null;
  maxMarks: number;
  status: string;
  submissionStatus: string | null;
  isLate: boolean | null;
  finalMarks: number | null;
}

export default function PortalAssignments() {
  const e = useEnrolment()!;
  const r = useResource<{ data: Mine[] }>(`/me/enrolments/${e.enrolmentId}/assignments`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const now = Date.now();
  const open = (a: Mine) => a.status === 'published' && !a.submissionStatus && now <= Date.parse(a.lateUntil ?? a.dueAt);
  const todo = r.data.data.filter(open).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const rest = r.data.data.filter((a) => !open(a));
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Assignments</h1>
      {!r.data.data.length ? <p className="text-sm text-muted">No assignments have been set for your class yet.</p> : null}
      {todo.length ? <List title="To do" items={todo} /> : null}
      {rest.length ? <List title="Handed in and past" items={rest} /> : null}
    </div>
  );
}

function List({ title, items }: { title: string; items: Mine[] }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      <ul className="divide-y divide-line rounded-lg border border-line bg-white">
        {items.map((a) => {
          const overdue = !a.submissionStatus && Date.now() > Date.parse(a.dueAt);
          return (
            <li key={a.id}>
              <Link href={`/portal/assignments/${a.id}`} className="block p-4 hover:bg-surface">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-brand">{a.title}</p>
                    <p className="text-sm text-muted">
                      {a.subjectCode} · {a.subjectName} · {a.teacherName}
                    </p>
                    <p className="text-sm">Due {when(a.dueAt)}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <SubmissionBadge status={a.submissionStatus} />
                    {a.isLate || (overdue && a.lateUntil) ? <Badge tone="warn">Late</Badge> : null}
                    {a.finalMarks !== null ? (
                      <span className="text-sm font-semibold tabular-nums">
                        {a.finalMarks}/{a.maxMarks}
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
