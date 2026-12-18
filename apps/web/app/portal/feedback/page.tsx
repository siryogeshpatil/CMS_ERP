'use client';

import Link from 'next/link';
import { errorText, useResource } from '@/components/academics';
import { when } from '@/components/exams';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge } from '@/components/ui';

interface Mine {
  id: string;
  title: string;
  formName: string;
  confidential: boolean;
  subjectCode: string | null;
  teacherName: string | null;
  opensAt: string;
  closesAt: string;
  submittedAt: string | null;
}

export default function PortalFeedback() {
  const e = useEnrolment()!;
  const r = useResource<{ data: Mine[] }>(`/me/enrolments/${e.enrolmentId}/feedback`);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const now = Date.now();
  const open = r.data.data.filter((f) => !f.submittedAt && Date.parse(f.closesAt) > now);
  const rest = r.data.data.filter((f) => !open.includes(f));
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Feedback</h1>
      <p className="text-sm text-muted">Your feedback helps teachers improve. It never affects your attendance or marks.</p>
      {!r.data.data.length ? <p className="text-sm text-muted">Nothing to give feedback on yet.</p> : null}
      {open.length ? <List title="To give" items={open} /> : null}
      {rest.length ? <List title="Given and closed" items={rest} /> : null}
    </div>
  );
}

function List({ title, items }: { title: string; items: Mine[] }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-muted">{title}</h2>
      <ul className="divide-y divide-line rounded-lg border border-line bg-white">
        {items.map((f) => (
          <li key={f.id}>
            <Link href={`/portal/feedback/${f.id}`} className="block p-4 hover:bg-surface">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-brand">{f.title}</p>
                  <p className="text-sm text-muted">
                    {f.formName}
                    {f.teacherName ? ` · ${f.teacherName}` : ''}
                  </p>
                  <p className="text-sm">Open until {when(f.closesAt)}</p>
                </div>
                {f.submittedAt ? <Badge tone="good">Given</Badge> : Date.parse(f.closesAt) > Date.now() ? <Badge tone="warn">To give</Badge> : <Badge>Closed</Badge>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
