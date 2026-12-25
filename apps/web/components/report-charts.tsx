'use client';

import { useState } from 'react';

export interface Chart {
  key: string;
  title: string;
  unit: string;
  valueType: 'number' | 'money' | 'percent';
  bars: { label: string; value: number; rows: number }[];
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const chartValue = (c: Chart, v: number) =>
  c.valueType === 'money' ? inr.format(v) : c.valueType === 'percent' ? `${v.toLocaleString('en-IN')}%` : v.toLocaleString('en-IN');

/** One horizontal bar chart: a single series in the brand colour, values at the bar ends, a table view. */
function BarChart({ c }: { c: Chart }) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...c.bars.map((b) => b.value), 0) || 1;
  return (
    <figure aria-label={c.title} className="rounded-lg border border-line bg-white p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <figcaption>
          <span className="block font-semibold text-navy">{c.title}</span>
          <span className="block text-xs text-muted">{c.unit}</span>
        </figcaption>
        <button type="button" className="shrink-0 whitespace-nowrap text-xs text-brand underline" onClick={() => setTable(!table)}>
          {table ? 'Show as chart' : 'Show as table'}
        </button>
      </div>
      {!c.bars.length ? (
        <p className="text-sm text-muted">Nothing to chart.</p>
      ) : table ? (
        <table aria-label={`${c.title} table`} className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 font-medium">Group</th>
              <th className="py-1 text-right font-medium">{c.unit}</th>
              <th className="py-1 text-right font-medium">Rows</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {c.bars.map((b) => (
              <tr key={b.label}>
                <td className="py-1">{b.label}</td>
                <td className="py-1 text-right tabular-nums">{chartValue(c, b.value)}</td>
                <td className="py-1 text-right tabular-nums">{b.rows.toLocaleString('en-IN')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="space-y-0.5" onMouseLeave={() => setHover(null)}>
          {c.bars.map((b, i) => (
            <li
              key={b.label}
              aria-label={`${b.label}: ${chartValue(c, b.value)}`}
              tabIndex={0}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className={`grid grid-cols-[minmax(6rem,11rem)_1fr] items-center gap-3 rounded py-1 text-sm outline-none ${hover === i ? 'bg-surface' : ''}`}
            >
              <span className="truncate text-muted" title={b.label}>
                {b.label}
              </span>
              <span className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="h-3 rounded-r bg-brand"
                  style={{ width: `${Math.max(b.value > 0 ? 0.5 : 0, (b.value / max) * 85)}%` }}
                />
                <span className="whitespace-nowrap tabular-nums">{chartValue(c, b.value)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!table && c.bars.length ? (
        <p aria-live="polite" className="mt-2 min-h-5 text-xs text-muted">
          {hover !== null && c.bars[hover]
            ? `${c.bars[hover].label}: ${chartValue(c, c.bars[hover].value)} · ${c.bars[hover].rows.toLocaleString('en-IN')} row${c.bars[hover].rows === 1 ? '' : 's'}`
            : 'Point at a bar for its details.'}
        </p>
      ) : null}
    </figure>
  );
}

/** The report's charts, drawn from every row of the run. */
export function ReportCharts({ charts }: { charts: Chart[] }) {
  if (!charts.some((c) => c.bars.length)) return null;
  return (
    <section aria-label="Charts" className="mb-4">
      <p className="mb-2 text-sm text-muted">Charts cover every row of the run, not only the rows shown below. The PDF download has them too.</p>
      <div className="grid gap-4 xl:grid-cols-2">
        {charts.map((c) => (
          <BarChart key={c.key} c={c} />
        ))}
      </div>
    </section>
  );
}
