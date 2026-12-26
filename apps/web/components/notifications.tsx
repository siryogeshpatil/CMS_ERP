'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from './academics';
import { Alert, Button, EmptyState } from './ui';
import { get, type Page, post } from '@/lib/api';
import { cn } from '@/lib/cn';

export interface Notice {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  createdAt: string;
  readAt: string | null;
  /** Files that came with an announcement. */
  files?: { id: string; name: string }[];
}

/** Unread count, refreshed every minute and when the tab comes back into view. */
export function useUnread() {
  const [n, setN] = useState(0);
  const load = useCallback(() => {
    get<{ unread: number }>('/me/notifications/count')
      .then((r) => setN(r.unread))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('ucmaqs:notifications', load);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('ucmaqs:notifications', load);
    };
  }, [load]);
  return n;
}

export function Bell({ href, className }: { href: string; className?: string }) {
  const n = useUnread();
  return (
    <Link href={href} aria-label={n ? `Notifications, ${n} unread` : 'Notifications'} className={cn('relative inline-flex items-center', className)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      </svg>
      {n ? (
        <span className="absolute -right-2 -top-2 min-w-[1.1rem] rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {n > 99 ? '99+' : n}
        </span>
      ) : null}
    </Link>
  );
}

const ago = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const changed = () => window.dispatchEvent(new Event('ucmaqs:notifications'));

export function Inbox() {
  const router = useRouter();
  const [items, setItems] = useState<Notice[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (after?: string) => {
      try {
        const p = await get<Page<Notice>>(`/me/notifications?limit=30${unreadOnly ? '&unread=true' : ''}${after ? `&cursor=${after}` : ''}`);
        setItems((old) => (after ? [...(old ?? []), ...p.data] : p.data));
        setCursor(p.nextCursor);
      } catch (e) {
        setError(errorText(e));
      }
    },
    [unreadOnly],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const open = async (n: Notice) => {
    if (!n.readAt) {
      await post(`/me/notifications/${n.id}/read`).catch(() => undefined);
      setItems((old) => old?.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? null);
      changed();
    }
    if (n.link) router.push(n.link);
  };
  const readAll = async () => {
    await post('/me/notifications/read-all').catch((e) => setError(errorText(e)));
    changed();
    void load();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
          Unread only
        </label>
        <Button variant="secondary" onClick={readAll}>
          Mark all as read
        </Button>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      {!items ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !items.length ? (
        <EmptyState title={unreadOnly ? 'Nothing unread' : 'No notifications yet'} />
      ) : (
        <ul aria-label="Notifications" className="divide-y divide-line rounded-lg border border-line bg-white">
          {items.map((n) => (
            <li key={n.id} aria-label={n.title}>
              <button type="button" onClick={() => open(n)} className="flex w-full items-start gap-3 p-4 text-left hover:bg-surface">
                <span aria-hidden="true" className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-brand')} />
                <span className="min-w-0 flex-1">
                  <span className={cn('block', n.readAt ? '' : 'font-semibold')}>
                    {n.title}
                    {n.readAt ? null : <span className="sr-only"> (unread)</span>}
                  </span>
                  {n.body ? <span className="block whitespace-pre-line text-sm text-muted">{n.body}</span> : null}
                  <span className="block text-xs text-muted">{ago(n.createdAt)}</span>
                </span>
              </button>
              {n.files?.length ? (
                <ul aria-label={`Files with ${n.title}`} className="flex flex-wrap gap-x-4 px-9 pb-3 text-sm">
                  {n.files.map((f) => (
                    <li key={f.id}>
                      <a className="text-brand underline" href={`/api/v1/me/notifications/${n.id}/files/${f.id}`} download>
                        {f.name}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {cursor ? (
        <Button variant="secondary" onClick={() => load(cursor)}>
          Show older
        </Button>
      ) : null}
    </div>
  );
}
