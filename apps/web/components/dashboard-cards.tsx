'use client';

import Link from 'next/link';
import { useResource } from './academics';
import { cn } from '@/lib/cn';

interface Card {
  key: string;
  section: string;
  title: string;
  value: number;
  format: 'count' | 'money';
  detail: string | null;
  href: string;
  tone: 'neutral' | 'good' | 'warn' | 'bad';
}

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const count = new Intl.NumberFormat('en-IN');

/** DSH-01: live figures for the signed-in user's work and scope, grouped by area. */
export function DashboardCards() {
  const r = useResource<{ asOf: string; cards: Card[] }>('/dashboard');
  if (r.error) return null;
  if (!r.data) return <div className="mb-6 h-24 animate-pulse rounded-lg bg-line" aria-busy="true" />;
  const sections = [...new Set(r.data.cards.map((c) => c.section))];
  if (!sections.length) return null;
  return (
    <div className="mb-6 space-y-5">
      {sections.map((s) => (
        <section key={s} aria-label={s}>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{s}</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {r.data!.cards
              .filter((c) => c.section === s)
              .map((c) => (
                <Link
                  key={c.key}
                  href={c.href}
                  aria-label={c.title}
                  className={cn(
                    'rounded-lg border bg-white p-5 hover:border-brand',
                    c.tone === 'bad' ? 'border-danger/50' : c.tone === 'warn' ? 'border-accent/60' : 'border-line',
                  )}
                >
                  <p className="text-sm text-muted">{c.title}</p>
                  <p className={cn('mt-2 text-3xl font-semibold', c.tone === 'bad' ? 'text-danger' : 'text-navy')}>
                    {c.format === 'money' ? money.format(c.value) : count.format(c.value)}
                  </p>
                  {c.detail ? <p className="mt-1 text-xs text-muted">{c.detail}</p> : null}
                </Link>
              ))}
          </div>
        </section>
      ))}
      <p className="text-xs text-muted">As of {new Date(r.data.asOf).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</p>
    </div>
  );
}
