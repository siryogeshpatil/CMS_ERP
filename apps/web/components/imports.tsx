'use client';

import { useRef, useState } from 'react';
import { errorText } from '@/components/academics';
import { Alert, Badge, Button, Dialog } from '@/components/ui';
import { api, query, upload } from '@/lib/api';

export interface Issue {
  row: number;
  column: string;
  message: string;
  level: 'error' | 'warning';
}
export interface Batch {
  id: string;
  version: number;
  template: string;
  templateTitle?: string;
  fileName: string;
  status: 'checked' | 'imported' | 'discarded';
  rowsTotal: number;
  rowsValid: number;
  rowsError: number;
  createdAt: string;
  createdByName: string;
  institutionName: string;
  importedAt: string | null;
  createdCount: number;
}
interface Checked extends Batch {
  issues: Issue[];
  columns: string[];
  preview: { row: number; values: (string | number | boolean | null)[]; issues: Issue[] }[];
}

export const STATUS_LABELS: Record<Batch['status'], string> = { checked: 'Waiting to confirm', imported: 'Imported', discarded: 'Discarded' };
export const statusTone = (s: Batch['status']) => (s === 'imported' ? 'good' : s === 'checked' ? 'warn' : 'neutral');

/** Where an issue is in the spreadsheet, as a person would say it. */
export const where = (i: Issue) => (i.row ? `Row ${i.row}` : 'Whole file');

export function IssueTable({ issues }: { issues: Issue[] }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted">
        <tr>
          <th className="px-3 py-2 font-medium">Where</th>
          <th className="px-3 py-2 font-medium">Column</th>
          <th className="px-3 py-2 font-medium">Problem</th>
        </tr>
      </thead>
      <tbody>
        {issues.map((i, n) => (
          <tr key={n} className="border-t border-line">
            <td className="whitespace-nowrap px-3 py-1.5">{where(i)}</td>
            <td className="px-3 py-1.5">{i.column || '—'}</td>
            <td className="px-3 py-1.5">
              {i.level === 'warning' ? <Badge tone="warn">Warning</Badge> : null} {i.message}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Import from Excel: download the template for this context, fill it in, upload it, see every
 * problem by row and column, then confirm. Nothing is saved until the user confirms a clean file.
 */
export function ImportButton({
  template,
  context,
  title,
  label = 'Import from Excel',
  onDone,
}: {
  template: string;
  context: Record<string, string>;
  title: string;
  /** The button's text, where a page has more than one import. */
  label?: string;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [done, setDone] = useState<Batch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = query(context);
  const reset = () => {
    setFile(null);
    setChecked(null);
    setDone(null);
    setError(null);
    if (input.current) input.current.value = '';
  };
  const close = () => {
    setOpen(false);
    reset();
  };
  const step = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const check = () =>
    step(async () => {
      if (!file) throw new Error('Choose the filled-in template first.');
      setChecked(await upload<Checked>(`/imports/check${q}&template=${encodeURIComponent(template)}`, file));
    });
  const confirm = () =>
    step(async () => {
      if (!checked) return;
      setDone(await api<Batch>('POST', `/imports/${checked.id}/confirm`, { ifMatch: checked.version }));
      setChecked(null);
      onDone();
    });
  const discard = () =>
    step(async () => {
      if (checked) await api('POST', `/imports/${checked.id}/discard`, { ifMatch: checked.version });
      reset();
    });
  const errors = checked?.issues.filter((i) => i.level === 'error') ?? [];
  const warnings = checked?.issues.filter((i) => i.level === 'warning') ?? [];

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} title={title} onClose={close} wide>
        {error ? (
          <div className="mb-4">
            <Alert>
              <span className="whitespace-pre-line">{error}</span>
            </Alert>
          </div>
        ) : null}
        {done ? (
          <div className="space-y-4">
            <Alert tone="success">
              Imported {done.rowsValid} {done.rowsValid === 1 ? 'row' : 'rows'} from {done.fileName}.
            </Alert>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={reset}>
                Import another file
              </Button>
              <Button onClick={close}>Close</Button>
            </div>
          </div>
        ) : !checked ? (
          <div className="space-y-4 text-sm">
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                <a className="font-medium text-brand hover:underline" href={`/api/v1/imports/templates/${encodeURIComponent(template)}${q}`}>
                  Download the template
                </a>{' '}
                ({template}), or{' '}
                <a className="font-medium text-brand hover:underline" href={`/api/v1/imports/templates/${encodeURIComponent(template)}${q ? `${q}&` : '?'}format=csv`}>
                  its main sheet as CSV
                </a>
                . It is made for this page only; keep its column headings.
              </li>
              <li>Fill it in and save it as .xlsx (files with macros are refused) or as CSV UTF-8. A CSV file is checked against this page, so upload it only here.</li>
              <li>Upload it. You will see every problem before anything is saved.</li>
            </ol>
            <label className="block">
              <span className="mb-1 block font-medium">Filled-in template</span>
              <input
                ref={input}
                type="file"
                aria-label="Filled-in template"
                accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="block w-full text-sm"
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button onClick={check} busy={busy} disabled={!file}>
                Check file
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <p>
              <span className="font-medium">{checked.fileName}</span>: {checked.rowsTotal} {checked.rowsTotal === 1 ? 'row' : 'rows'}
              {errors.length ? `, ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'} in ${checked.rowsError || 1} ${checked.rowsError === 1 ? 'row' : 'rows'}` : ', no problems'}
              {warnings.length ? `, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}` : ''}.
            </p>
            {errors.length ? (
              <Alert tone="warning">
                Nothing has been saved. Fix these in the file and upload it again, or{' '}
                <a className="font-medium underline" href={`/api/v1/imports/${checked.id}/errors`}>
                  download the error report
                </a>{' '}
                (your rows with a column naming each problem).
              </Alert>
            ) : null}
            {checked.issues.length ? (
              <section aria-label="Problems" className="max-h-64 overflow-auto rounded border border-line">
                <IssueTable issues={checked.issues} />
              </section>
            ) : null}
            {!errors.length ? (
              <section aria-label="Preview" className="max-h-72 overflow-auto rounded border border-line">
                <table className="w-full text-xs">
                  <thead className="text-left text-muted">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">Row</th>
                      {checked.columns.map((c) => (
                        <th key={c} className="px-2 py-1.5 font-medium">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {checked.preview.map((p) => (
                      <tr key={p.row} className="border-t border-line">
                        <td className="px-2 py-1">{p.row}</td>
                        {p.values.map((v, i) => (
                          <td key={i} className="max-w-56 truncate px-2 py-1">
                            {v === null ? '' : String(v)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {checked.rowsTotal > checked.preview.length ? <p className="px-2 py-1.5 text-muted">First {checked.preview.length} rows shown.</p> : null}
              </section>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={discard} disabled={busy}>
                {errors.length ? 'Upload another file' : 'Discard'}
              </Button>
              {!errors.length ? (
                <Button onClick={confirm} busy={busy}>
                  Import {checked.rowsValid} {checked.rowsValid === 1 ? 'row' : 'rows'}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
