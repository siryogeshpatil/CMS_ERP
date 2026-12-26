'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { ApiError, post } from '@/lib/api';

/** The link at the foot of an alumni newsletter. Nothing changes until the button is pressed, so mail scanners that open links do not unsubscribe anyone. */
function Unsubscribe() {
  const token = useSearchParams().get('token') ?? '';
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!token) return <Alert>This link is incomplete. Open the link from your email again.</Alert>;
  if (done)
    return (
      <Alert tone="success">
        Done. {done} will no longer email you as an alumnus. You can agree again at any time from your alumni portal.
      </Alert>
    );
  return (
    <div className="space-y-4 text-sm">
      {error ? <Alert>{error}</Alert> : null}
      <p>This withdraws your agreement to be contacted by your college as an alumnus, so its newsletters and other alumni emails stop.</p>
      <Button
        className="w-full"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            setDone((await post<{ institution: string }>('/public/alumni-unsubscribe', { token })).institution);
          } catch (err) {
            setError(err instanceof ApiError ? (err.detail ?? err.title) : 'Something went wrong');
          } finally {
            setBusy(false);
          }
        }}
      >
        Stop these emails
      </Button>
    </div>
  );
}

export default function UnsubscribePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-navy p-6">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-xl">
        <p className="text-sm font-semibold tracking-wide text-accent">UCMAQS</p>
        <h1 className="mb-6 mt-1 text-xl font-semibold text-navy">Stop alumni emails</h1>
        <Suspense>
          <Unsubscribe />
        </Suspense>
      </div>
    </main>
  );
}
