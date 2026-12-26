'use client';

import { useCallback, useEffect, useState } from 'react';
import { errorText } from './academics';
import { FormDialog } from './form-dialog';
import { Alert, Badge, Button } from './ui';
import { get, post } from '@/lib/api';

interface Certificate {
  id: string;
  number: string;
  title: string;
  remarks: string | null;
  issuedOn: string;
  issuedBy: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}
interface Place {
  enrolmentId: string;
  enrolmentNo: string;
  institutionName: string;
  canIssue: boolean;
  templates: { id: string; title: string }[];
  certificates: Certificate[];
}

export const shortDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' });

/** The Certificates section of a student record: what the college issued, issuing a new one and cancelling one. */
export function StudentCertificates({ studentId }: { studentId: string }) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState<Place | null>(null);
  const [cancelling, setCancelling] = useState<Certificate | null>(null);
  const base = `/students/${studentId}/certificates`;

  const load = useCallback(() => {
    get<{ data: Place[] }>(base)
      .then((r) => setPlaces(r.data))
      .catch((x) => setError(errorText(x)));
  }, [base]);
  useEffect(load, [load]);

  return (
    <section aria-label="Certificates" className="mb-6 rounded-lg border border-line bg-white">
      <div className="border-b border-line px-4 py-3">
        <h2 className="font-semibold text-navy">Certificates</h2>
      </div>
      <div className="space-y-4 px-4 py-3">
        {error ? <Alert>{error}</Alert> : null}
        {places?.map((p) => (
          <div key={p.enrolmentId} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {places.length > 1 ? (
                <h3 className="text-sm font-semibold">
                  {p.institutionName} · {p.enrolmentNo}
                </h3>
              ) : (
                <span />
              )}
              {p.canIssue && p.templates.length ? (
                <Button variant="secondary" onClick={() => setIssuing(p)}>
                  Issue certificate
                </Button>
              ) : null}
            </div>
            <ul className="divide-y divide-line text-sm">
              {p.certificates.map((c) => (
                <li key={c.id} aria-label={c.title} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium">{c.title}</p>
                    <p className="text-muted">
                      {c.number} · issued {shortDate(c.issuedOn)}
                      {c.issuedBy ? ` by ${c.issuedBy}` : ''}
                    </p>
                    {c.cancelReason ? <p className="text-danger">Cancelled: {c.cancelReason}</p> : null}
                  </div>
                  <div className="flex items-center gap-2">
                    {c.cancelledAt ? (
                      <Badge tone="bad">Cancelled</Badge>
                    ) : (
                      <>
                        <a className="font-medium text-brand hover:underline" href={`/api/v1/certificates/${c.id}/file`} download>
                          Download
                        </a>
                        {p.canIssue ? (
                          <Button variant="danger" onClick={() => setCancelling(c)}>
                            Cancel certificate
                          </Button>
                        ) : null}
                      </>
                    )}
                  </div>
                </li>
              ))}
              {!p.certificates.length ? (
                <li className="py-2 text-muted">
                  No certificates issued yet.{p.canIssue && !p.templates.length ? ' Add certificate templates under Students, Certificate templates.' : ''}
                </li>
              ) : null}
            </ul>
          </div>
        ))}
      </div>
      {issuing ? (
        <FormDialog
          open
          title="Issue certificate"
          intro={<p className="text-sm text-muted">The text is filled from this student&apos;s record and cannot be changed once issued. The student is told and can download it on the portal.</p>}
          fields={[
            { name: 'templateId', label: 'Certificate', type: 'select', required: true, options: issuing.templates.map((t) => ({ value: t.id, label: t.title })) },
            { name: 'remarks', label: 'Remarks', type: 'textarea', hint: 'Fills {{remarks}} in the text, for example conduct or the reason for leaving.' },
          ]}
          initial={{ templateId: issuing.templates[0].id }}
          submitLabel="Issue"
          submit={(v) =>
            post<{ data: Place[] }>(base, { enrolmentId: issuing.enrolmentId, templateId: v.templateId, remarks: v.remarks?.trim() || null }).then((r) => setPlaces(r.data))
          }
          onClose={() => setIssuing(null)}
          onDone={() => setIssuing(null)}
        />
      ) : null}
      {cancelling ? (
        <FormDialog
          open
          title={`Cancel ${cancelling.number}`}
          intro={<p className="text-sm text-muted">A cancelled certificate stays on record with the reason, and can no longer be downloaded.</p>}
          fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
          submitLabel="Cancel it"
          submit={(v) => post<{ data: Place[] }>(`/certificates/${cancelling.id}/cancel`, { reason: v.reason.trim() }).then((r) => setPlaces(r.data))}
          onClose={() => setCancelling(null)}
          onDone={() => setCancelling(null)}
        />
      ) : null}
    </section>
  );
}
