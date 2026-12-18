'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, get } from '@/lib/api';
import { Alert, Badge, Button, Dialog, Field, Input } from './ui';

/** Loads one API resource and lets the page reload it after a change. */
export function useResource<T>(path: string | null) {
  const [data, setData] = useState<(T & { _etag?: number }) | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const reload = useCallback(() => {
    if (!path) return;
    const ctl = new AbortController();
    get<T>(path, ctl.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') setError(e instanceof ApiError ? e : new ApiError(0, 'unknown', String(e)));
      });
    return () => ctl.abort();
  }, [path]);
  useEffect(() => reload(), [reload]);
  return { data, error, reload, setData };
}

export function VersionBadge({ status }: { status: unknown }) {
  const s = String(status);
  return <Badge tone={s === 'published' ? 'good' : s === 'retired' ? 'bad' : 'warn'}>{s.charAt(0).toUpperCase() + s.slice(1)}</Badge>;
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const fields = e.errors.map((f) => `${f.path || 'request'}: ${f.message}`);
    return [e.detail ?? e.title, ...fields].join('\n');
  }
  if (e instanceof Error && e.message) return e.message;
  return 'Something went wrong. Try again.';
}

/**
 * A button that asks for confirmation (and an optional reason for the audit log)
 * before calling a state-changing endpoint such as publish or retire.
 */
export function ConfirmAction({
  label,
  title,
  message,
  danger,
  run,
  onDone,
}: {
  label: string;
  title: string;
  message: React.ReactNode;
  danger?: boolean;
  run: (reason: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await run(reason.trim());
      setOpen(false);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant={danger ? 'danger' : 'primary'} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} title={title} onClose={() => setOpen(false)}>
        <div className="space-y-4">
          {error ? <Alert><span className="whitespace-pre-line">{error}</span></Alert> : null}
          <div className="text-sm">{message}</div>
          <Field label="Reason (saved in the audit log)">
            {(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={confirm}>
              {label}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}


export const structureLabels: Record<string, string> = {
  annual: 'Annual',
  semester: 'Semester',
  trimester: 'Trimester',
  term: 'Term',
  module: 'Module',
  credit: 'Credit-based',
  custom: 'Custom',
};

export const subjectTypes = [
  { value: 'theory', label: 'Theory' },
  { value: 'practical', label: 'Practical' },
  { value: 'theory_practical', label: 'Theory and practical' },
  { value: 'project', label: 'Project' },
  { value: 'internship', label: 'Internship' },
  { value: 'seminar', label: 'Seminar' },
  { value: 'fieldwork', label: 'Fieldwork' },
  { value: 'other', label: 'Other' },
];
