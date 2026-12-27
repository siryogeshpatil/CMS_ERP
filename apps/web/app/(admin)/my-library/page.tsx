'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type MyLibraryData, MyLibraryView } from '@/components/library';
import { Alert, PageHeader } from '@/components/ui';
import { post } from '@/lib/api';

type Mine = { data: (MyLibraryData & { institutionId: string; institutionName: string; payOnline: boolean })[] };

/** Staff as borrowers: what they have out, and their fines, at each institution where they work. */
export default function MyLibraryPage() {
  const r = useResource<Mine>('/me/library');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const renew = async (loanId: string) => {
    setBusy(loanId);
    setError(null);
    try {
      r.setData(await post<Mine>(`/me/library/loans/${loanId}/renew`));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const payOnline = async (fineId: string) => {
    setBusy(fineId);
    setError(null);
    try {
      const p = await post<{ payUrl: string }>(`/me/library/fines/${fineId}/pay`);
      window.location.assign(p.payUrl);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  return (
    <div>
      <PageHeader title="My library" description="Books you have borrowed as a member of staff, your reservations and any fines." />
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {r.error ? (
        <Alert>{errorText(r.error)}</Alert>
      ) : !r.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !r.data.data.length ? (
        <p className="text-sm text-muted">The library has not set lending rules for staff yet, and you have nothing on loan.</p>
      ) : (
        <div className="max-w-2xl space-y-8">
          {r.data.data.map((d) => (
            <section key={d.institutionId} aria-label={d.institutionName}>
              {r.data!.data.length > 1 ? <h2 className="mb-2 text-lg font-semibold text-navy">{d.institutionName}</h2> : null}
              <MyLibraryView
                d={d}
                busy={busy}
                onRenew={renew}
                onPay={d.payOnline ? (id) => void payOnline(id) : undefined}
                receiptHref={(id) => `/my-library/receipts/${id}`}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
