'use client';

import { useRef, useState } from 'react';
import { errorText } from './academics';
import { Alert, Badge, Button, Dialog, Field, Input } from './ui';

export interface AdmissionDocument {
  code: string;
  label: string;
  required: boolean;
  file: { id: string; name: string; sizeBytes: number; status: 'uploaded' | 'accepted' | 'rejected'; note: string | null; uploadedAt: string; uploadedVia: string;
    /** Student records: the date a verified document of an expiring type is valid until. */
    validUntil?: string | null; expired?: boolean; expiresSoon?: boolean } | null;
  /** Student records: whether the student may upload this one. */
  studentUpload?: boolean;
  /** Student records: verifying it needs a valid-until date. */
  expires?: boolean;
}
export interface DocumentRule {
  code: string;
  label: string;
  required?: boolean;
  categories?: string[];
}

const admissionText = { uploaded: 'Waiting for review', accepted: 'Accepted', rejected: 'Turned down' };
const admissionVia: Record<string, string> = { office: 'added by the office', applicant: 'uploaded by the applicant' };
const admissionNote = 'The applicant sees this reason on their tracking page and can upload a new file.';
const tone = { uploaded: 'warn', accepted: 'good', rejected: 'bad' } as const;
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** One row per document the applicant is asked for, with its latest file. */
export function DocumentList({
  docs,
  canUpload,
  upload,
  href,
  review,
  statusText = admissionText,
  viaText = admissionVia,
  rejectNote = admissionNote,
  acceptLabel = 'Accept',
  empty = 'No documents are asked for in this admission cycle.',
  canUploadDoc,
}: {
  docs: AdmissionDocument[];
  canUpload: boolean;
  upload: (code: string, file: File) => Promise<unknown>;
  href: (fileId: string) => string;
  review?: { accept: (fileId: string, validUntil?: string) => Promise<unknown>; reject: (fileId: string, note: string) => Promise<unknown> };
  statusText?: Record<'uploaded' | 'accepted' | 'rejected', string>;
  viaText?: Record<string, string>;
  rejectNote?: string;
  acceptLabel?: string;
  empty?: string;
  /** Narrows canUpload per document. */
  canUploadDoc?: (d: AdmissionDocument) => boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<AdmissionDocument | null>(null);
  const [note, setNote] = useState('');
  const [until, setUntil] = useState<Record<string, string>>({});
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

  if (!docs.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <div className="space-y-3">
      {error ? <Alert>{error}</Alert> : null}
      <ul className="divide-y divide-line">
        {docs.map((d) => {
          const f = d.file;
          const replaceable = canUpload && (canUploadDoc?.(d) ?? true) && (f?.status !== 'accepted' || !!f.expired);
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
                    · {size(f.sizeBytes)} · {viaText[f.uploadedVia] ?? f.uploadedVia}
                  </p>
                ) : (
                  <p className="text-muted">Not uploaded yet</p>
                )}
                {f?.status === 'rejected' && f.note ? <p className="text-danger">Reason: {f.note}</p> : null}
                {f?.status === 'accepted' && f.validUntil ? (
                  <p className={f.expired ? 'text-danger' : 'text-muted'}>
                    {f.expired ? 'Expired on ' : 'Valid until '}
                    {new Date(`${f.validUntil}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                    {f.expired ? '. Upload a current one.' : ''}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {f?.expired ? (
                  <Badge tone="bad">Expired</Badge>
                ) : f ? (
                  <Badge tone={tone[f.status]}>{statusText[f.status]}</Badge>
                ) : (
                  <Badge tone={d.required ? 'warn' : 'neutral'}>Missing</Badge>
                )}
                {f?.expiresSoon ? <Badge tone="warn">Expires soon</Badge> : null}
                {review && f?.status === 'uploaded' ? (
                  <>
                    {d.expires ? (
                      <label className="flex items-center gap-1">
                        Valid until
                        <input
                          type="date"
                          aria-label={`${d.label} valid until`}
                          className="rounded border border-line px-1 py-0.5"
                          value={until[d.code] ?? ''}
                          onChange={(e) => setUntil({ ...until, [d.code]: e.target.value })}
                        />
                      </label>
                    ) : null}
                    <Button
                      busy={busy === `a:${d.code}`}
                      disabled={d.expires && !until[d.code]}
                      onClick={() => void run(`a:${d.code}`, () => review.accept(f.id, d.expires ? until[d.code] : undefined))}
                    >
                      {acceptLabel}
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
          <p className="text-sm">{rejectNote}</p>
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
