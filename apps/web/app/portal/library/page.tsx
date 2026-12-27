'use client';

import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { MATERIAL, type MyLibraryData, MyLibraryView } from '@/components/library';
import { useEnrolment } from '@/components/portal';
import { Alert, Badge, Button, Input, Select } from '@/components/ui';
import { get, post, query } from '@/lib/api';

interface Hit {
  id: string;
  material: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  publisher: string | null;
  edition: string | null;
  year: number | null;
  callNumber: string | null;
  digital: boolean;
  url: string | null;
  accessNote: string | null;
  available: number;
  inCirculation: number;
  waiting: number;
}

export default function PortalLibrary() {
  const e = useEnrolment()!;
  const base = `/me/enrolments/${e.enrolmentId}/library`;
  const mine = useResource<MyLibraryData>(base);
  const online = useResource<{ enabled: boolean }>(`/me/enrolments/${e.enrolmentId}/online-payments`);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [q, setQ] = useState('');
  const [material, setMaterial] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setMessage(null);
    try {
      setMessage({ tone: 'success', text: await fn() });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };
  const search = (ev: React.FormEvent) => {
    ev.preventDefault();
    void run('search', async () => {
      const r = await get<{ data: Hit[] }>(`${base}/search${query({ q: q.trim(), material })}`);
      setHits(r.data);
      return r.data.length ? `${r.data.length} found` : 'Nothing found';
    });
  };

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-navy">Library</h1>
      {message ? (
        <div>
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      ) : null}
      {mine.error ? (
        <Alert>{errorText(mine.error)}</Alert>
      ) : !mine.data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <MyLibraryView
          d={mine.data}
          busy={busy}
          receiptHref={(id) => `/portal/library/receipts/${id}`}
          onPay={
            online.data?.enabled
              ? (id) =>
                  void run(id, async () => {
                    const r = await post<{ payUrl: string }>(`${base}/fines/${id}/pay`);
                    window.location.assign(r.payUrl);
                    return 'Taking you to the payment page…';
                  })
              : undefined
          }
          onRenew={(id) =>
            void run(id, async () => {
              const d = await post<MyLibraryData>(`${base}/loans/${id}/renew`);
              mine.setData(d);
              return `Renewed; now due ${d.loans.find((l) => l.id === id)?.dueOn}.`;
            })
          }
          onCancel={(id) =>
            void run(id, async () => {
              mine.setData(await post<MyLibraryData>(`${base}/reservations/${id}/cancel`));
              return 'Reservation cancelled.';
            })
          }
        />
      )}
      <section aria-label="Catalogue" className="rounded-lg border border-line bg-white p-4 text-sm">
        <h2 className="mb-2 font-semibold text-navy">Find a book or e-resource</h2>
        <form onSubmit={search} className="flex flex-wrap gap-2">
          <Input aria-label="Title, author or subject" placeholder="Title, author or subject" className="min-w-0 flex-1" value={q} onChange={(ev) => setQ(ev.target.value)} />
          <Select aria-label="Type" className="w-auto" value={material} onChange={(ev) => setMaterial(ev.target.value)}>
            <option value="">All types</option>
            {Object.entries(MATERIAL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Button type="submit" busy={busy === 'search'}>
            Search
          </Button>
        </form>
        {hits ? (
          <ul className="mt-3 divide-y divide-line">
            {hits.map((h) => {
              const reserved = mine.data?.reservations.some((r) => r.titleId === h.id);
              return (
                <li key={h.id} aria-label={h.title} className="py-3">
                  <p className="font-medium">{h.title}</p>
                  <p className="text-muted">
                    {[h.authors.join(', '), h.edition, h.year, MATERIAL[h.material]].filter(Boolean).join(' · ')}
                    {h.callNumber ? ` · ${h.callNumber}` : ''}
                  </p>
                  {h.digital ? (
                    <p className="mt-1">
                      <a className="text-brand underline" href={h.url ?? '#'} target="_blank" rel="noopener noreferrer">
                        Open online
                      </a>
                      {h.accessNote ? <span className="text-muted"> · {h.accessNote}</span> : null}
                    </p>
                  ) : h.available > 0 ? (
                    <Badge tone="good">{`${h.available} on the shelf`}</Badge>
                  ) : h.inCirculation === 0 ? (
                    <Badge>Not available</Badge>
                  ) : (
                    <div className="mt-1 flex items-center gap-2">
                      <Badge tone="warn">{h.waiting ? `All out · ${h.waiting} waiting` : 'All out'}</Badge>
                      {reserved ? (
                        <span className="text-muted">Reserved</span>
                      ) : (
                        <Button
                          variant="secondary"
                          busy={busy === h.id}
                          onClick={() =>
                            void run(h.id, async () => {
                              mine.setData(await post<MyLibraryData>(`${base}/reservations`, { titleId: h.id }));
                              return `Reserved ${h.title}. You will be told when it is ready to collect.`;
                            })
                          }
                        >
                          Reserve
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
