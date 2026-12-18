'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from '@/components/academics';
import { ApplicationBadge } from '@/components/admissions';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError, get, query } from '@/lib/api';

interface Status {
  applicationNo: string;
  cycle: string;
  institutionName: string;
  status: string;
  meritRank: number | null;
  updatedAt: string;
}

/** Application status for applicants, using the number and the private token from the tracking link. */
export default function ApplicationStatusPage() {
  const [no, setNo] = useState('');
  const [token, setToken] = useState('');
  const [result, setResult] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async (n: string, t: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await get<Status>(`/public/application-status${query({ no: n.trim(), token: t.trim() })}`));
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
            <p className="text-xs text-muted">Last updated {new Date(result.updatedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</p>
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
