'use client';

import Link from 'next/link';
import { useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { useInstitutionChoice } from '@/components/library';
import { Alert, Field, PageHeader, Select } from '@/components/ui';
import { useSession } from '@/lib/session';

interface Week {
  weekStart: string;
  weekEnd: string;
  live: number;
  high: number;
  medium: number;
  low: number;
  raised: number;
  closed: number;
  cleared: number;
}
interface Trends {
  weeks: Week[];
  byRule: { ruleId: string; ruleName: string; raised: number; live: number }[];
}

const short = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** Live flags at the end of each week: one series of columns, a tooltip on hover or focus. */
function LiveChart({ weeks }: { weeks: Week[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...weeks.map((w) => w.live), 1);
  const h = 160;
  return (
    <figure aria-label="Live flags at the end of each week" className="rounded-lg border border-line bg-white p-4">
      <figcaption className="mb-3">
        <span className="block font-semibold text-navy">Live flags at the end of each week</span>
        <span className="block text-xs text-muted">Flags open or in progress on the week’s last day; the table below has every figure</span>
      </figcaption>
      <div className="flex items-end gap-1 border-b border-line" style={{ height: h }} onMouseLeave={() => setHover(null)}>
        {weeks.map((w, i) => (
          <div
            key={w.weekStart}
            role="img"
            tabIndex={0}
            aria-label={`Week of ${short(w.weekStart)}: ${w.live} live`}
            className="relative flex h-full flex-1 items-end justify-center"
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
          >
            <div className={`w-full max-w-8 rounded-t ${hover === i ? 'bg-brand-dark' : 'bg-brand'}`} style={{ height: `${(w.live / max) * (h - 24)}px`, minHeight: w.live ? 2 : 0 }} />
            {hover === i ? (
              <div className="pointer-events-none absolute bottom-full z-10 mb-1 whitespace-nowrap rounded border border-line bg-white px-2 py-1 text-xs shadow">
                <span className="font-medium">Week of {short(w.weekStart)}</span>: {w.live} live ({w.high} high, {w.medium} medium, {w.low} low)
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1 text-[10px] text-muted">
        {weeks.map((w, i) => (
          <span key={w.weekStart} className="flex-1 text-center">
            {i % Math.ceil(weeks.length / 8) === 0 ? short(w.weekStart) : ''}
          </span>
        ))}
      </div>
    </figure>
  );
}

export default function EarlyWarningTrendsPage() {
  const { can } = useSession();
  const staffView = can('ews.flag.view') || can('ews.flag.manage') || can('ews.rule.manage');
  const { institutionId, picker } = useInstitutionChoice();
  const [weeks, setWeeks] = useState('12');
  const [mineChoice, setMine] = useState<boolean | null>(null);
  const mine = mineChoice ?? !staffView;
  // Mentors without wider access see their own mentees and need not choose an institution.
  const r = useResource<Trends>(
    mine ? `/early-warning/trends?mine=true&weeks=${weeks}` : institutionId ? `/early-warning/trends?institutionId=${institutionId}&weeks=${weeks}` : null,
  );
  const t = r.data;
  return (
    <div>
      <PageHeader
        title="Early-warning trends"
        description="How many students were flagged week by week, and whether flags are being dealt with. Weeks start on Monday; the last one ends today."
        actions={
          <Link href="/early-warning" className="text-sm text-brand underline">
            Back to flags
          </Link>
        }
      />
      {!mine ? picker : null}
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="w-48">
          <Field label="Period">
            {(id) => (
              <Select id={id} value={weeks} onChange={(e) => setWeeks(e.target.value)}>
                <option value="8">Last 8 weeks</option>
                <option value="12">Last 12 weeks</option>
                <option value="26">Last 26 weeks</option>
                <option value="52">Last 52 weeks</option>
              </Select>
            )}
          </Field>
        </div>
        {staffView && can('ews.flag.own') ? (
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only my mentees
          </label>
        ) : null}
      </div>
      {r.error ? <Alert>{errorText(r.error)}</Alert> : null}
      {t ? (
        <div className="space-y-6">
          <LiveChart weeks={t.weeks} />
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Flags by week" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Week</th>
                  <th className="px-4 py-2 text-right">Live at the end</th>
                  <th className="px-4 py-2 text-right">High · medium · low</th>
                  <th className="px-4 py-2 text-right">Raised</th>
                  <th className="px-4 py-2 text-right">Closed by staff</th>
                  <th className="px-4 py-2 text-right">Cleared by itself</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {[...t.weeks].reverse().map((w) => (
                  <tr key={w.weekStart} aria-label={`Week of ${short(w.weekStart)}`}>
                    <td className="px-4 py-2">
                      {short(w.weekStart)} – {short(w.weekEnd)}
                    </td>
                    <td className="px-4 py-2 text-right font-medium">{w.live}</td>
                    <td className="px-4 py-2 text-right">
                      {w.high} · {w.medium} · {w.low}
                    </td>
                    <td className="px-4 py-2 text-right">{w.raised}</td>
                    <td className="px-4 py-2 text-right">{w.closed}</td>
                    <td className="px-4 py-2 text-right">{w.cleared}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table aria-label="Flags by rule" className="w-full text-sm">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-4 py-2">Rule</th>
                  <th className="px-4 py-2 text-right">Raised in the period</th>
                  <th className="px-4 py-2 text-right">Live now</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular-nums">
                {t.byRule.length ? (
                  t.byRule.map((x) => (
                    <tr key={x.ruleId} aria-label={x.ruleName}>
                      <td className="px-4 py-2">{x.ruleName}</td>
                      <td className="px-4 py-2 text-right">{x.raised}</td>
                      <td className="px-4 py-2 text-right">{x.live}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3} className="px-4 py-3 text-muted">
                      No flags in this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
