'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { type AdmissionDocument, DocumentList, rupees } from '@/components/admission-documents';
import { ApplicationBadge } from '@/components/admissions';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError, get, query, upload } from '@/lib/api';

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
