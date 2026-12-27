'use client';

import { useMemo, useState } from 'react';
import { errorText, useResource } from '@/components/academics';
import { type Chart, ReportCharts } from '@/components/report-charts';
import { ReceivedReports, SaveReportDialog, SavedReports, type SavedReport } from '@/components/saved-reports';
import { Alert, Button, EmptyState, Field, Input, PageHeader, Select } from '@/components/ui';
import { get, query } from '@/lib/api';

type FilterKey = 'date' | 'institutionId' | 'campusId' | 'departmentId' | 'programmeId' | 'academicYearId' | 'period' | 'batchId';
interface Column {
  key: string;
  label: string;
  type: 'text' | 'number' | 'money' | 'percent' | 'date';
}
interface ReportDef {
  key: string;
  title: string;
  area: string;
  description: string;
  filters: FilterKey[];
  dateLabel?: string;
  columns: Column[];
}
interface Option {
  id: string;
  name: string;
  institutionId?: string;
  campusId?: string | null;
  departmentId?: string | null;
}
interface Options {
  institutions: Option[];
  campuses: Option[];
  departments: Option[];
  programmes: Option[];
  academicYears: Option[];
  batches: Option[];
}
interface Result {
  title: string;
  columns: Column[];
  filters: { label: string; value: string }[];
  rows: Record<string, unknown>[];
  total: number;
  truncated: boolean;
  charts?: Chart[];
}

/** Rows shown on screen; the downloads carry every row. */
const PREVIEW = 200;
const EMPTY = {
  from: '',
  to: '',
  institutionId: '',
  campusId: '',
  departmentId: '',
  programmeId: '',
  academicYearId: '',
  period: '',
  batchId: '',
};
type Values = typeof EMPTY;

const money = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
});
function show(v: unknown, type: Column['type']): string {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'money') return money.format(Number(v));
  if (type === 'percent') return `${Number(v).toFixed(1)}%`;
  if (type === 'date') return new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  return String(v);
}

export default function ReportsPage() {
  const catalogue = useResource<{ data: ReportDef[]; maxRows: number }>('/reports');
  const options = useResource<Options>('/reports/options');
  const reports = catalogue.data?.data ?? [];
  const [key, setKey] = useState('');
  const [v, setV] = useState<Values>(EMPTY);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);

  const def = reports.find((r) => r.key === key);
  const has = (f: FilterKey) => !!def?.filters.includes(f);
  const o = options.data;
  const inst = v.institutionId || (o?.institutions.length === 1 ? o.institutions[0].id : '');
  const within = (list: Option[] | undefined) => (list ?? []).filter((x) => !inst || x.institutionId === inst);
  const departments = within(o?.departments).filter((d) => !v.campusId || d.campusId === v.campusId);
  const programmes = within(o?.programmes).filter((p) => !v.departmentId || p.departmentId === v.departmentId);

  // Only the filters this report has go in the request.
  const params = useMemo(() => {
    if (!def) return {};
    const out: Record<string, string> = {};
    if (def.filters.includes('date')) {
      if (v.from) out.from = v.from;
      if (v.to) out.to = v.to;
    }
    for (const f of def.filters) if (f !== 'date' && v[f]) out[f] = v[f];
    return out;
  }, [def, v]);

  const choose = (k: string) => {
    setKey(k);
    setResult(null);
    setError('');
  };
  const set = (patch: Partial<Values>) => {
    setV({ ...v, ...patch });
    setResult(null);
  };

  const preview = async () => {
    if (!def) return;
    setBusy(true);
    setError('');
    try {
      setResult(await get<Result>(`/reports/${def.key}${query({ ...params, format: 'json' })}`));
    } catch (e) {
      setError(errorText(e));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const open = (sr: SavedReport) => {
    setKey(sr.reportKey);
    setV({ ...EMPTY, ...Object.fromEntries(Object.entries(sr.filters).map(([k, x]) => [k, String(x)])) });
    setResult(null);
    setError('');
  };

  const areas = [...new Set(reports.map((r) => r.area))];
  const pick = (label: string, field: keyof Values, list: Option[], onPick?: (id: string) => Partial<Values>) => (
    <Field label={label}>
      {(id) => (
        <Select
          id={id}
          value={v[field]}
          onChange={(e) =>
            set({
              [field]: e.target.value,
              ...(onPick?.(e.target.value) ?? {}),
            })
          }
        >
          <option value="">All</option>
          {list.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );

  return (
    <div>
      <PageHeader
        title="Reports"
        description="Pick a report, narrow it with the filters, check the preview, then download it as Excel, CSV or PDF. You only see rows from where you have access."
      />
      {catalogue.error ? <Alert>{errorText(catalogue.error)}</Alert> : null}
      {reports.length ? (
        <SavedReports
          version={savedVersion}
          titles={Object.fromEntries(reports.map((r) => [r.key, r.title]))}
          hasDate={(k) => !!reports.find((r) => r.key === k)?.filters.includes('date')}
          onOpen={open}
        />
      ) : null}
      {reports.length ? <ReceivedReports titles={Object.fromEntries(reports.map((r) => [r.key, r.title]))} /> : null}
      {catalogue.data && !reports.length ? <EmptyState title="No reports for your role">Ask an administrator if you need one.</EmptyState> : null}
      <div className="grid gap-6 lg:grid-cols-[16rem_1fr]">
        <nav aria-label="Report list" className="space-y-4">
          {areas.map((area) => (
            <section key={area}>
              <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{area}</h2>
              <ul className="space-y-1">
                {reports
                  .filter((r) => r.area === area)
                  .map((r) => (
                    <li key={r.key}>
                      <button
                        type="button"
                        aria-current={r.key === key ? 'true' : undefined}
                        onClick={() => choose(r.key)}
                        className={`w-full rounded-md px-3 py-2 text-left text-sm ${r.key === key ? 'bg-navy text-white' : 'bg-white hover:bg-surface'}`}
                      >
                        {r.title}
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </nav>

        <div>
          {!def ? (
            reports.length ? (
              <p className="text-sm text-muted">Choose a report from the list.</p>
            ) : null
          ) : (
            <>
              <h2 className="text-lg font-semibold text-navy">{def.title}</h2>
              <p className="mb-4 text-sm text-muted">{def.description}</p>
              {options.error ? <Alert tone="warning">The filter choices could not be loaded: {errorText(options.error)}</Alert> : null}
              <div className="mb-4 grid gap-4 md:grid-cols-3">
                {has('date') ? (
                  <>
                    <Field label={`${def.dateLabel ?? 'Date'} from`}>
                      {(id) => <Input id={id} type="date" value={v.from} onChange={(e) => set({ from: e.target.value })} />}
                    </Field>
                    <Field label={`${def.dateLabel ?? 'Date'} to`}>
                      {(id) => <Input id={id} type="date" value={v.to} onChange={(e) => set({ to: e.target.value })} />}
                    </Field>
                  </>
                ) : null}
                {has('institutionId')
                  ? pick('Institution', 'institutionId', o?.institutions ?? [], () => ({
                      campusId: '',
                      departmentId: '',
                      programmeId: '',
                      academicYearId: '',
                      batchId: '',
                    }))
                  : null}
                {has('campusId')
                  ? pick('Campus', 'campusId', within(o?.campuses), () => ({
                      departmentId: '',
                      programmeId: '',
                    }))
                  : null}
                {has('departmentId')
                  ? pick('Department', 'departmentId', departments, () => ({
                      programmeId: '',
                    }))
                  : null}
                {has('programmeId') ? pick('Programme', 'programmeId', programmes) : null}
                {has('academicYearId') ? pick('Academic year', 'academicYearId', within(o?.academicYears)) : null}
                {has('batchId') ? pick('Batch', 'batchId', within(o?.batches)) : null}
                {has('period') ? (
                  <Field label="Period" hint="Semester or year number">
                    {(id) => <Input id={id} type="number" min={1} max={40} value={v.period} onChange={(e) => set({ period: e.target.value })} />}
                  </Field>
                ) : null}
              </div>
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <Button onClick={preview} busy={busy}>
                  Show preview
                </Button>
                {(['xlsx', 'csv', 'pdf'] as const).map((f) => (
                  <a
                    key={f}
                    className="rounded-md border border-line bg-white px-3 py-2 text-sm font-medium text-navy hover:bg-surface"
                    href={`/api/v1/reports/${def.key}${query({ ...params, format: f })}`}
                    download
                  >
                    Download {f === 'xlsx' ? 'Excel' : f.toUpperCase()}
                  </a>
                ))}
                <Button variant="secondary" onClick={() => setSaving(true)}>
                  Save or schedule
                </Button>
                <button type="button" className="text-sm text-brand underline" onClick={() => set(EMPTY)}>
                  Clear filters
                </button>
              </div>
              <SaveReportDialog
                open={saving}
                reportKey={def.key}
                title={def.title}
                hasDate={has('date')}
                filters={params}
                onClose={() => setSaving(false)}
                onDone={() => {
                  setSaving(false);
                  setSavedVersion((n) => n + 1);
                }}
              />
              {error ? <Alert>{error}</Alert> : null}
              {result ? (
                <section aria-label="Preview">
                  <p className="mb-2 text-sm text-muted">
                    {result.total.toLocaleString('en-IN')} row
                    {result.total === 1 ? '' : 's'}
                    {result.truncated ? ` (only the first ${result.total.toLocaleString('en-IN')}; narrow the filters)` : ''}
                    {result.total > PREVIEW ? `. Showing the first ${PREVIEW}; the downloads have them all` : ''}.{' '}
                    {result.filters.length ? result.filters.map((f) => `${f.label}: ${f.value}`).join('; ') : 'No filters.'}
                  </p>
                  {result.charts ? <ReportCharts charts={result.charts} /> : null}
                  {result.rows.length ? (
                    <div className="overflow-x-auto rounded-lg border border-line bg-white">
                      <table aria-label={result.title} className="w-full text-sm">
                        <thead className="bg-surface text-left text-muted">
                          <tr>
                            {result.columns.map((c) => (
                              <th key={c.key} className={`px-3 py-2 ${c.type === 'text' || c.type === 'date' ? '' : 'text-right'}`}>
                                {c.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {result.rows.slice(0, PREVIEW).map((r, i) => (
                            <tr key={i}>
                              {result.columns.map((c) => (
                                <td key={c.key} className={`px-3 py-2 ${c.type === 'text' || c.type === 'date' ? '' : 'text-right tabular-nums'}`}>
                                  {show(r[c.key], c.type)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState title="No rows match these filters" />
                  )}
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
