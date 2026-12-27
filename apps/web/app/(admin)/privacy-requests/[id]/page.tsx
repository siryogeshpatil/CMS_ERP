'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { ChangeList, type ContactChange } from '@/components/contact-correction';
import { ERASE_LABELS, KIND_HINTS, KIND_LABELS, RequestBadge, type RequestKind, type RequestStatus, when } from '@/components/privacy';
import { Alert, Button, Field, PageHeader, Select, Textarea } from '@/components/ui';
import { api, get } from '@/lib/api';

interface Detail {
  id: string;
  version: number;
  kind: RequestKind;
  details: string;
  status: RequestStatus;
  dueAt: string;
  overdue: boolean;
  resolution: string | null;
  erased: string[];
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  subject: 'student' | 'staff' | 'applicant';
  studentId: string | null;
  studentNo: string | null;
  studentName: string;
  enrolmentNo: string | null;
  staffId: string | null;
  applicationId: string | null;
  applicationNo: string | null;
  employeeCode: string | null;
  designation: string | null;
  canDecide: boolean;
  contactChanges: ContactChange[] | null;
  contactAppliedAt: string | null;
}

export default function PrivacyRequestPage() {
  const { id } = useParams<{ id: string }>();
  const r = useResource<Detail>(`/privacy-requests/${id}`);
  const [v, setV] = useState({ status: 'completed', resolution: '', erase: [] as string[] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<string | null>(null);
  if (r.error) return <Alert>{r.error.status === 404 ? 'This request does not exist or is outside your access.' : errorText(r.error)}</Alert>;
  if (!r.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = r.data;
  const decide = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/privacy-requests/${id}/decide`, { ifMatch: d.version, body: { ...v, erase: v.status === 'completed' && d.kind === 'erasure' && d.subject === 'student' ? v.erase : [] } });
      r.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const preview = async () => {
    try {
      setCopy(JSON.stringify(await get(`/privacy-requests/${id}/data`), null, 2));
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm">
        <Link href="/privacy-requests" className="text-brand hover:underline">
          Privacy requests
        </Link>
      </p>
      <PageHeader title={KIND_LABELS[d.kind]} description={
          d.subject === 'staff'
            ? `${d.studentName} · staff ${d.employeeCode} · ${d.designation}`
            : d.subject === 'applicant'
              ? `${d.studentName} · applicant ${d.applicationNo}`
              : `${d.studentName} · ${d.enrolmentNo} · student ${d.studentNo}`
        } actions={<RequestBadge status={d.status} overdue={d.overdue} />} />
      <section aria-label="Request" className="rounded-lg border border-line bg-white p-4 text-sm">
        <p className="whitespace-pre-line">{d.details}</p>
        <p className="mt-2 text-muted">
          Received {when(d.createdAt)} · {d.status === 'open' ? `due ${when(d.dueAt)}` : `decided ${when(d.decidedAt)} by ${d.decidedByName ?? '—'}`}
        </p>
        <p className="mt-2 text-muted">
          {d.subject === 'applicant' ? (
            <>
              <Link href={`/applications/${d.applicationId}`} className="text-brand hover:underline">
                Open the application
              </Link>{' '}
              to make a correction. Nothing is erased automatically for applicants: make any agreed change in the application, then record what you did here. The applicant
              sees your reply on their tracking page.
            </>
          ) : d.subject === 'staff' ? (
            <>
              <Link href={`/staff/${d.staffId}`} className="text-brand hover:underline">
                Open the staff record
              </Link>{' '}
              to make a correction. Nothing is erased automatically for staff: make any agreed change in the staff record, then record what you did here.
            </>
          ) : (
            <>
              <Link href={`/students/${d.studentId}`} className="text-brand hover:underline">
                Open the student record
              </Link>
              {d.contactChanges ? '' : ' to make a correction.'}
            </>
          )}
        </p>
      </section>
      {d.contactChanges ? (
        <section aria-label="Changes asked for" className="rounded-lg border border-line bg-white p-4 text-sm">
          <h2 className="mb-2 font-semibold text-navy">Changes asked for</h2>
          <ChangeList changes={d.contactChanges} />
          <p className="mt-2 text-muted">
            {d.contactAppliedAt
              ? `Written to the record ${when(d.contactAppliedAt)}.`
              : d.status === 'open'
                ? 'Completing the request writes these to the record, as long as it still holds what the student saw. Declining leaves the record as it is.'
                : 'Not written to the record.'}
          </p>
        </section>
      ) : null}
      {d.status !== 'open' ? (
        <section aria-label="Decision" className="rounded-lg border border-line bg-white p-4 text-sm">
          <p className="whitespace-pre-line">{d.resolution}</p>
          {d.erased.length ? <p className="mt-2">Erased: {d.erased.map((x) => ERASE_LABELS[x] ?? x).join(', ')}</p> : null}
        </section>
      ) : null}
      {d.kind === 'access' ? (
        <section aria-label="Copy of personal data" className="rounded-lg border border-line bg-white p-4 text-sm">
          <p className="mb-2">{d.subject === 'applicant' ? 'The applicant can download this copy from their tracking page once the request is completed.' : d.subject === 'staff' ? 'They can download this copy from My HR once the request is completed.' : 'The student can download this copy from the portal once the request is completed.'}</p>
          {copy ? <pre className="max-h-80 overflow-auto rounded bg-surface p-3 text-xs">{copy}</pre> : <Button variant="secondary" onClick={preview}>Preview the copy</Button>}
        </section>
      ) : null}
      {d.canDecide ? (
        <form onSubmit={decide} aria-label="Decide" className="space-y-4 rounded-lg border border-line bg-white p-4">
          <h2 className="font-semibold text-navy">Decide</h2>
          {error ? (
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
            </Alert>
          ) : null}
          <p className="text-sm text-muted">{KIND_HINTS[d.kind]}</p>
          <Field label="Decision" required>
            {(fid) => (
              <Select id={fid} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}>
                <option value="completed">Completed</option>
                <option value="rejected">Declined</option>
              </Select>
            )}
          </Field>
          {d.kind === 'erasure' && d.subject === 'student' && v.status === 'completed' ? (
            <fieldset className="space-y-1 text-sm">
              <legend className="mb-1 font-medium">Remove from the student’s record</legend>
              {Object.entries(ERASE_LABELS).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={v.erase.includes(k)}
                    onChange={(e) => setV({ ...v, erase: e.target.checked ? [...v.erase, k] : v.erase.filter((x) => x !== k) })}
                  />
                  {label}
                </label>
              ))}
              <p className="text-xs text-muted">Results, marks, attendance, fees and admission records are kept as the law and the regulations require.</p>
            </fieldset>
          ) : null}
          <Field
            label={d.subject === 'staff' ? 'Reply to the staff member' : d.subject === 'applicant' ? 'Reply to the applicant' : 'Reply to the student'}
            required
            hint={
              d.subject === 'applicant'
                ? 'The applicant sees this on their tracking page. When declining, give the reason.'
                : `${d.subject === 'staff' ? 'They see this in My HR and get' : 'The student sees this in the portal and gets'} it as a notification. When declining, give the reason.`
            }
          >
            {(fid, desc) => (
              <Textarea id={fid} aria-describedby={desc} required minLength={5} maxLength={5000} rows={4} value={v.resolution} onChange={(e) => setV({ ...v, resolution: e.target.value })} />
            )}
          </Field>
          <div className="flex justify-end">
            <Button type="submit" busy={busy}>
              Save decision
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
