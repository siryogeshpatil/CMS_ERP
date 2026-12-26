'use client';

import { useState } from 'react';
import { errorText } from '@/components/academics';
import { fmtDateTime } from '@/components/placements';
import { Alert, Button, Field, Input } from '@/components/ui';
import { api, upload } from '@/lib/api';

export interface Resume {
  id: string;
  label: string;
  name: string;
  kind: string;
  sizeBytes: number;
  uploadedAt: string;
}
export interface MyResumes {
  resumes: Resume[];
  /** Application id to the resume it carries. */
  applications: Record<string, { resumeId: string; label: string }>;
}

/** The student's resumes for placements: up to three PDF or Word files, each with a name. */
export function Resumes({ base, data, onChange }: { base: string; data: MyResumes; onChange: (next: MyResumes) => void }) {
  const [label, setLabel] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const act = async (key: string, fn: () => Promise<MyResumes>, ok: string) => {
    setBusy(key);
    setMessage(null);
    try {
      onChange(await fn());
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy('');
    }
  };
  return (
    <section aria-label="My resumes" className="rounded-lg border border-line bg-white p-4 text-sm">
      <h2 className="mb-1 font-semibold text-navy">My resumes</h2>
      <p className="mb-2 text-muted">
        Keep up to three resumes (PDF or Word). Choose one when you apply; the placement office sees it only with that application and may share it with the employer.
      </p>
      {message ? (
        <div className="mb-2">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      ) : null}
      {data.resumes.length ? (
        <ul className="mb-3 divide-y divide-line">
          {data.resumes.map((r) => (
            <li key={r.id} aria-label={r.label} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{r.label}</span>{' '}
                <a className="text-brand underline" href={`/api/v1${base}/resumes/${r.id}/file`} download>
                  {r.name}
                </a>
                <span className="block text-muted">Added {fmtDateTime(r.uploadedAt)}</span>
              </span>
              <Button variant="secondary" busy={busy === r.id} onClick={() => void act(r.id, () => api<MyResumes>('DELETE', `${base}/resumes/${r.id}`), `${r.label} removed.`)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {data.resumes.length < 3 ? (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (!file) return;
            void act(
              'add',
              async () => {
                const next = await upload<MyResumes>(`${base}/resumes`, file, undefined, { 'X-Resume-Label': encodeURIComponent(label.trim()) });
                setLabel('');
                setFile(null);
                setInputKey((k) => k + 1);
                return next;
              },
              'Resume added.',
            );
          }}
        >
          <Field label="Name for this resume" required>
            {(id) => <Input id={id} required minLength={2} maxLength={80} placeholder="Software roles" value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <Field label="Resume file" required>
            {(id) => (
              <Input
                key={inputKey}
                id={id}
                type="file"
                required
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <Button type="submit" busy={busy === 'add'} disabled={!file}>
            Add resume
          </Button>
        </form>
      ) : null}
    </section>
  );
}
