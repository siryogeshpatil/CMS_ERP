'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { get, type Page } from '@/lib/api';
import { Badge, Field, Select } from './ui';

export const sheetLabels: Record<string, string> = {
  open: 'Open for entry',
  submitted: 'Submitted',
  reviewed: 'Reviewed',
  approved: 'Approved',
};
export function SheetBadge({ status }: { status: string | null }) {
  if (!status) return <Badge>Not started</Badge>;
  return <Badge tone={status === 'approved' ? 'good' : status === 'open' ? 'neutral' : 'warn'}>{sheetLabels[status] ?? status}</Badge>;
}

export function SchemeBadge({ status }: { status: string }) {
  return <Badge tone={status === 'approved' ? 'good' : status === 'retired' ? 'bad' : 'warn'}>{status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
}

export const runLabels: Record<string, string> = { draft: 'Draft', published: 'Published', superseded: 'Superseded' };
export function RunBadge({ status }: { status: string }) {
  return <Badge tone={status === 'published' ? 'good' : status === 'superseded' ? 'bad' : 'warn'}>{runLabels[status] ?? status}</Badge>;
}

export const resultLabels: Record<string, string> = { pass: 'Pass', atkt: 'ATKT (allowed to keep terms)', fail: 'Fail', withheld: 'Withheld' };
export function ResultBadge({ status }: { status: string }) {
  return (
    <Badge tone={status === 'pass' ? 'good' : status === 'atkt' ? 'warn' : status === 'withheld' ? 'neutral' : 'bad'}>
      {status === 'atkt' ? 'ATKT' : (resultLabels[status] ?? status)}
    </Badge>
  );
}

export const formulaLabels: Record<string, string> = {
  sum: 'Add the components (their maximums must total the head)',
  scaled: 'Add and scale to the head',
  weighted: 'Weighted (weights add up to 100)',
  best_n: 'Best n components, scaled',
  average: 'Average of the components, scaled',
};

export interface BatchOption {
  id: string;
  code: string;
  name: string;
  programmeVersionId: string;
  institutionId: string;
}
export interface YearOption {
  id: string;
  label: string;
  institutionId: string;
}

/** Active batches and academic years the user can see. */
export function useBatchesAndYears() {
  const [batches, setBatches] = useState<BatchOption[] | null>(null);
  const [years, setYears] = useState<YearOption[] | null>(null);
  useEffect(() => {
    get<Page<BatchOption>>('/batches?status=active&limit=200')
      .then((r) => setBatches(r.data))
      .catch(() => setBatches([]));
    get<Page<YearOption>>('/academic-years?limit=200')
      .then((r) => setYears(r.data))
      .catch(() => setYears([]));
  }, []);
  return { batches, years };
}

export type ClassValue = {
  batchId: string;
  academicYearId: string;
};

/**
 * The chosen batch and year, kept in the address (?batchId=…&academicYearId=…) so the choice
 * survives a reload, the back button and a re-render of the page. Use inside <Suspense>.
 */
export function useClassFromUrl(extra: string[] = []): [ClassValue & Record<string, string>, (v: Partial<ClassValue> & Record<string, string>) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = Object.fromEntries(['batchId', 'academicYearId', ...extra].map((k) => [k, params.get(k) ?? ''])) as ClassValue & Record<string, string>;
  const set = useCallback(
    (v: Partial<ClassValue> & Record<string, string>) => {
      const q = new URLSearchParams(params.toString());
      for (const [k, x] of Object.entries(v)) {
        if (x) q.set(k, x);
        else q.delete(k);
      }
      router.replace(`${pathname}${q.size ? `?${q}` : ''}`, { scroll: false });
    },
    [params, router, pathname],
  );
  return [value, set];
}

/** Batch, then an academic year of the same institution. */
export function BatchYearPicker({ value, onChange, children }: { value: ClassValue; onChange: (v: ClassValue) => void; children?: React.ReactNode }) {
  const { batches, years } = useBatchesAndYears();
  const batch = batches?.find((b) => b.id === value.batchId);
  const yearOptions = (years ?? []).filter((y) => !batch || y.institutionId === batch.institutionId);
  return (
    <div className="mb-4 grid gap-3 rounded-lg border border-line bg-white p-4 md:grid-cols-3">
      <Field label="Batch">
        {(id) => (
          <Select id={id} value={value.batchId} onChange={(e) => onChange({ batchId: e.target.value, academicYearId: '' })}>
            <option value="">{batches === null ? 'Loading…' : 'Select a batch…'}</option>
            {batches?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} · {b.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Academic year">
        {(id) => (
          <Select id={id} value={value.academicYearId} disabled={!value.batchId} onChange={(e) => onChange({ ...value, academicYearId: e.target.value })}>
            <option value="">Select a year…</option>
            {yearOptions.map((y) => (
              <option key={y.id} value={y.id}>
                {y.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {children}
    </div>
  );
}

export const when = (ts: string | null) => (ts ? new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
