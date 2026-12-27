'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError, get } from '@/lib/api';

interface Result {
  kind: 'certificate' | 'letter' | 'grade card' | 'fee receipt' | 'hall ticket' | 'donation receipt' | 'identity card';
  number: string;
  title: string;
  issuedTo: string;
  institution: string;
  issuedOn: string;
  cancelled: boolean;
  cancelledOn: string | null;
  /** A grade card from a result revision since replaced. */
  superseded: boolean;
  details: Record<string, string> | null;
}

const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

/** Anyone holding a certificate or letter checks it here, from its QR code or by typing its reference and check code. */
function Verify() {
  const params = useSearchParams();
  const [number, setNumber] = useState(params.get('number') ?? '');
  const [code, setCode] = useState(params.get('code') ?? '');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (n: string, c: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await get<Result>(`/public/verify?number=${encodeURIComponent(n.trim())}&code=${encodeURIComponent(c.trim())}`));
    } catch (err) {
      setError(err instanceof ApiError ? (err.detail ?? err.title) : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const n = params.get('number');
    const c = params.get('code');
    if (n && c) void check(n, c);
  }, [params, check]);

  return (
    <div className="space-y-4 text-sm">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void check(number, code);
        }}
      >
        <Field label="Reference number" required>
          {(id, d) => <Input id={id} aria-describedby={d} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="ABC/CRT/2026/00001 or an enrolment number" required />}
        </Field>
        <Field label="Check code" required hint="Printed beside the QR code.">
          {(id, d) => <Input id={id} aria-describedby={d} value={code} onChange={(e) => setCode(e.target.value)} required />}
        </Field>
        <Button type="submit" className="w-full" busy={busy}>
          Check
        </Button>
      </form>
      {error ? <Alert>{error}</Alert> : null}
      {result ? (
        <section aria-label="Result" className="space-y-1 rounded-lg border border-line p-4">
          {result.superseded ? (
            <Alert tone="warning">This {result.kind} is genuine, but the result was revised later. Ask for the current one.</Alert>
          ) : result.cancelled && result.kind === 'hall ticket' ? (
            <Alert>This hall ticket is withheld by the institution; the candidate may not sit the papers on it.</Alert>
          ) : result.cancelled && result.kind === 'identity card' ? (
            <Alert>
              {result.title === 'Staff identity card'
                ? 'This identity card is genuine, but the person no longer works here, so it is no longer valid.'
                : 'This identity card is genuine, but the student is no longer enrolled, so it is no longer valid.'}
            </Alert>
          ) : result.cancelled ? (
            <Alert>This {result.kind} was cancelled by the institution{result.cancelledOn ? ` on ${longDate(result.cancelledOn)}` : ''} and is no longer valid.</Alert>
          ) : (
            <Alert tone="success">
              This {result.kind} is genuine.
              {result.kind === 'identity card' ? (result.title === 'Staff identity card' ? ' The person works here.' : ' The student is enrolled.') : ''}
            </Alert>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pt-2">
            <dt className="text-muted">Title</dt>
            <dd>{result.title}</dd>
            <dt className="text-muted">Issued to</dt>
            <dd>{result.issuedTo}</dd>
            <dt className="text-muted">Issued by</dt>
            <dd>{result.institution}</dd>
            <dt className="text-muted">Issued on</dt>
            <dd>{longDate(result.issuedOn)}</dd>
            {Object.entries(result.details ?? {}).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
            <dt className="text-muted">Reference</dt>
            <dd className="break-all">{result.number}</dd>
          </dl>
        </section>
      ) : null}
    </div>
  );
}

export default function VerifyPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-navy p-6">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-xl">
        <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
        <h1 className="mb-6 mt-1 text-xl font-semibold text-navy">Check a certificate or grade card</h1>
        <Suspense>
          <Verify />
        </Suspense>
      </div>
    </main>
  );
}
