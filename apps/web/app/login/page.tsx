'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError, post } from '@/lib/api';

type Step = { kind: 'password' } | { kind: 'mfa'; challengeToken: string } | { kind: 'forgot' } | { kind: 'sent' };

export default function LoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Typing before the page is interactive would be lost when React takes over the form, so the
  // fields stay disabled until then.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError ? (err.status === 429 ? err.detail ?? err.title : err.title) : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  const signIn = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await post<{ status: string; challengeToken?: string }>('/auth/login', { email, password });
      if (res.status === 'mfa_required') setStep({ kind: 'mfa', challengeToken: res.challengeToken! });
      else router.replace('/');
    });
  };

  const verify = (e: React.FormEvent) => {
    e.preventDefault();
    if (step.kind !== 'mfa') return;
    void run(async () => {
      await post('/auth/mfa/verify', { challengeToken: step.challengeToken, code: code.trim() });
      router.replace('/');
    });
  };

  const forgot = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await post('/auth/password/forgot', { email });
      setStep({ kind: 'sent' });
    });
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-navy p-6">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-xl">
        <div className="mb-6">
          <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
          <h1 className="mt-1 text-xl font-semibold text-navy">
            {step.kind === 'mfa' ? 'Two-step verification' : step.kind === 'forgot' || step.kind === 'sent' ? 'Reset your password' : 'Sign in'}
          </h1>
        </div>

        {error ? (
          <div className="mb-4">
            <Alert>{error}</Alert>
          </div>
        ) : null}

        {step.kind === 'password' ? (
          <form onSubmit={signIn} className="space-y-4">
            <Field label="Email">
              {(id) => <Input id={id} type="email" autoComplete="username" required disabled={!ready} value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <Field label="Password">
              {(id) => (
                <Input id={id} type="password" autoComplete="current-password" required disabled={!ready} value={password} onChange={(e) => setPassword(e.target.value)} />
              )}
            </Field>
            <Button type="submit" busy={busy} disabled={!ready} className="w-full">
              Sign in
            </Button>
            <button type="button" className="w-full text-center text-sm text-brand hover:underline" onClick={() => setStep({ kind: 'forgot' })}>
              Forgot password?
            </button>
          </form>
        ) : null}

        {step.kind === 'mfa' ? (
          <form onSubmit={verify} className="space-y-4">
            <p className="text-sm text-muted">Enter the 6-digit code from your authenticator app.</p>
            <Field label="Verification code">
              {(id) => (
                <Input
                  id={id}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" busy={busy} className="w-full">
              Verify
            </Button>
          </form>
        ) : null}

        {step.kind === 'forgot' ? (
          <form onSubmit={forgot} className="space-y-4">
            <Field label="Email">
              {(id) => <Input id={id} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <Button type="submit" busy={busy} className="w-full">
              Send reset link
            </Button>
            <button type="button" className="w-full text-center text-sm text-brand hover:underline" onClick={() => setStep({ kind: 'password' })}>
              Back to sign in
            </button>
          </form>
        ) : null}

        {step.kind === 'sent' ? (
          <div className="space-y-4">
            <Alert tone="success">If an account exists for {email}, a reset link is on its way. It is valid for 30 minutes.</Alert>
            <Button variant="secondary" className="w-full" onClick={() => setStep({ kind: 'password' })}>
              Back to sign in
            </Button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
