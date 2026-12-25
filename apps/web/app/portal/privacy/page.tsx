'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ContactCorrection } from '@/components/contact-correction';
import { useEnrolment } from '@/components/portal';
import { ERASE_LABELS, KIND_HINTS, KIND_LABELS, RequestBadge, type RequestKind, type RequestStatus, when } from '@/components/privacy';
import { Alert, Button, Field, Select, Textarea } from '@/components/ui';
import { post } from '@/lib/api';

interface Mine {
  settings: { officerName: string; officerEmail: string; officerPhone: string | null; responseDays: number; noticeUrl: string | null } | null;
  consents: { purpose: string; noticeVersion: string; givenBy: string; guardianName: string | null; givenAt: string; withdrawnAt: string | null }[];
  requests: { id: string; kind: RequestKind; details: string; status: RequestStatus; dueAt: string; resolution: string | null; erased: string[]; createdAt: string; decidedAt: string | null; canDownload: boolean }[];
}

export default function PortalPrivacy() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}`;
  const r = useResource<Mine>(`${base}/privacy`);
  const [asking, setAsking] = useState(false);
  const [v, setV] = useState({ kind: 'access' as RequestKind, details: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (r.error) return <Alert>{errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = r.data;
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`${base}/privacy-requests`, v);
      setAsking(false);
      setV({ kind: 'access', details: '' });
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold text-navy">Privacy</h1>
        {d.settings && !asking ? <Button onClick={() => setAsking(true)}>Make a request</Button> : null}
      </div>
      <section aria-label="Privacy contact" className="rounded-lg border border-line bg-white p-4 text-sm">
        {d.settings ? (
          <>
            <p>
              Your rights under the Digital Personal Data Protection Act: ask for a copy of your data, a correction or erasure, nominate someone, or raise a grievance.
              The college replies within {d.settings.responseDays} days.
            </p>
            <p className="mt-2">
              Contact: {d.settings.officerName} · <a className="text-brand underline" href={`mailto:${d.settings.officerEmail}`}>{d.settings.officerEmail}</a>
              {d.settings.officerPhone ? ` · ${d.settings.officerPhone}` : ''}
            </p>
            {d.settings.noticeUrl ? (
              <p className="mt-2">
                <a className="text-brand underline" href={d.settings.noticeUrl} target="_blank" rel="noreferrer">
                  Read the privacy notice
                </a>
              </p>
            ) : null}
          </>
        ) : (
          <p>Your college has not set up its privacy contact yet. Please write to the college office.</p>
        )}
      </section>
      {asking ? (
        <form onSubmit={submit} aria-label="Make a request" className="space-y-4 rounded-lg border border-line bg-white p-4">
          {error ? <Alert>{error}</Alert> : null}
          <Field label="What do you want?" required hint={KIND_HINTS[v.kind]}>
            {(id, h) => (
              <Select id={id} aria-describedby={h} value={v.kind} onChange={(x) => setV({ ...v, kind: x.target.value as RequestKind })}>
                {Object.entries(KIND_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Details" required hint="At least 10 characters.">
            {(id, h) => <Textarea id={id} aria-describedby={h} required minLength={10} maxLength={5000} rows={4} value={v.details} onChange={(x) => setV({ ...v, details: x.target.value })} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={busy}>
              Send request
            </Button>
          </div>
        </form>
      ) : null}
      <ContactCorrection enrolmentId={e.enrolmentId} onSent={r.reload} />
      <section aria-label="My requests" className="rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">My requests</h2>
        {!d.requests.length ? (
          <p className="p-4 text-sm text-muted">No requests yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {d.requests.map((q) => (
              <li key={q.id} aria-label={KIND_LABELS[q.kind]} className="space-y-1 p-4 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium">{KIND_LABELS[q.kind]}</p>
                  <RequestBadge status={q.status} />
                </div>
                <p className="text-muted">
                  Sent {when(q.createdAt)} · {q.status === 'open' ? `reply due by ${when(q.dueAt)}` : `decided ${when(q.decidedAt)}`}
                </p>
                {q.resolution ? <p className="whitespace-pre-line">{q.resolution}</p> : null}
                {q.erased.length ? <p>Removed: {q.erased.map((x) => ERASE_LABELS[x] ?? x).join(', ')}</p> : null}
                {q.canDownload ? (
                  <a className="inline-block font-medium text-brand underline" href={`/api/v1/me/privacy-requests/${q.id}/data`}>
                    Download my data
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="My consents" className="rounded-lg border border-line bg-white">
        <h2 className="border-b border-line px-4 py-3 font-semibold text-navy">Consents on record</h2>
        <ul className="divide-y divide-line">
          {d.consents.map((c, i) => (
            <li key={i} className="p-4 text-sm">
              {c.purpose.replaceAll('_', ' ')} · notice {c.noticeVersion} · given by {c.givenBy === 'guardian' ? `guardian ${c.guardianName}` : 'you'} on {when(c.givenAt)}
              {c.withdrawnAt ? ` · withdrawn ${when(c.withdrawnAt)}` : ''}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
