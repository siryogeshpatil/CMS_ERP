'use client';

import { useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { useEnrolment } from '@/components/portal';
import { shortDate } from '@/components/student-certificates';
import { Alert, Badge } from '@/components/ui';
import { get } from '@/lib/api';

interface Mine {
  id: string;
  number: string;
  title: string;
  issuedOn: string;
  cancelled: boolean;
}

/** The certificates the college issued to the student, to download. */
export default function PortalCertificates() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/certificates`;
  const [list, setList] = useState<Mine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<{ data: Mine[] }>(base)
      .then((r) => setList(r.data))
      .catch((x) => setError(errorText(x)));
  }, [base]);

  if (!list) return error ? <Alert>{error}</Alert> : <p className="text-sm text-muted">Loading…</p>;
  const enrolled = e.status === 'admitted' || e.status === 'active';
  return (
    <div className="space-y-4">
      <section aria-label="Identity card" className="rounded-lg border border-line bg-white p-4">
        <h2 className="mb-1 font-semibold text-navy">Identity card</h2>
        {enrolled ? (
          <p className="text-sm text-muted">
            Your student identity card, with your verified photo and a code anyone can scan to check you are enrolled.{' '}
            <a className="font-medium text-brand hover:underline" href={`/api/v1/me/enrolments/${e.enrolmentId}/identity-card`} download>
              Download identity card
            </a>
          </p>
        ) : (
          <p className="text-sm text-muted">Identity cards are for enrolled students only.</p>
        )}
      </section>
      <section aria-label="Certificates" className="rounded-lg border border-line bg-white p-4">
        <h2 className="mb-1 font-semibold text-navy">Certificates</h2>
        <p className="mb-3 text-sm text-muted">Certificates your college issued to you. To ask for one, such as a bonafide certificate, use Requests.</p>
        <ul className="divide-y divide-line text-sm">
          {list.map((c) => (
            <li key={c.id} aria-label={c.title} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div>
                <p className="font-medium">{c.title}</p>
                <p className="text-muted">
                  {c.number} · issued {shortDate(c.issuedOn)}
                </p>
              </div>
              {c.cancelled ? (
                <Badge tone="bad">Cancelled by the college</Badge>
              ) : (
                <a className="font-medium text-brand hover:underline" href={`/api/v1${base}/${c.id}/file`} download>
                  Download
                </a>
              )}
            </li>
          ))}
          {!list.length ? <li className="py-3 text-muted">No certificates yet.</li> : null}
        </ul>
      </section>
    </div>
  );
}
