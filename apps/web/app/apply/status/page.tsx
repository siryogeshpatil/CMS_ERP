'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { type AdmissionDocument, DocumentList, rupees } from '@/components/admission-documents';
import { MyGrievanceDetail, MyGrievanceList } from '@/components/my-grievances';
import { ApplicationBadge } from '@/components/admissions';
import { KIND_HINTS, KIND_LABELS, RequestBadge, type RequestKind, type RequestStatus, when } from '@/components/privacy';
import { Alert, Button, Field, Input, Select, Textarea } from '@/components/ui';
import { ApiError, get, post, query, upload } from '@/lib/api';

interface Status {
  applicationNo: string;
  cycle: string;
  institutionName: string;
  status: string;
  meritRank: number | null;
  updatedAt: string;
}
interface Documents {
  canUpload: boolean;
  documents: AdmissionDocument[];
  fee: { number: string; title: string; amount: number; dueDate: string; balance: number } | null;
  admissionFee: number | null;
}

interface Privacy {
  settings: { officerName: string; officerEmail: string; officerPhone: string | null; responseDays: number; noticeUrl: string | null } | null;
  requests: { id: string; kind: RequestKind; status: RequestStatus; dueAt: string; resolution: string | null; createdAt: string; decidedAt: string | null; canDownload: boolean }[];
}

/** The applicant's privacy rights and requests, with the same number and tracking code. */
function ApplicantPrivacy({ creds }: { creds: { no: string; token: string } }) {
  const [d, setD] = useState<Privacy | null>(null);
  const [asking, setAsking] = useState(false);
  const [v, setV] = useState({ kind: 'access' as RequestKind, details: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = query(creds);
  useEffect(() => {
    get<Privacy>(`/public/application-privacy${q}`).then(setD, (e) => setError(errorText(e)));
  }, [q]);
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setD(await post<Privacy>(`/public/application-privacy/requests${q}`, v));
      setAsking(false);
      setV({ kind: 'access', details: '' });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!d) return error ? <Alert>{error}</Alert> : null;
  return (
    <section aria-label="Privacy" className="space-y-3 rounded-lg border border-line bg-white p-6 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-navy">Your privacy</h2>
        {d.settings && !asking ? <Button variant="secondary" onClick={() => setAsking(true)}>Make a privacy request</Button> : null}
      </div>
      {d.settings ? (
        <p>
          Under the Digital Personal Data Protection Act you can ask for a copy of the personal data the college holds about your application, a correction or
          erasure, nominate someone, or raise a grievance. The college replies within {d.settings.responseDays} days. Contact: {d.settings.officerName} ·{' '}
          <a className="text-brand underline" href={`mailto:${d.settings.officerEmail}`}>
            {d.settings.officerEmail}
          </a>
          {d.settings.officerPhone ? ` · ${d.settings.officerPhone}` : ''}
        </p>
      ) : (
        <p>The college has not set up its privacy contact yet. Please write to the admissions office.</p>
      )}
      {error ? <Alert>{error}</Alert> : null}
      {asking ? (
        <form onSubmit={submit} aria-label="Make a privacy request" className="space-y-4">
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
      {d.requests.length ? (
        <ul aria-label="My privacy requests" className="divide-y divide-line">
          {d.requests.map((x) => (
            <li key={x.id} aria-label={KIND_LABELS[x.kind]} className="space-y-1 py-3">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">{KIND_LABELS[x.kind]}</p>
                <RequestBadge status={x.status} />
              </div>
              <p className="text-muted">
                Sent {when(x.createdAt)} · {x.status === 'open' ? `reply due by ${when(x.dueAt)}` : `decided ${when(x.decidedAt)}`}
              </p>
              {x.resolution ? <p className="whitespace-pre-line">{x.resolution}</p> : null}
              {x.canDownload ? (
                <a className="inline-block font-medium text-brand underline" href={`/api/v1/public/application-privacy/requests/${x.id}/data${q}`}>
                  Download my data
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The applicant's grievances, with the same number and tracking code; one opens in place. */
function ApplicantGrievances({ creds }: { creds: { no: string; token: string } }) {
  const [open, setOpen] = useState<string | null>(null);
  const q = query(creds);
  const base = '/public/application-grievances';
  return (
    <section aria-label="Grievances" className="rounded-lg border border-line bg-white p-6">
      {open ? (
        <MyGrievanceDetail url={`${base}/${open}`} q={q} backHref="#" onBack={() => setOpen(null)} files={false} />
      ) : (
        <MyGrievanceList base={base} q={q} linkPrefix="#" who="applicant" onOpen={setOpen} />
      )}
    </section>
  );
}

/** Application status for applicants, using the number and the private token from the tracking link. */
export default function ApplicationStatusPage() {
  const [no, setNo] = useState('');
  const [token, setToken] = useState('');
  const [result, setResult] = useState<Status | null>(null);
  const [docs, setDocs] = useState<Documents | null>(null);
  const [creds, setCreds] = useState<{ no: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async (n: string, t: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    setDocs(null);
    const q = query({ no: n.trim(), token: t.trim() });
    try {
      setResult(await get<Status>(`/public/application-status${q}`));
      setDocs(await get<Documents>(`/public/application-documents${q}`));
      setCreds({ no: n.trim(), token: t.trim() });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'No application matches that number and tracking code.' : errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const n = p.get('no') ?? '';
    const t = p.get('token') ?? '';
    setNo(n);
    setToken(t);
    if (n && t) {
      // Keep the token out of the address bar and browser history once it has been read.
      window.history.replaceState(null, '', '/apply/status');
      void look(n, t);
    }
  }, [look]);

  return (
    <main className="min-h-screen bg-surface">
      <header className="bg-navy px-6 py-4 text-white">
        <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
        <h1 className="text-xl font-semibold">Application status</h1>
      </header>
      <div className="mx-auto max-w-xl space-y-4 p-6">
        {result ? (
          <section aria-label="Your application" className="space-y-2 rounded-lg border border-line bg-white p-6">
            <p className="text-sm text-muted">
              {result.cycle} · {result.institutionName}
            </p>
            <p>
              Application <strong className="font-mono">{result.applicationNo}</strong>
            </p>
            <p className="flex items-center gap-2">
              Status: <ApplicationBadge status={result.status} />
            </p>
            {result.meritRank ? <p>Merit rank: {result.meritRank}</p> : null}
            {docs?.fee ? (
              <Alert tone={Number(docs.fee.balance) > 0 ? 'warning' : 'success'}>
                {Number(docs.fee.balance) > 0
                  ? `${docs.fee.title}: ${rupees(docs.fee.balance)} due by ${docs.fee.dueDate} (invoice ${docs.fee.number}). Pay it at the college office or from the student portal.`
                  : `${docs.fee.title} is paid (invoice ${docs.fee.number}).`}
              </Alert>
            ) : docs?.admissionFee ? (
              <p className="text-sm">Admission fee: {rupees(docs.admissionFee)}, payable once you are enrolled.</p>
            ) : null}
            <p className="text-xs text-muted">Last updated {new Date(result.updatedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
          </section>
        ) : null}
        {result && docs && creds ? (
          <section aria-label="Documents" className="space-y-2 rounded-lg border border-line bg-white p-6">
            <h2 className="font-semibold text-navy">Documents</h2>
            {docs.canUpload && docs.documents.length ? <p className="text-sm text-muted">Upload a clear scan or photo of each document. The admissions office checks each one.</p> : null}
            <DocumentList
              docs={docs.documents}
              canUpload={docs.canUpload}
              upload={async (code, file) => setDocs(await upload<Documents>(`/public/application-documents${query({ ...creds, code })}`, file))}
              href={(fid) => `/api/v1/public/application-documents/${fid}/file${query(creds)}`}
            />
          </section>
        ) : null}
        {result && creds ? <ApplicantGrievances creds={creds} /> : null}
        {result && creds ? <ApplicantPrivacy creds={creds} /> : null}
        {error ? <Alert>{error}</Alert> : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void look(no, token);
          }}
          className="space-y-4 rounded-lg border border-line bg-white p-6"
        >
          <Field label="Application number" required>
            {(id) => <Input id={id} required value={no} onChange={(e) => setNo(e.target.value)} />}
          </Field>
          <Field label="Tracking code" required hint="From the link you were given when you applied">
            {(id) => <Input id={id} required value={token} onChange={(e) => setToken(e.target.value)} />}
          </Field>
          <Button type="submit" busy={busy}>
            Check status
          </Button>
        </form>
        <p className="text-center text-sm">
          <Link href="/apply" className="text-brand hover:underline">
            Back to admissions
          </Link>
        </p>
      </div>
    </main>
  );
}
