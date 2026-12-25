'use client';

import { useRef, useState } from 'react';
import { errorText } from './academics';
import { Alert, Badge, Button, Dialog, Field, Input } from './ui';

export interface AdmissionDocument {
  code: string;
  label: string;
  required: boolean;
  file: { id: string; name: string; sizeBytes: number; status: 'uploaded' | 'accepted' | 'rejected'; note: string | null; uploadedAt: string; uploadedVia: 'applicant' | 'office' } | null;
}
export interface DocumentRule {
  code: string;
  label: string;
  required?: boolean;
  categories?: string[];
}

const statusText = { uploaded: 'Waiting for review', accepted: 'Accepted', rejected: 'Turned down' } as const;
const tone = { uploaded: 'warn', accepted: 'good', rejected: 'bad' } as const;
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** One row per document the applicant is asked for, with its latest file. */
export function DocumentList({
  docs,
  canUpload,
  upload,
  href,
  review,
}: {
  docs: AdmissionDocument[];
  canUpload: boolean;
  upload: (code: string, file: File) => Promise<unknown>;
  href: (fileId: string) => string;
  review?: { accept: (fileId: string) => Promise<unknown>; reject: (fileId: string, note: string) => Promise<unknown> };
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<AdmissionDocument | null>(null);
  const [note, setNote] = useState('');
  const pickers = useRef<Record<string, HTMLInputElement | null>>({});

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!docs.length) return <p className="text-sm text-muted">No documents are asked for in this admission cycle.</p>;
  return (
    <div className="space-y-3">
      {error ? <Alert>{error}</Alert> : null}
      <ul className="divide-y divide-line">
        {docs.map((d) => {
          const f = d.file;
          const replaceable = canUpload && f?.status !== 'accepted';
          return (
            <li key={d.code} aria-label={d.label} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">
                  {d.label}
                  {d.required ? '' : <span className="font-normal text-muted"> (optional)</span>}
                </p>
                {f ? (
                  <p className="text-muted">
                    <a href={href(f.id)} className="text-brand hover:underline">
                      {f.name}
                    </a>{' '}
                    · {size(f.sizeBytes)} · {f.uploadedVia === 'office' ? 'added by the office' : 'uploaded by the applicant'}
                  </p>
                ) : (
                  <p className="text-muted">Not uploaded yet</p>
                )}
                {f?.status === 'rejected' && f.note ? <p className="text-danger">Reason: {f.note}</p> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {f ? <Badge tone={tone[f.status]}>{statusText[f.status]}</Badge> : <Badge tone={d.required ? 'warn' : 'neutral'}>Missing</Badge>}
                {review && f?.status === 'uploaded' ? (
                  <>
                    <Button busy={busy === `a:${d.code}`} onClick={() => void run(`a:${d.code}`, () => review.accept(f.id))}>
                      Accept
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() => {
                        setNote('');
                        setRejecting(d);
                      }}
                    >
                      Turn down
                    </Button>
                  </>
                ) : null}
                {replaceable ? (
                  <>
                    <input
                      ref={(el) => {
                        pickers.current[d.code] = el;
                      }}
                      type="file"
                      accept="application/pdf,image/png,image/jpeg"
                      className="sr-only"
                      aria-label={`File for ${d.label}`}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void run(`u:${d.code}`, () => upload(d.code, file));
                      }}
                    />
                    <Button variant="secondary" busy={busy === `u:${d.code}`} onClick={() => pickers.current[d.code]?.click()}>
                      {f ? 'Replace' : 'Upload'}
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {canUpload ? <p className="text-xs text-muted">PDF, PNG or JPEG, up to 5 MB each.</p> : null}
      <Dialog open={rejecting !== null} title={`Turn down: ${rejecting?.label ?? ''}`} onClose={() => setRejecting(null)}>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (rejecting?.file && (await run(`r:${rejecting.code}`, () => review!.reject(rejecting.file!.id, note.trim())))) setRejecting(null);
          }}
        >
          {error ? <Alert>{error}</Alert> : null}
          <p className="text-sm">The applicant sees this reason on their tracking page and can upload a new file.</p>
          <Field label="Reason" required>
            {(id) => <Input id={id} required minLength={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" busy={busy === `r:${rejecting?.code}`}>
              Turn down
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

export const rupees = (n: number) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
