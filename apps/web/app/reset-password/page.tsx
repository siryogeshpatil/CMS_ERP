'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { ApiError, post } from '@/lib/api';

function ResetForm() {
  const token = useSearchParams().get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return setError('The two passwords do not match');
    setBusy(true);
    setError(null);
    try {
      await post('/auth/password/reset', { token, newPassword: password });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? (err.detail ?? err.title) : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <Alert>This link is incomplete. Open the link from your email again.</Alert>;
  if (done)
    return (
      <div className="space-y-4">
        <Alert tone="success">Your password is set. You can now sign in.</Alert>
        <Link href="/login" className="block text-center text-brand hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  return (
    <form onSubmit={submit} className="space-y-4">
      {error ? <Alert>{error}</Alert> : null}
      <Field label="New password" hint="At least 12 characters, not containing your email name">
        {(id, d) => (
          <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        )}
      </Field>
      <Field label="Confirm password">
        {(id) => <Input id={id} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
      </Field>
      <Button type="submit" busy={busy} className="w-full">
        Set password
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-navy p-6">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-xl">
        <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
        <h1 className="mb-6 mt-1 text-xl font-semibold text-navy">Set your password</h1>
        <Suspense>
          <ResetForm />
        </Suspense>
      </div>
    </main>
  );
}
