import type { ChartDef, Column } from './catalogue';

export interface Chart {
  key: string;
  title: string;
  unit: string;
  /** Type of the values, for formatting. */
  valueType: 'number' | 'money' | 'percent';
  bars: { label: string; value: number; rows: number }[];
}

const MAX_BARS = 12;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function bandLabel(bands: number[], i: number, suffix: string, whole: boolean) {
  const lo = bands[i];
  const hi = bands[i + 1];
  if (hi === undefined) return `${lo}${suffix} or more`;
  if (whole) return hi - lo === 1 ? `${lo}${suffix}` : `${lo} to ${hi - 1}${suffix}`;
  return `${lo} to under ${hi}${suffix}`;
}

/** Groups the rows of a run into the bars of each chart. */
export function buildCharts(defs: ChartDef[] | undefined, columns: Column[], rows: Record<string, unknown>[]): Chart[] {
  return (defs ?? []).map((d) => {
    const byCol = columns.find((c) => c.key === d.by);
    const ofCol = d.of ? columns.find((c) => c.key === d.of) : undefined;
    const suffix = byCol?.type === 'percent' ? '%' : d.bandUnit ? ` ${d.bandUnit}` : '';
    const whole = byCol?.type === 'number';
    const groups = new Map<string, { sum: number; n: number; rows: number; sortKey: string | number }>();
    for (const r of rows) {
      const raw = r[d.by];
      let label: string;
      let sortKey: string | number;
      if (d.bands) {
        const v = Number(raw);
        if (raw === null || raw === undefined || Number.isNaN(v)) continue;
        let i = d.bands.length - 1;
        while (i > 0 && v < d.bands[i]) i -= 1;
        if (v < d.bands[0]) continue;
        label = bandLabel(d.bands, i, suffix, whole);
        sortKey = i;
      } else if (d.byMonth) {
        if (!raw) continue;
        const iso = raw instanceof Date ? raw.toISOString() : String(raw);
        label = `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
        sortKey = iso.slice(0, 7);
      } else {
        label = raw === null || raw === undefined || raw === '' ? 'Not recorded' : String(raw);
        sortKey = label;
      }
      const g = groups.get(label) ?? { sum: 0, n: 0, rows: 0, sortKey };
      g.rows += 1;
      if (d.measure === 'count') {
        g.sum += 1;
        g.n += 1;
      } else {
        const v = Number(r[d.of as string]);
        if (r[d.of as string] !== null && r[d.of as string] !== undefined && !Number.isNaN(v)) {
          g.sum += v;
          g.n += 1;
        }
      }
      groups.set(label, g);
    }
    const value = (g: { sum: number; n: number }) => (d.measure === 'avg' ? (g.n ? Math.round((g.sum / g.n) * 100) / 100 : 0) : Math.round(g.sum * 100) / 100);
    let entries = [...groups.entries()];
    if (d.bands || d.byMonth || d.order === 'label') {
      entries.sort((a, b) => (a[1].sortKey < b[1].sortKey ? -1 : a[1].sortKey > b[1].sortKey ? 1 : 0));
    } else {
      entries.sort((a, b) => value(b[1]) - value(a[1]) || a[0].localeCompare(b[0]));
    }
    // An average of averages would mislead, so a chart of averages is cut rather than folded into "Other".
    if (entries.length > MAX_BARS && !d.bands && !d.byMonth) {
      const rest = entries.slice(MAX_BARS - 1);
      entries = entries.slice(0, MAX_BARS - 1);
      if (d.measure !== 'avg') {
        const other = rest.reduce((a, [, g]) => ({ sum: a.sum + g.sum, n: a.n + g.n, rows: a.rows + g.rows, sortKey: 'zzz' }), { sum: 0, n: 0, rows: 0, sortKey: 'zzz' });
        entries.push([`Other (${rest.length})`, other]);
      }
    } else if (entries.length > MAX_BARS) {
      entries = entries.slice(-MAX_BARS);
    }
    return {
      key: d.key,
      title: d.title,
      unit: d.unit,
      valueType: d.measure === 'count' ? 'number' : ofCol?.type === 'money' ? 'money' : ofCol?.type === 'percent' ? 'percent' : 'number',
      bars: entries.map(([label, g]) => ({ label, value: value(g), rows: g.rows })),
    };
  });
}
